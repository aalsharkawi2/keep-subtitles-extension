const test = require('node:test');
const assert = require('node:assert');
const { cleanCueText, pickTrackIndex } = require('../src/shared/cues.js');
const { upsertSource, removeTab, pickSource, overlayFor } = require('../src/shared/sources.js');

const { parseCaptions, isWordTimed, captionAt, videoIdFromUrl } = require('../src/shared/youtube.js');

const track = (language, mode = 'disabled', kind = 'subtitles') => ({ language, mode, kind });
const snap = (over) => ({ hasSubtitles: true, playing: true, text: 'Hi', title: 'T', ...over });

test('cleanCueText strips markup and decodes entities', () => {
  assert.strictEqual(cleanCueText('<v Sam><i>Fish &amp; chips</i>\n\n  ok '), 'Fish & chips\nok');
  assert.strictEqual(cleanCueText('&amp;lt;'), '&lt;');
});

test('pickTrackIndex prefers choice, then showing, then language, then first', () => {
  const tracks = [track('', 'hidden', 'metadata'), track('de'), track('en-US')];
  assert.strictEqual(pickTrackIndex(tracks, -1, 'en-GB'), 2);
  assert.strictEqual(pickTrackIndex(tracks, 1, 'en-GB'), 1);
  assert.strictEqual(pickTrackIndex(tracks, 0, 'ja'), 1);
  assert.strictEqual(pickTrackIndex([track('de'), track('fr', 'showing')], -1, 'de'), 1);
  assert.strictEqual(pickTrackIndex([track('', 'hidden', 'chapters')], -1, 'en'), -1);
});

test('the most recently started playing video is followed, unless one is pinned', () => {
  let sources = upsertSource({}, 1, 0, snap(), 100);
  sources = upsertSource(sources, 2, 0, snap(), 200);
  sources = upsertSource(sources, 1, 0, snap({ text: 'next' }), 300); // still playing, not restarted
  assert.strictEqual(pickSource(sources, null).tabId, 2);
  assert.strictEqual(pickSource(sources, '1:0').tabId, 1);
  assert.strictEqual(pickSource(removeTab(sources, 2), null).tabId, 1);
});

test('a frame that loses its subtitles is forgotten', () => {
  const sources = upsertSource({}, 1, 0, snap(), 1);
  assert.deepStrictEqual(upsertSource(sources, 1, 0, { hasSubtitles: false }, 2), {});
});

test('the overlay is hidden on the video tab, when paused and when disabled', () => {
  const source = { tabId: 1, playing: true, text: 'Hi', title: 'T' };
  assert.deepStrictEqual(overlayFor(source, 2, true), { text: 'Hi', title: 'T' });
  assert.strictEqual(overlayFor(source, 1, true), null);
  assert.strictEqual(overlayFor({ ...source, playing: false }, 2, true), null);
  assert.strictEqual(overlayFor(source, 2, false), null);
});

test('YouTube caption files are read by video time', () => {
  const lines = parseCaptions(JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 9000 },
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'so in' }, { utf8: ' college' }] },
    { tStartMs: 2500, dDurationMs: 10, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 3000, dDurationMs: 4000, segs: [{ utf8: 'I had to write' }] },
  ] }));
  assert.strictEqual(captionAt(lines, 0.5), '');
  assert.strictEqual(captionAt(lines, 2), 'so in college');
  assert.strictEqual(captionAt(lines, 4), 'so in college\nI had to write');
  assert.strictEqual(captionAt(lines, 6), 'I had to write');
  assert.strictEqual(isWordTimed(lines), false);
  assert.deepStrictEqual(parseCaptions(''), []);
});

test('auto-generated captions build up word by word', () => {
  const lines = parseCaptions(JSON.stringify({ events: [
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'Some' }, { utf8: ' people', tOffsetMs: 300 }] },
    { tStartMs: 2000, dDurationMs: 4000, segs: [{ utf8: 'how' }, { utf8: ' to', tOffsetMs: 250 }] },
  ] }));
  assert.strictEqual(isWordTimed(lines), true);
  assert.strictEqual(captionAt(lines, 1.1), 'Some');
  assert.strictEqual(captionAt(lines, 1.4), 'Some people');
  assert.strictEqual(captionAt(lines, 2.1), 'Some people\nhow');
  assert.strictEqual(captionAt(lines, 2.3), 'Some people\nhow to');
});

