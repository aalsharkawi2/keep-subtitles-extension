// Pure helpers for YouTube's "json3" caption files.
(function (root) {
  'use strict';

  /**
   * Returns [{ start, end, words: [{ at, text }] }] with times in seconds, or [] if the file is not usable.
   * Auto-generated captions time every word; other captions give a whole line the same time.
   */
  function parseCaptions(body) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return [];
    }
    return (data?.events || [])
      .map((event) => ({
        start: event.tStartMs / 1000,
        end: (event.tStartMs + (event.dDurationMs || 0)) / 1000,
        words: (event.segs || []).map((seg) => ({
          at: (event.tStartMs + (seg.tOffsetMs || 0)) / 1000,
          text: seg.utf8 || '',
        })),
      }))
      .filter((line) => line.words.some((word) => word.text.trim()));
  }

  /** True when words appear one at a time, as in auto-generated captions. */
  function isWordTimed(lines) {
    return lines.some((line) => line.words.some((word) => word.at > line.start));
  }

  /** The words spoken so far in the two newest lines that are on screen. */
  function captionAt(lines, time) {
    return lines
      .filter((line) => line.start <= time && time < line.end)
      .slice(-2)
      .map((line) => line.words.filter((word) => word.at <= time).map((word) => word.text).join('').trim())
      .filter(Boolean)
      .join('\n');
  }

  function videoIdFromUrl(href) {
    const url = new URL(href);
    const fromPath = /^\/(?:shorts|embed|live)\/([^/]+)/.exec(url.pathname);
    return url.searchParams.get('v') || (fromPath ? fromPath[1] : null);
  }

  const api = { parseCaptions, isWordTimed, captionAt, videoIdFromUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KeepSubsYouTube = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
