// End-to-end check: loads the extension into a throwaway headless Chrome profile over the DevTools pipe.
// Set CHROME_PATH if Chrome is not in the default Windows location. Pass a file path to save a screenshot.
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../demo/server.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(chrome) {
  let nextId = 0;
  let buffer = '';
  const pending = new Map();
  chrome.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      closeStrangers(send, message);
      if (message.method === 'Fetch.requestPaused') serveFakeYouTube(send, message);
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  return send;
}

// Extensions that Edge adds on its own can open welcome tabs, which steal focus from the pages under test.
function closeStrangers(send, { method, params }) {
  if (method !== 'Target.targetCreated' && method !== 'Target.targetInfoChanged') return;
  const { type, url, targetId } = params.targetInfo;
  const ours = /^($|about:|chrome-extension:|http:\/\/127\.0\.0\.1|https:\/\/(www\.youtube\.com|www\.tiktok\.com|player\.test|unknown\.test))/;
  if (type === 'page' && !ours.test(url)) send('Target.closeTarget', { targetId }).catch(() => {});
}

// Real YouTube withholds captions from automated browsers, so a stand-in page is served under its address.
// It never draws the captions, just as the real player does not while its tab is hidden.
const FAKE_YOUTUBE = `<!doctype html><title>Fake YouTube</title><video></video>
<button class="ytp-subtitles-button" aria-pressed="true">CC</button>
<script>
  const wav = new Uint8Array(44 + 480000).fill(128, 44);
  const view = new DataView(wav.buffer);
  [[0, 0x46464952], [4, 480036], [8, 0x45564157], [12, 0x20746d66], [16, 16], [20, 0x10001], [24, 8000], [28, 8000],
   [32, 0x80001], [36, 0x61746164], [40, 480000]].forEach(([at, value]) => view.setUint32(at, value, true));
  document.querySelector('video').src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  const request = new XMLHttpRequest();
  request.open('GET', '/api/timedtext?v=fake&fmt=json3');
  request.send();
</script>`;

// Numbered words, 150 ms apart, eight to a line, like auto-generated captions.
const FAKE_CAPTIONS = JSON.stringify({
  events: Array.from({ length: 30 }, (_, i) => ({
    tStartMs: i * 2000,
    dDurationMs: 4000,
    segs: Array.from({ length: 8 }, (_, k) => ({ utf8: ` w${i * 8 + k}`, tOffsetMs: k * 150 })),
  })),
});

// A stand-in for a Video.js player that keeps its captions in JavaScript (no text tracks on the <video>).
const FAKE_PLAYER = FAKE_YOUTUBE.replace('<video></video>', '<div class="video-js"><video></video></div>')
  .replace(/const request[\s\S]*send\(\);/, `document.querySelector('.video-js').player = { textTracks: () => [{
    kind: 'captions', mode: 'showing', language: 'en', src: 'captions.vtt',
    cues: Array.from({ length: 30 }, (_, i) => ({ startTime: i * 2, endTime: i * 2 + 2, text: '<i>Player line ' + (i + 1) + '</i>' })),
  }] };`);

// A stand-in for an unknown site: its own player script downloads an SRT/VTT file and draws it itself.
const UNKNOWN_SITE = FAKE_YOUTUBE.replace(/const request[\s\S]*send\(\);/, "fetch('/subs/en.vtt');");
const UNKNOWN_SUBS = 'WEBVTT\n\n' + Array.from({ length: 10 }, (_, i) =>
  `00:${String(i * 2).padStart(2, '0')}.000 --> 00:${String(i * 2 + 1).padStart(2, '0')}.200\nFile line ${i + 1}\n\n`).join('');

// A stand-in for TikTok's feed: two reels with their own files, and one without subtitles.
const FAKE_TIKTOK = FAKE_YOUTUBE.replace(/const request[\s\S]*send\(\);/, `
  const video = document.querySelector('video');
  window.showReel = (id) => {
    const subtitleInfos = id === 'silent' ? [] : [{ Format: 'webvtt', Source: 'ASR', Url: '/subs/' + id }];
    video.__reactFiber$test = { memoizedProps: { item: { id, video: { duration: 60, subtitleInfos } } } };
  };
  showReel('first');`);

