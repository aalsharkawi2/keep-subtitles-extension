// Pure subtitle helpers. Loaded as a content script and required by the Node tests.
(function (root) {
  'use strict';

  const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '\u200e', rlm: '\u200f' };

  /** Turns raw WebVTT cue markup (<i>, <v Name>, &amp; ...) into plain text. */
  function cleanCueText(raw) {
    return String(raw || '')
      .replace(/<[^>]*>/g, '')
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => ENTITIES[name])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
  }

  // WebVTT can time single words: "hello<00:00:43.814><c> there</c>".
  const WORD_TIME = /<(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})>/g;

  /** The times in seconds at which words of this cue appear; empty when it is shown whole. */
  function wordTimes(raw) {
    return Array.from(String(raw || '').matchAll(WORD_TIME), ([, h, m, s, ms]) =>
      Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000);
  }

  /** The part of a word-timed cue that has been spoken by `time`. */
  function textSoFar(raw, time) {
    const marks = Array.from(String(raw || '').matchAll(WORD_TIME));
    const times = wordTimes(raw);
    const next = times.findIndex((at) => at > time);
    return cleanCueText(next === -1 ? raw : String(raw).slice(0, marks[next].index));
  }

  function isSubtitleTrack(track) {
    return track.kind === 'subtitles' || track.kind === 'captions';
  }

  /**
   * Chooses which text track to follow and returns its index, or -1 if there is none.
   * Order: the user's choice, the track already on screen, the browser language, the first one.
   */
  function pickTrackIndex(tracks, preferredIndex, language) {
    const list = Array.from(tracks || []);
    const usable = (i) => i >= 0 && i < list.length && isSubtitleTrack(list[i]);
    if (usable(preferredIndex)) return preferredIndex;

    const find = (test) => list.findIndex((t) => isSubtitleTrack(t) && test(t));
    const showing = find((t) => t.mode === 'showing');
    if (showing !== -1) return showing;

    const base = String(language || '').split('-')[0].toLowerCase();
    if (base) {
      const match = find((t) => String(t.language || '').split('-')[0].toLowerCase() === base);
      if (match !== -1) return match;
    }
    return find(() => true);
  }

  const api = { cleanCueText, wordTimes, textSoFar, isSubtitleTrack, pickTrackIndex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KeepSubsCues = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
