// Pure helpers for WebVTT and SRT files captured from any site.
(function (root) {
  'use strict';

  const SEGMENT_SECONDS = 120; // files covering less than this are pieces of a longer track
  const TIMING = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/;

  const seconds = (h, m, s, ms) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;

  /** Returns [{ start, end, text }] for WebVTT or SRT text, or [] when it holds no subtitles. */
  function parseSubtitleFile(body) {
    const lines = [];
    for (const block of String(body || '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
      const rows = block.split('\n');
      const at = rows.findIndex((row) => TIMING.test(row));
      if (at === -1) continue;
      const t = TIMING.exec(rows[at]);
      const text = rows.slice(at + 1).join('\n').trim();
      if (text) lines.push({ start: seconds(t[1], t[2], t[3], t[4]), end: seconds(t[5], t[6], t[7], t[8]), text });
    }
    return isSpeech(lines) ? lines : [];
  }

  /** Players also ship preview thumbnails and chapter lists in the same format. */
  function isSpeech(lines) {
    if (!lines.length) return false;
    if (lines.some((line) => /#xywh=|\.(jpe?g|png|webp)(\?|#|$)/i.test(line.text))) return false;
    const durations = lines.map((line) => line.end - line.start).sort((a, b) => a - b);
    return durations[Math.floor(durations.length / 2)] < 30;
  }

  /** Pieces of one track differ only in their numbers. */
  function trackKey(url) {
    return String(url).split(/[?#]/)[0].replace(/\d+/g, '#');
  }

  const span = (lines) => lines[lines.length - 1].end - lines[0].start;

  /**
   * Adds a captured file to the list of tracks and returns the new list, newest last.
   * Pieces of a segmented track are joined; a complete file replaces what was there.
   */
  function addFile(tracks, url, lines) {
    if (!lines.length) return tracks;
    const key = trackKey(url);
    const previous = tracks.find((track) => track.key === key);
    let merged = lines;
    if (previous && span(lines) < SEGMENT_SECONDS) {
      const unique = new Map([...previous.lines, ...lines].map((line) => [`${line.start} ${line.text}`, line]));
      merged = [...unique.values()].sort((a, b) => a.start - b.start);
    }
    const name = String(url).split(/[?#]/)[0].split('/').pop();
    return [...tracks.filter((track) => track.key !== key), { key, label: name || 'Subtitles', lines: merged }].slice(-12);
  }

  const api = { parseSubtitleFile, trackKey, addFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KeepSubsFiles = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