// A stand-in for players like VK Video: the <video> sits in a closed shadow root, and the subtitle file
// has no file extension and times every word.
const SHADOW_SITE = FAKE_YOUTUBE.replace('<video></video>', '<div id="player"></div>')
  .replace("document.querySelector('video').src", "window.video = document.getElementById('player').attachShadow({ mode: 'closed' }).appendChild(document.createElement('video')); video.src")
  .replace(/const request[\s\S]*send\(\);/, "fetch('/shadow-subs?type=8');");
const SHADOW_SUBS = 'WEBVTT\n\n00:00.000 --> 00:20.000\nShadow<00:00:04.000><c> player</c><00:00:06.000><c> words</c>\n';

function serveFakeYouTube(send, { params, sessionId }) {
  if (params.request.url.startsWith('https://unknown.test/shadow')) {
    const subs = params.request.url.includes('shadow-subs');
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: subs ? 'text/vtt' : 'text/html' }],
      body: Buffer.from(subs ? SHADOW_SUBS : SHADOW_SITE).toString('base64'),
    }, sessionId).catch(() => {});
    return;
  }
  if (params.request.url.startsWith('https://www.tiktok.com/')) {
    const reel = /\/subs\/(\w+)/.exec(params.request.url)?.[1];
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: reel ? 'text/plain' : 'text/html' }],
      body: Buffer.from(reel ? `WEBVTT\n\n00:00.000 --> 00:20.000\nReel ${reel}\n` : FAKE_TIKTOK).toString('base64'),
    }, sessionId).catch(() => {});
    return;
  }
  if (params.request.url.startsWith('https://unknown.test/')) {
    const subs = params.request.url.endsWith('.vtt');
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: subs ? 'text/vtt' : 'text/html' }],
      body: Buffer.from(subs ? UNKNOWN_SUBS : UNKNOWN_SITE).toString('base64'),
    }, sessionId).catch(() => {});
    return;
  }
  if (params.request.url.startsWith('https://player.test/')) {
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
      body: Buffer.from(FAKE_PLAYER).toString('base64'),
    }, sessionId).catch(() => {});
    return;
  }
  const captions = params.request.url.includes('/api/timedtext');
  send('Fetch.fulfillRequest', {
    requestId: params.requestId,
    responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: captions ? 'application/json' : 'text/html' }],
    body: Buffer.from(captions ? FAKE_CAPTIONS : FAKE_YOUTUBE).toString('base64'),
  }, sessionId).catch(() => {});
}

/** Text inside the overlay, read through its closed shadow root. Empty when hidden. */
async function overlayText(send, session) {
  const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, session);
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const host = find(root, (n) => n.localName === 'keep-subtitles-overlay');
  if (!host) return '';
  const caption = find(host, (n) => (n.attributes || []).includes('caption'));
  return (caption?.children || []).map((n) => n.nodeValue).join('');
}

/** Centre of an overlay element with the given class, or null when it is not on the page. */
async function overlaySpot(send, session, className) {
  const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, session);
  const hosts = (node) => (node.localName === 'keep-subtitles-overlay' ? 1 : 0) +
    (node.children || []).reduce((sum, child) => sum + hosts(child), 0);
  assert.ok(hosts(root) <= 1, 'the page has more than one overlay');
  const find = (node) => {
    const at = (node.attributes || []).indexOf('class');
    if (at !== -1 && node.attributes[at + 1].split(' ')[0] === className) return node;
    for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const node = find(root);
  if (!node) return null;
  const { model } = await send('DOM.getBoxModel', { backendNodeId: node.backendNodeId }, session);
  const [x1, y1, , , x3, y3] = model.border;
  return { x: (x1 + x3) / 2, y: (y1 + y3) / 2, width: x3 - x1, height: y3 - y1 };
}

async function clickOverlay(send, session, className) {
  const { x, y } = await waitFor(() => overlaySpot(send, session, className), `the ${className} button`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, session);
  }
}

async function clickOverlayIfThere(send, session, className) {
  await sleep(1000);
  if (await overlaySpot(send, session, className)) await clickOverlay(send, session, className);
}

