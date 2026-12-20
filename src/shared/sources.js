// Pure bookkeeping for "which video are we following". Used by the service worker and tests.
(function (root) {
  'use strict';

  const sourceKey = (tabId, frameId) => `${tabId}:${frameId}`;

  /** Stores a snapshot from one frame. Frames without subtitles are dropped. */
  function upsertSource(sources, tabId, frameId, snapshot, now) {
    const key = sourceKey(tabId, frameId);
    const next = { ...sources };
    if (!snapshot || !snapshot.hasSubtitles) {
      delete next[key];
      return next;
    }
    const previous = sources[key];
    const justStarted = snapshot.playing && !(previous && previous.playing);
    next[key] = {
      ...snapshot,
      key,
      tabId,
      frameId,
      startedAt: justStarted ? now : previous ? previous.startedAt : 0,
    };
    return next;
  }

  function removeTab(sources, tabId) {
    return Object.fromEntries(Object.entries(sources).filter(([, s]) => s.tabId !== tabId));
  }

  /** The pinned source if it still exists, otherwise the playing video that started last. */
  function pickSource(sources, pinnedKey) {
    if (pinnedKey && sources[pinnedKey]) return sources[pinnedKey];
    return (
      Object.values(sources)
        .filter((s) => s.playing)
        .sort((a, b) => b.startedAt - a.startedAt)[0] || null
    );
  }

  /** The text to draw on the active tab, or null when the overlay should be hidden. */
  function overlayFor(source, activeTabId, enabled, collapsed) {
    if (!enabled || !source || source.tabId === activeTabId) return null;
    // Hidden by the user: keep only the button that brings it back, also between caption lines.
    if (collapsed) return { collapsed: true };
    if (!source.playing) return null;
    // Between two lines: the overlay decides how long to keep the last one up.
    if (!source.text) return { gap: true };
    return { text: source.text, title: source.title, ...(source.rolling && { rolling: true }) };
  }

  const api = { sourceKey, upsertSource, removeTab, pickSource, overlayFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KeepSubsSources = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