test('the video id is found in every kind of YouTube address', () => {
  assert.strictEqual(videoIdFromUrl('https://www.youtube.com/watch?v=abc&t=3'), 'abc');
  assert.strictEqual(videoIdFromUrl('https://www.youtube.com/shorts/abc'), 'abc');
  assert.strictEqual(videoIdFromUrl('https://www.youtube-nocookie.com/embed/abc?rel=0'), 'abc');
  assert.strictEqual(videoIdFromUrl('https://www.youtube.com/'), null);
});

test('a hidden overlay leaves only the restore button, on other tabs', () => {
  const source = { tabId: 1, playing: true, text: '', title: 'T' };
  assert.deepStrictEqual(overlayFor(source, 2, true, true), { collapsed: true });
  assert.strictEqual(overlayFor(source, 1, true, true), null);
  assert.strictEqual(overlayFor(source, 2, false, true), null);
  assert.strictEqual(overlayFor(null, 2, true, true), null);
});

const { parseSubtitleFile, addFile } = require('../src/shared/subtitle-files.js');

test('WebVTT and SRT files are read, thumbnail and chapter files are ignored', () => {
  const vtt = 'WEBVTT\n\n00:01.000 --> 00:03.500 align:start\nHello\nthere\n';
  const srt = '1\r\n00:00:01,000 --> 00:00:03,500\r\nHello\r\n';
  assert.deepStrictEqual(parseSubtitleFile(vtt), [{ start: 1, end: 3.5, text: 'Hello\nthere' }]);
  assert.deepStrictEqual(parseSubtitleFile(srt), [{ start: 1, end: 3.5, text: 'Hello' }]);
  assert.deepStrictEqual(parseSubtitleFile('WEBVTT\n\n00:00.000 --> 00:05.000\nsprite.jpg#xywh=0,0,160,90\n'), []);
  assert.deepStrictEqual(parseSubtitleFile('WEBVTT\n\n00:00.000 --> 05:00.000\nChapter one\n'), []);
});

test('pieces of a segmented track are joined and other files stay separate', () => {
  const line = (start, text) => [{ start, end: start + 2, text }];
  let tracks = addFile([], 'https://a.test/en/seg1.vtt?t=1', line(0, 'one'));
  tracks = addFile(tracks, 'https://a.test/en/seg2.vtt?t=2', line(6, 'two'));
  tracks = addFile(tracks, 'https://a.test/en/seg2.vtt?t=3', line(6, 'two'));
  assert.deepStrictEqual(tracks.map((t) => t.lines.map((l) => l.text)), [['one', 'two']]);
  tracks = addFile(tracks, 'https://a.test/fr/seg1.vtt', line(0, 'un'));
  assert.strictEqual(tracks.length, 2);
});

test('a pause between lines is reported as a gap, not as a reason to hide', () => {
  const source = { tabId: 1, playing: true, text: '', title: 'T' };
  assert.deepStrictEqual(overlayFor(source, 2, true), { gap: true });
  assert.strictEqual(overlayFor({ ...source, playing: false }, 2, true), null);
});

const { wordTimes, textSoFar } = require('../src/shared/cues.js');

test('word-timed WebVTT cues build up as they are spoken', () => {
  const cue = 'first line\nhello<00:00:02.000><c> there</c><00:00:03.000><c> friend</c>';
  assert.deepStrictEqual(wordTimes(cue), [2, 3]);
  assert.strictEqual(textSoFar(cue, 1), 'first line\nhello');
  assert.strictEqual(textSoFar(cue, 2.5), 'first line\nhello there');
  assert.strictEqual(textSoFar(cue, 9), 'first line\nhello there friend');
  assert.strictEqual(textSoFar('<i>plain</i>', 0), 'plain');
});