async function waitFor(check, label) {
  for (let i = 0; i < 50; i++) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function main() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-subs-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-sync', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--lang=en-US',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const send = connect(chrome);
  await send('Target.setDiscoverTargets', { discover: true });

  const open = async (url) => {
    const { targetId } = await send('Target.createTarget', { url });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const run = async (expression) =>
      (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
    await waitFor(() => run('document.readyState === "complete" && location.href !== "about:blank"'), url);
    return { targetId, sessionId, run };
  };

  const snap = async (page, file) => {
    const { data } = await send('Page.captureScreenshot', {}, page.sessionId);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };

  try {
    // A tab that was already open before the extension was installed or reloaded.
    const early = await open(`${origin}/reading`);
    const { id } = await send('Extensions.loadUnpacked', { path: path.resolve(__dirname, '..') });
    await sleep(500);
    const video = await open(`${origin}/`);
    await waitFor(() => video.run('document.getElementById("video").readyState > 0'), "the demo clip");
    await video.run('document.getElementById("video").play()');
    const reading = await open(`${origin}/reading`);
    await send('Target.activateTarget', { targetId: reading.targetId });

    const first = await waitFor(() => overlayText(send, reading.sessionId), 'subtitle on the other tab');
    assert.match(first, /^English line \d+$/);
    console.log('ok - subtitle appears on the other tab:', first);

    await waitFor(async () => {
      const text = await overlayText(send, reading.sessionId);
      return text && text !== first;
    }, 'the next line');
    console.log('ok - subtitle keeps updating while the video tab is in the background');

    await send('Target.activateTarget', { targetId: early.targetId });
    await waitFor(() => overlayText(send, early.sessionId), 'subtitle on a tab opened before the extension');
    console.log('ok - subtitle appears on tabs that were already open');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(() => overlayText(send, reading.sessionId), 'overlay to return');

    if (process.argv[2]) await snap(reading, process.argv[2]);

    await video.run('document.getElementById("video").pause()');
    await waitFor(async () => !(await overlayText(send, reading.sessionId)), 'overlay to hide on pause');
    console.log('ok - overlay hides when the video is paused');

    // Press play on the visible tab, as a user would. Silent media started while hidden can be paused by the browser.
    await send('Target.activateTarget', { targetId: video.targetId });
    await video.run('document.getElementById("video").play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(() => overlayText(send, reading.sessionId), 'overlay to return');
    await send('Target.activateTarget', { targetId: video.targetId });
    await sleep(2500);
    assert.strictEqual(await overlayText(send, video.sessionId), '');
    assert.strictEqual(await overlayText(send, reading.sessionId), '');
    console.log('ok - no overlay on the video tab itself');

    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(() => overlayText(send, reading.sessionId), 'overlay after switching back');
    const popup = await open(`chrome-extension://${id}/src/popup/popup.html`);
    await waitFor(() => popup.run('document.querySelectorAll(".source").length === 1'), 'video listed in the popup');
    await popup.run(`(() => { const s = document.querySelector('.source select'); s.value = '1';
      s.dispatchEvent(new Event('change')); })()`);
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(async () => (await overlayText(send, reading.sessionId)).startsWith('Ligne'), 'French track');
    console.log('ok - popup lists the video and switches the subtitle language');

    await waitFor(() => popup.run('document.getElementById("shortcut").textContent.startsWith("AltS ")'), 'the shortcut in the popup');
    console.log('ok - the browser assigned the Alt+S shortcut');

    await popup.run('document.getElementById("enabled").click()');
    await waitFor(async () => !(await overlayText(send, reading.sessionId)), 'overlay to turn off');
    await popup.run('document.getElementById("enabled").click()');
    await waitFor(() => overlayText(send, reading.sessionId), 'overlay to turn back on');
    console.log('ok - the on/off switch works');

    await clickOverlay(send, reading.sessionId, 'hide');
    await waitFor(() => overlaySpot(send, reading.sessionId, 'restore'), 'the restore button');
    assert.strictEqual(await overlaySpot(send, reading.sessionId, 'box'), null);
    const from = await overlaySpot(send, reading.sessionId, 'restore');
    const to = { x: 120, y: 90 };
    const mouse = (type, point) => send('Input.dispatchMouseEvent', { type, ...point, button: 'left', buttons: 1, clickCount: 1 }, reading.sessionId);
    await mouse('mousePressed', { x: from.x, y: from.y });
    for (let step = 1; step <= 5; step++) {
      await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * step) / 5, y: from.y + ((to.y - from.y) * step) / 5 });
    }
    const midway = await overlaySpot(send, reading.sessionId, 'restore');
    assert.ok(Math.abs(midway.x - to.x) < 3 && Math.abs(midway.y - to.y) < 3, `the button must follow the pointer while dragged: at ${midway.x},${midway.y}, started ${from.x},${from.y}`);
    await mouse('mouseReleased', to);
    await sleep(2500);
    const moved = await overlaySpot(send, reading.sessionId, 'restore');
    assert.ok(moved, 'dragging must not count as a click');
    assert.ok(Math.abs(moved.x - to.x) < 3 && Math.abs(moved.y - to.y) < 3, `button ended at ${moved.x},${moved.y}`);
    console.log('ok - the show button can be dragged and stays where it was put');
    await clickOverlay(send, reading.sessionId, 'restore');
    await waitFor(() => overlayText(send, reading.sessionId), 'subtitles to come back');
    assert.strictEqual(await overlaySpot(send, reading.sessionId, 'restore'), null);
    console.log('ok - the hide and show buttons work');

    // A long title must scroll inside the ribbon without widening the box.
    const before = await overlaySpot(send, reading.sessionId, 'box');
    await video.run('document.title = "A very long video title that goes on and on ".repeat(4)');
    await sleep(2500);
    const after = await overlaySpot(send, reading.sessionId, 'box');
    assert.ok(Math.abs(after.width - before.width) < 2, `box width changed from ${before.width} to ${after.width}`);
    const first_x = (await overlaySpot(send, reading.sessionId, 'ticker')).x;
    await sleep(500);
    assert.ok((await overlaySpot(send, reading.sessionId, 'ticker')).x !== first_x, 'the title is not moving');
    console.log('ok - a long title scrolls without widening the box');
    if (process.argv[2]) await snap(reading, process.argv[2].replace('.png', '-ribbon.png'));

    await send('Target.closeTarget', { targetId: video.targetId });
    await waitFor(async () => !(await overlayText(send, reading.sessionId)), 'overlay to clear');
    console.log('ok - overlay clears when the video tab is closed');

    const youTube = await open(`${origin}/reading`);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*://www.youtube.com/*' }] }, youTube.sessionId);
    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=fake' }, youTube.sessionId);
    await send('Target.activateTarget', { targetId: youTube.targetId });
    await waitFor(() => youTube.run('document.querySelector("video")?.readyState > 0'), 'the fake YouTube video');
    await youTube.run('document.querySelector("video").play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    const line = await waitFor(() => overlayText(send, reading.sessionId), 'a YouTube caption on the other tab');
    assert.match(line, /w\d+$/);
    // Watch the newest word for a few seconds: it must advance one word at a time.
    const seen = [];
    for (const until = Date.now() + 5000; Date.now() < until; await sleep(20)) {
      const newest = Number(/(\d+)$/.exec(await overlayText(send, reading.sessionId))?.[1]);
      if (Number.isInteger(newest) && newest !== seen.at(-1)) seen.push(newest);
    }
    const jumps = seen.slice(1).filter((word, i) => word !== seen[i] + 1).length;
    assert.ok(seen.length > 8, `only ${seen.length} words seen`);
    assert.strictEqual(jumps, 0, `words arrived in bunches (${jumps} times): ${seen.join(' ')}`);
    if (process.argv[2]) {
      await snap(reading, process.argv[2].replace('.png', '-rolling.png'));
      await clickOverlay(send, reading.sessionId, 'hide');
      await waitFor(() => overlaySpot(send, reading.sessionId, 'restore'), 'the restore button');
      await snap(reading, process.argv[2].replace('.png', '-hidden.png'));
    }
    console.log(`ok - YouTube captions build up word by word on the other tab (${seen.length} words, none skipped)`);

    const player = await open(`${origin}/reading`);
    await send('Fetch.enable', { patterns: [{ urlPattern: 'https://player.test/*' }] }, player.sessionId);
    await send('Page.navigate', { url: 'https://player.test/' }, player.sessionId);
    await send('Target.closeTarget', { targetId: youTube.targetId });
    await send('Target.activateTarget', { targetId: player.targetId });
    await waitFor(() => player.run('document.querySelector("video")?.readyState > 0'), 'the fake Video.js player');
    await player.run('document.querySelector("video").play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await clickOverlayIfThere(send, reading.sessionId, 'restore');
    await waitFor(async () => /^Player line \d+$/.test(await overlayText(send, reading.sessionId)), 'a Video.js caption');
    console.log('ok - captions held by a Video.js player reach the other tab');

    const unknown = await open(`${origin}/reading`);
    await send('Fetch.enable', { patterns: [{ urlPattern: 'https://unknown.test/*' }] }, unknown.sessionId);
    await send('Page.navigate', { url: 'https://unknown.test/' }, unknown.sessionId);
    await send('Target.closeTarget', { targetId: player.targetId });
    await send('Target.activateTarget', { targetId: unknown.targetId });
    await waitFor(() => unknown.run('document.querySelector("video")?.readyState > 0'), 'the unknown site');
    await unknown.run('document.querySelector("video").play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(async () => /^File line \d+$/.test(await overlayText(send, reading.sessionId)), 'a line from a subtitle file');
    console.log('ok - subtitle files downloaded by an unknown player reach the other tab');

    let blinks = 0;
    const lines = new Set();
    for (const until = Date.now() + 5000; Date.now() < until; await sleep(50)) {
      const box = await overlaySpot(send, reading.sessionId, 'box');
      if (box) lines.add(await overlayText(send, reading.sessionId));
      else blinks++;
    }
    assert.strictEqual(blinks, 0, `the box vanished between lines (${blinks} samples)`);
    assert.ok(lines.size >= 2, 'the lines did not advance');
    console.log('ok - the box stays up through short pauses between lines');

    await unknown.run('document.querySelector("video").currentTime = 30');
    await waitFor(async () => !(await overlaySpot(send, reading.sessionId, 'box')), 'the box to close in a long silence');
    console.log('ok - the box closes during a long silence');

    // Same page, new video without subtitles: the old file must not be shown against it.
    await sleep(4500);
    await unknown.run(`(async () => {
      const video = document.querySelector('video');
      const blob = await (await fetch(video.src)).blob();
      video.src = URL.createObjectURL(blob);
      await video.play();
    })()`);
    for (let i = 0; i < 40; i++, await sleep(100)) {
      assert.strictEqual(await overlayText(send, reading.sessionId), '', 'the previous video\'s subtitles came back');
    }
    console.log('ok - a new video does not inherit the previous subtitles');

    const reels = await open(`${origin}/reading`);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*://www.tiktok.com/*' }] }, reels.sessionId);
    await send('Page.navigate', { url: 'https://www.tiktok.com/' }, reels.sessionId);
    await send('Target.closeTarget', { targetId: unknown.targetId });
    await send('Target.activateTarget', { targetId: reels.targetId });
    await waitFor(() => reels.run('document.querySelector("video")?.readyState > 0'), 'the fake TikTok feed');
    await reels.run('document.querySelector("video").play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(async () => (await overlayText(send, reading.sessionId)) === 'Reel first', 'the first reel');
    await reels.run('showReel("second")');
    await waitFor(async () => (await overlayText(send, reading.sessionId)) === 'Reel second', 'the second reel');
    await reels.run('showReel("silent")');
    await waitFor(async () => !(await overlaySpot(send, reading.sessionId, 'box')), 'no box for a reel without subtitles');
    console.log('ok - each TikTok reel shows only its own subtitles');

    const shadow = await open(`${origin}/reading`);
    await send('Fetch.enable', { patterns: [{ urlPattern: 'https://unknown.test/*' }] }, shadow.sessionId);
    await send('Page.navigate', { url: 'https://unknown.test/shadow' }, shadow.sessionId);
    await send('Target.closeTarget', { targetId: reels.targetId });
    await send('Target.activateTarget', { targetId: shadow.targetId });
    await waitFor(() => shadow.run('window.video?.readyState > 0'), 'the shadow DOM player');
    await shadow.run('video.play()');
    await send('Target.activateTarget', { targetId: reading.targetId });
    await waitFor(async () => (await overlayText(send, reading.sessionId)) === 'Shadow', 'the first word');
    await waitFor(async () => (await overlayText(send, reading.sessionId)) === 'Shadow player', 'the second word');
    console.log('ok - videos inside a shadow root are found, with word-by-word subtitle files');
  } finally {
    await send('Browser.close').catch(() => {});
    chrome.kill();
    server.close();
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome can hold the profile for a moment; it lives in the temp folder.
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
