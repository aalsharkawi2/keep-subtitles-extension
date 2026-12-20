// Runs in every frame: reads the current subtitle of the main video and reports it.
(function () {
  'use strict';

  const { cleanCueText, wordTimes, textSoFar, isSubtitleTrack, pickTrackIndex } = globalThis.KeepSubsCues;
  const MEDIA_EVENTS = ['play', 'playing', 'pause', 'ended', 'seeked', 'timeupdate', 'loadedmetadata', 'emptied'];

  let enabled = true;
  let preferredIndex = -1;
  let watchedTrack = null;
  let restoreMode = false; // true when we switched a disabled track on ourselves
  let lastSent = '';
  let timer = null;

  // YouTube does not use text tracks; youtube-hook.js hands us the caption file instead.
  const isYouTube = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);
  const youTubeCaptions = new Map(); // video id -> parsed lines

  const playerLines = new Map(); // video id -> cues handed over by videojs-hook.js

  let fileTracks = []; // subtitle files captured by subtitle-sniffer.js, newest last
  let preferredFile = null; // key of the file the user picked in the popup

  /** Current line from captured files, or null when none fits this video. */
  function fileCaption(video) {
    // A file that runs far past the end of the video belongs to something else, such as before an advert.
    const fitting = fileTracks.filter((t) => !(video.duration > 0) || t.lines[t.lines.length - 1].end < video.duration + 60);
    if (!fitting.length) return null;
    const track = fitting.find((t) => t.key === preferredFile) || fitting[fitting.length - 1];
    const text = track.lines
      .filter((line) => line.start <= video.currentTime && video.currentTime < line.end)
      .map((line) => textSoFar(line.text, video.currentTime))
      .filter(Boolean)
      .join('\n');
    // Some sites time every word, like auto-generated captions.
    track.words ??= track.lines.map((line) => ({ words: wordTimes(line.text).map((at) => ({ at })) }));
    const rolling = track.words.some((line) => line.words.length);
    if (rolling) setWordClock(video, track.words);
    return {
      text,
      ...(rolling && { rolling }),
      tracks: fitting.map((t) => ({ index: fileTracks.indexOf(t), label: t.label })),
      trackIndex: fileTracks.indexOf(track),
      fromFile: true,
    };
  }

  // A new video on the same page must not inherit the previous one's subtitle files.
  const GRACE_MS = 4000; // players often download subtitles just before switching to the new video
  const sources = new WeakMap(); // video -> the source it was last seen with
  const setAside = new Map(); // video identity -> its files, for when it returns after an advert
  let followed = null; // { video, identity }

  function followVideo(video) {
    if (!video?.currentSrc || !(video.duration > 0)) return;
    const known = sources.get(video);
    if (known === video.currentSrc && followed?.video === video) return;
    const identity = `${location.pathname}|${document.title}|${Math.round(video.duration)}`;
    const changed = known ? known !== video.currentSrc : followed && !followed.video.isConnected;
    if (changed && followed) {
      const isRecent = (t) => Date.now() - t.receivedAt < GRACE_MS;
      setAside.set(followed.identity, fileTracks.filter((t) => !isRecent(t)));
      const recent = fileTracks.filter(isRecent);
      // Only after something else played in between; two videos in a row can look alike.
      const earlier = identity !== followed.identity ? setAside.get(identity) : null;
      const restored = (earlier || []).filter((t) => !recent.some((r) => r.key === t.key));
      fileTracks = [...restored, ...recent];
      preferredFile = null;
    }
    sources.set(video, video.currentSrc);
    followed = { video, identity };
  }

  // Some players keep their <video> inside a shadow root, which ordinary searches and events do not reach.
  const shadowRoots = new Set();

  function shadowRootOf(element) {
    if (element.shadowRoot) return element.shadowRoot;
    // Closed roots are open to extensions through this API.
    return element instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot?.(element) : null;
  }

  function findShadowRoots(node) {
    for (const element of node.querySelectorAll('*')) {
      if (element.localName === 'keep-subtitles-overlay') continue;
      const root = shadowRootOf(element);
      if (!root) continue;
      if (!shadowRoots.has(root)) {
        shadowRoots.add(root);
        MEDIA_EVENTS.forEach((name) => root.addEventListener(name, report, true));
      }
      findShadowRoots(root);
    }
  }

  function allVideos() {
    for (const root of shadowRoots) {
      if (!root.host.isConnected) shadowRoots.delete(root);
    }
    return [document, ...shadowRoots].flatMap((root) => Array.from(root.querySelectorAll('video')));
  }

  function mainVideo() {
    const score = (v) =>
      (!v.paused && !v.ended ? 1e12 : 0) +
      (Array.from(v.textTracks).some(isSubtitleTrack) ? 1e9 : 0) +
      v.clientWidth * v.clientHeight;
    return allVideos().sort((a, b) => score(b) - score(a))[0] || null;
  }

  function watchTrack(track) {
    if (track === watchedTrack) {
      // Some players switch unused tracks off again.
      if (track && track.mode === 'disabled') track.mode = 'hidden';
      return;
    }
    releaseTrack();
    watchedTrack = track;
    if (!track) return;
    // 'hidden' loads cues without drawing them on the video.
    if (track.mode === 'disabled') {
      track.mode = 'hidden';
      restoreMode = true;
    }
    track.addEventListener('cuechange', report);
  }

  function releaseTrack() {
    if (!watchedTrack) return;
    watchedTrack.removeEventListener('cuechange', report);
    if (restoreMode && watchedTrack.mode === 'hidden') watchedTrack.mode = 'disabled';
    watchedTrack = null;
    restoreMode = false;
  }

  // 'timeupdate' fires only about four times a second, which bunches words together. Text track cues are
  // announced on time even in hidden tabs, so an invisible track holds one empty cue per word.
  const wordClocks = new WeakMap(); // video -> { track, lines }

  function setWordClock(video, lines) {
    let clock = wordClocks.get(video);
    if (clock?.lines === lines) return;
    if (!clock) {
      // 'metadata' tracks are never drawn and never offered as subtitles.
      clock = { track: video.addTextTrack('metadata') };
      clock.track.mode = 'hidden';
      wordClocks.set(video, clock);
    }
    clock.lines = lines;
    clock.track.oncuechange = report;
    Array.from(clock.track.cues || []).forEach((cue) => clock.track.removeCue(cue));
    const times = new Set(lines.flatMap((line) => line.words.map((word) => word.at)));
    times.forEach((at) => clock.track.addCue(new VTTCue(at, at + 0.05, '')));
  }

  /** The YouTube caption for this moment, or null when captions are off or not loaded. */
  function youTubeCaption(video) {
    const { captionAt, isWordTimed, videoIdFromUrl } = globalThis.KeepSubsYouTube;
    const lines = youTubeCaptions.get(videoIdFromUrl(location.href));
    const button = document.querySelector('.ytp-subtitles-button');
    if (!lines || button?.getAttribute('aria-pressed') === 'false') return null;
    // During an advert the video clock belongs to the advert.
    const text = document.querySelector('.ad-showing') ? '' : captionAt(lines, video.currentTime);
    const rolling = isWordTimed(lines);
    if (rolling) setWordClock(video, lines);
    return { text, rolling };
  }

  function snapshot() {
    const video = mainVideo();
    if (!video) {
      releaseTrack();
      return { hasSubtitles: false };
    }
    followVideo(video);
    const base = { playing: !video.paused && !video.ended, title: document.title || location.hostname };

    const index = pickTrackIndex(video.textTracks, preferredIndex, navigator.language);
    // Some players add an empty text track and draw the captions themselves; prefer a captured file then.
    if (index !== -1 && (video.textTracks[index].cues?.length || !fileTracks.length)) {
      const track = video.textTracks[index];
      watchTrack(track);
      const text = Array.from(track.activeCues || [], (cue) => cleanCueText(cue.text)).filter(Boolean).join('\n');
      const tracks = Array.from(video.textTracks, (t, i) => ({ t, i }))
        .filter(({ t }) => isSubtitleTrack(t))
        .map(({ t, i }) => ({ index: i, label: t.label || t.language || `Track ${i + 1}` }));
      return { ...base, hasSubtitles: true, tracks, trackIndex: index, text };
    }

    releaseTrack();
    if (isYouTube) {
      const caption = youTubeCaption(video);
      if (caption) return { ...base, ...caption, hasSubtitles: true, tracks: [], trackIndex: -1 };
    }
    const lines = playerLines.get(video.dataset.keepSubsId);
    if (lines?.length) {
      const text = lines
        .filter((line) => line.start <= video.currentTime && video.currentTime < line.end)
        .map((line) => cleanCueText(line.text))
        .filter(Boolean)
        .join('\n');
      return { ...base, hasSubtitles: true, tracks: [], trackIndex: -1, text };
    }
    const fromFile = fileCaption(video);
    if (fromFile) return { ...base, ...fromFile, hasSubtitles: true };
    return { ...base, hasSubtitles: false };
  }

  function send(data) {
    // chrome.runtime.id disappears once the extension is reloaded or removed.
    if (!chrome.runtime?.id) return stop();
    chrome.runtime.sendMessage({ type: 'snapshot', snapshot: data }).catch(() => {});
  }

  function report() {
    if (!enabled) return;
    const data = snapshot();
    const serialized = JSON.stringify(data);
    if (serialized === lastSent) return;
    // Stay silent on pages that never had subtitles.
    if (!data.hasSubtitles && !lastSent) return;
    lastSent = serialized;
    send(data);
  }

  function start() {
    MEDIA_EVENTS.forEach((name) => document.addEventListener(name, report, true));
    // Catches late tracks, new players and removed videos.
    timer = setInterval(() => {
      findShadowRoots(document);
      report();
    }, 1000);
    findShadowRoots(document);
    report();
  }

  function stop() {
    for (const root of [document, ...shadowRoots]) {
      MEDIA_EVENTS.forEach((name) => root.removeEventListener(name, report, true));
    }
    shadowRoots.clear();
    clearInterval(timer);
    releaseTrack();
  }

  function setEnabled(value) {
    if (value === enabled) return;
    enabled = value;
    lastSent = '';
    if (enabled) start();
    else stop();
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-file') return;
    const { parseSubtitleFile, addFile } = globalThis.KeepSubsFiles;
    followVideo(mainVideo()); // drop the previous video's files before adding this one
    const lines = parseSubtitleFile(event.data.body);
    if (!lines.length) return;
    fileTracks = addFile(fileTracks, event.data.url, lines);
    fileTracks[fileTracks.length - 1].receivedAt = Date.now();
    report();
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-videojs') return;
    playerLines.set(event.data.id, event.data.lines);
    report();
  });

  // TikTok: one subtitle file per reel, matched to its <video> by tiktok-hook.js.
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-item') return;
    playerLines.set(event.data.id, globalThis.KeepSubsFiles.parseSubtitleFile(event.data.body));
    report();
  });

  if (isYouTube) {
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.data?.source !== 'keep-subs-hook') return;
      const lines = globalThis.KeepSubsYouTube.parseCaptions(event.data.body);
      if (!lines.length) return;
      youTubeCaptions.set(event.data.videoId, lines);
      report();
    });
  }
  // Ask the page scripts for anything they handed over before this script started.
  window.postMessage({ source: 'keep-subs-request' }, '*');

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'set-track') {
      preferredIndex = message.index;
      preferredFile = fileTracks[message.index]?.key ?? null;
      report();
    } else if (message.type === 'resend') {
      lastSent = '';
      report();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) setEnabled(changes.enabled.newValue !== false);
  });

  window.addEventListener('pagehide', () => {
    if (lastSent) send({ hasSubtitles: false });
    lastSent = '';
  });

  chrome.storage.local.get({ enabled: true }).then((settings) => {
    enabled = settings.enabled;
    if (enabled) start();
  });
})();
