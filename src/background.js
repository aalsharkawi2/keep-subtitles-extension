// Service worker: receives snapshots from video tabs and forwards the text to the active tab.
importScripts('shared/sources.js');

const { upsertSource, removeTab, pickSource, overlayFor } = globalThis.KeepSubsSources;
const DEFAULT_SETTINGS = { enabled: true, fontSize: 22, position: 'bottom', collapsed: false, restorePosition: null };

// The worker can be shut down at any time, so state is mirrored into session storage.
let state = { sources: {}, pinnedKey: null, shownTabId: null };
const loaded = chrome.storage.session.get('state').then((stored) => {
  if (stored.state) state = stored.state;
});

// Events are handled one at a time so that updates never overtake each other.
let queue = loaded;
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch((error) => console.error(error));
  return result;
}

const save = () => chrome.storage.session.set({ state });
const getSettings = () => chrome.storage.local.get(DEFAULT_SETTINGS);
const toTab = (tabId, frameId, message) => chrome.tabs.sendMessage(tabId, message, { frameId }).catch(() => {});

/** Draws on a tab, first adding the overlay script to tabs that were open before the extension (re)loaded. */
async function drawOverlay(tabId, overlay) {
  const send = () => chrome.tabs.sendMessage(tabId, { type: 'overlay', overlay }, { frameId: 0 });
  try {
    await send();
  } catch {
    if (!overlay) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/overlay.js'] });
      await send();
    } catch {
      // Browser pages and extension stores do not allow scripts.
    }
  }
}

async function render() {
  const settings = await getSettings();
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const activeTabId = tab ? tab.id : null;

  if (state.shownTabId !== null && state.shownTabId !== activeTabId) {
    await drawOverlay(state.shownTabId, null);
    state.shownTabId = null;
  }
  if (activeTabId === null) return;

  const overlay = overlayFor(pickSource(state.sources, state.pinnedKey), activeTabId, settings.enabled, settings.collapsed);
  await drawOverlay(activeTabId, overlay && {
    ...overlay,
    fontSize: settings.fontSize,
    position: settings.position,
    restorePosition: settings.restorePosition,
  });
  state.shownTabId = overlay ? activeTabId : null;
}

async function renderAndSave() {
  await render();
  await save();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'snapshot' && sender.tab) {
    enqueue(() => {
      const snapshot = { ...message.snapshot, title: sender.tab.title || message.snapshot.title };
      state.sources = upsertSource(state.sources, sender.tab.id, sender.frameId, snapshot, Date.now());
      return renderAndSave();
    });
    return false;
  }

  if (message.type === 'get-state') {
    enqueue(async () => {
      const active = pickSource(state.sources, state.pinnedKey);
      sendResponse({
        settings: await getSettings(),
        sources: Object.values(state.sources),
        activeKey: active ? active.key : null,
        pinnedKey: state.pinnedKey,
      });
    });
    return true; // answer asynchronously
  }

  if (message.type === 'pin') {
    enqueue(async () => {
      state.pinnedKey = message.key;
      await renderAndSave();
      sendResponse(true);
    });
    return true;
  }

  if (message.type === 'select-track') {
    enqueue(async () => {
      await toTab(message.tabId, message.frameId, { type: 'set-track', index: message.index });
      sendResponse(true);
    });
    return true;
  }
  return false;
});

chrome.tabs.onActivated.addListener(() => enqueue(renderAndSave));
chrome.windows.onFocusChanged.addListener((windowId) => {
  // Keep the overlay when the user switches to another application.
  if (windowId !== chrome.windows.WINDOW_ID_NONE) enqueue(renderAndSave);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  // A freshly loaded page needs the current line drawn again.
  if (change.status === 'complete') enqueue(renderAndSave);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => {
    state.sources = removeTab(state.sources, tabId);
    return renderAndSave();
  });
});

/** Marks the toolbar icon while the extension is switched off. */
async function showBadge() {
  const { enabled } = await getSettings();
  await chrome.action.setBadgeBackgroundColor({ color: '#55566a' });
  await chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
}
showBadge();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.enabled) showBadge();
  enqueue(() => {
    if (changes.enabled && changes.enabled.newValue === false) {
      state.sources = {};
      state.pinnedKey = null;
    }
    return renderAndSave();
  });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-subtitles') return;
  const { enabled } = await getSettings();
  await chrome.storage.local.set({ enabled: !enabled });
});
