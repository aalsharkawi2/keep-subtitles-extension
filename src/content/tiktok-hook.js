// Runs in TikTok's own page context. The feed downloads subtitles for upcoming reels ahead of time, so
// download order says nothing about what is playing. Each reel carries its own list of files; use that.
(function () {
  'use strict';

  const files = new Map(); // reel id -> message, or null while loading or when there is nothing

  /** The reel data behind a <video>, found in the page's React properties. */
  function reelOf(video) {
    let element = video;
    for (let up = 0; up < 6 && element; up++, element = element.parentElement) {
      const key = Object.keys(element).find((name) => name.startsWith('__reactFiber'));
      for (let fiber = key && element[key], i = 0; fiber && i < 40; fiber = fiber.return, i++) {
        const props = fiber.memoizedProps;
        for (const item of [props?.itemInfo?.itemStruct, props?.itemStruct, props?.item, props]) {
          if (item?.id && item.video && 'duration' in item.video) return item;
        }
      }
    }
    return null;
  }

  async function load(reel) {
    const id = `tiktok-${reel.id}`;
    if (files.has(id)) return;
    const list = (reel.video.subtitleInfos || []).filter((s) => s.Format === 'webvtt' && s.Url);
    if (!list.length) return;
    files.set(id, null);
    // The speech in its own language, rather than a machine translation of it.
    const chosen = list.find((s) => s.Source === 'ASR') || list[0];
    try {
      const response = await fetch(chosen.Url, { credentials: 'include' });
      if (!response.ok) throw new Error(String(response.status));
      const message = { source: 'keep-subs-item', id, body: await response.text() };
      files.set(id, message);
      window.postMessage(message, location.origin);
    } catch {
      files.delete(id); // try again on the next scan
    }
  }

  function scan() {
    for (const video of document.querySelectorAll('video')) {
      const reel = reelOf(video);
      // TikTok reuses <video> elements, so the label must follow the reel.
      if (!reel) {
        delete video.dataset.keepSubsId;
        continue;
      }
      video.dataset.keepSubsId = `tiktok-${reel.id}`;
      load(reel);
    }
  }

  for (const name of ['loadstart', 'loadedmetadata', 'play']) document.addEventListener(name, scan, true);
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-request') return;
    files.forEach((message) => message && window.postMessage(message, location.origin));
  });
  setInterval(scan, 500);
})();
