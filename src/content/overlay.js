// Runs in the top frame of every page: draws the subtitle of the followed video.
(function () {
  'use strict';

  // The service worker may inject this script into a tab that is about to get it from the manifest as well.
  // Two copies would draw two boxes and two buttons on top of each other.
  if (globalThis.keepSubsOverlayLoaded) return;
  globalThis.keepSubsOverlayLoaded = true;

  const TICKER_SPEED = 50; // pixels per second
  const GAP_MS = 1500; // shorter pauses between lines keep the box on screen
  const DRAG_PIXELS = 4; // movement beyond this is a drag, not a click
  const RTL_TEXT = /^[^A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]*[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
  const ICONS = {
    hide: ['M6 6l12 12', 'M18 6L6 18'],
    show: ['M4 13h9', 'M17 13h3', 'M4 18h4', 'M12 18h8', 'M10 4l5 2.8L10 9.6z'], // the extension icon's motif
  };

  let host = null;
  let shadow = null;
  let style = null;
  let box = null;
  let caption = null;
  let ribbon = null;
  let ticker = null;
  let restore = null;
  let gapTimer = null;
  let drag = null; // the restore button's drag in progress
  let dragged = false; // set briefly after a drag, so that letting go is not a click

  function element(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function iconButton(className, label, paths, collapsed) {
    const button = element('button', className);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    for (const d of paths) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    button.append(svg);
    // Saved as a setting, so the choice holds on every tab. The service worker redraws.
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!dragged) chrome.storage.local.set({ collapsed });
    });
    return button;
  }

  /** Places the restore button from fractions of the free space, so it stays visible in any window size. */
  function placeRestore(at, position) {
    const style = restore.style;
    if (at) {
      style.left = `calc((100% - 38px) * ${at.x})`;
      style.top = `calc((100% - 38px) * ${at.y})`;
      style.right = style.bottom = 'auto';
    } else {
      style.left = 'auto';
      style.right = '16px';
      style.top = position === 'top' ? '24px' : 'auto';
      style.bottom = position === 'top' ? 'auto' : '48px';
    }
  }

  const fraction = (value, free) => Math.min(1, Math.max(0, value / Math.max(1, free)));

  function makeDraggable(button) {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault(); // stops the page from starting a text selection or its own drag
      const rect = button.getBoundingClientRect();
      drag = { startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top, at: null };
      // Listen on the window, ahead of the page's own handlers, so the button keeps up with the pointer.
      for (const [name, handler] of DRAG_EVENTS) window.addEventListener(name, handler, true);
    });
  }

  function moveDrag(event) {
    if (!drag) return endDrag();
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.at && Math.hypot(dx, dy) < DRAG_PIXELS) return;
    drag.at = {
      x: fraction(drag.left + dx, host.clientWidth - restore.offsetWidth),
      y: fraction(drag.top + dy, host.clientHeight - restore.offsetHeight),
    };
    placeRestore(drag.at);
  }

  function endDrag() {
    if (drag?.at) {
      dragged = true;
      setTimeout(() => { dragged = false; });
      chrome.storage.local.set({ restorePosition: drag.at });
    }
    drag = null;
    for (const [name, handler] of DRAG_EVENTS) window.removeEventListener(name, handler, true);
  }

  const DRAG_EVENTS = [['pointermove', moveDrag], ['pointerup', endDrag], ['pointercancel', endDrag]];

  function build() {
    // A reload of the extension can leave the previous copy's box behind.
    document.querySelectorAll('keep-subtitles-overlay').forEach((old) => old.remove());
    host = document.createElement('keep-subtitles-overlay');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
    // Closed, so the page underneath cannot read what another tab is playing.
    shadow = host.attachShadow({ mode: 'closed' });
    style = document.createElement('style');
    style.textContent = `
      .box { position: absolute; left: 50%; transform: translateX(-50%); box-sizing: border-box;
             width: max-content; min-width: min(14em, 90vw); max-width: min(30em, 90vw); pointer-events: auto;
             border-radius: 14px; border: 1px solid rgba(255, 255, 255, .12); background: rgba(17, 18, 24, .8);
             -webkit-backdrop-filter: blur(14px) saturate(140%); backdrop-filter: blur(14px) saturate(140%);
             box-shadow: 0 10px 30px rgba(0, 0, 0, .35); color: #fff; line-height: 1.35;
             font-family: "Segoe UI Variable Text", system-ui, sans-serif; animation: appear .18s ease-out; }
      .caption { white-space: pre-line; text-align: center; padding: 6px 14px 4px; }
      @keyframes appear { from { opacity: 0; } }
      /* Word-by-word captions keep a fixed width, so words already shown do not move as new ones arrive. */
      .rolling { width: min(20em, 90vw); }
      .rolling .caption { text-align: start; }
      /* The title scrolls like a news ticker. "contain" stops a long title from widening the box. */
      .ribbon { contain: inline-size; overflow: hidden; white-space: nowrap; direction: ltr;
                margin: 0 12px; padding-bottom: 4px; font-size: 11px; opacity: .6;
                -webkit-mask-image: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 16px), transparent);
                mask-image: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 16px), transparent); }
      .ticker { display: inline-block; padding-left: 100%; animation: ticker linear infinite; }
      .ribbon.rtl { direction: rtl; }
      .rtl .ticker { padding-left: 0; padding-right: 100%; animation-name: ticker-rtl; }
      @keyframes ticker { to { transform: translateX(-100%); } }
      @keyframes ticker-rtl { to { transform: translateX(100%); } }
      button { pointer-events: auto; display: grid; place-items: center; padding: 0; cursor: pointer; color: #fff;
               border: 1px solid rgba(255, 255, 255, .22); border-radius: 50%; }
      button:focus-visible { outline: 2px solid #a78bfa; outline-offset: 2px; }
      svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
      .hide { position: absolute; top: -10px; right: -10px; width: 24px; height: 24px; background: #262732;
              opacity: .75; box-shadow: 0 2px 8px rgba(0, 0, 0, .35); transition: opacity .15s, background .15s; }
      .box:hover .hide, .hide:focus-visible { opacity: 1; }
      .hide:hover { background: #6d5dfc; }
      .hide svg { width: 12px; height: 12px; }
      .restore { position: absolute; width: 38px; height: 38px; background: linear-gradient(135deg, #6d5dfc, #c04bf2);
                 box-shadow: 0 6px 18px rgba(109, 93, 252, .45); touch-action: none; user-select: none;
                 animation: appear .18s ease-out; transition: filter .15s; }
      .restore:hover { filter: brightness(1.12); }
      .restore:active { cursor: grabbing; }
      .restore svg { width: 24px; height: 24px; }
    `;
    box = element('div', 'box');
    caption = element('div', 'caption');
    caption.dir = 'auto';
    ribbon = element('div', 'ribbon');
    ticker = element('span', 'ticker');
    ticker.dir = 'auto';
    ribbon.append(ticker);
    box.append(caption, ribbon, iconButton('hide', 'Hide subtitles', ICONS.hide, true));
    restore = iconButton('restore', 'Show subtitles (drag to move)', ICONS.show, false);
    makeDraggable(restore);
    shadow.append(style);
  }

  function hide() {
    drag = null;
    host?.remove();
  }

  /** Scrolls the title at a steady speed and picks up where it would be, even after being hidden. */
  function runTicker(restart) {
    if (!restart) return;
    const distance = ticker.scrollWidth || ribbon.clientWidth;
    const seconds = Math.max(8, distance / TICKER_SPEED);
    ticker.style.animationDuration = `${seconds}s`;
    ticker.style.animationDelay = `-${(Date.now() / 1000) % seconds}s`;
  }

  function show({ collapsed, text, title, fontSize, position, rolling, restorePosition }) {
    if (!host) build();
    const wanted = collapsed ? restore : box;
    const unwanted = collapsed ? box : restore;
    const appearing = !host.isConnected || !wanted.isConnected;
    unwanted.remove();
    if (!wanted.isConnected) shadow.append(wanted);

    if (collapsed) {
      // A redraw must not pull the button out of the user's hand.
      if (appearing) drag = null;
      if (!drag) placeRestore(restorePosition, position);
    } else {
      box.style.top = position === 'top' ? '24px' : 'auto';
      box.style.bottom = position === 'top' ? 'auto' : '48px';
    }
    if (!collapsed) {
      caption.textContent = text;
      box.classList.toggle('rolling', Boolean(rolling));
      box.style.fontSize = `${fontSize}px`;
    }
    if (!host.isConnected) document.documentElement.append(host);
    if (!collapsed) {
      const changed = ticker.textContent !== (title || '');
      if (changed) {
        ticker.textContent = title || '';
        ribbon.classList.toggle('rtl', RTL_TEXT.test(title || ''));
      }
      runTicker(changed || appearing);
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'overlay') return;
    if (message.overlay?.gap) {
      // Keep the last line for a moment; the next one usually follows at once.
      gapTimer ??= setTimeout(hide, GAP_MS);
      return;
    }
    clearTimeout(gapTimer);
    gapTimer = null;
    if (message.overlay) show(message.overlay);
    else hide();
  });
})();
