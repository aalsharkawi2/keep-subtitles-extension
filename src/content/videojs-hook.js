// Runs in the page's own context. Video.js players often keep captions in JavaScript and draw them
// themselves, so the <video> element has no text tracks. This hands the player's cue list to the extension.
(function () {
  'use strict';

  const sent = new WeakMap(); // video -> signature of what was last handed over
  let nextId = 0;

  function captionTrack(player) {
    const tracks = Array.from(player.textTracks()).filter((t) => t.kind === 'captions' || t.kind === 'subtitles');
    return tracks.find((t) => t.mode === 'showing') || tracks[0] || null;
  }

  function scan() {
    for (const element of document.querySelectorAll('.video-js')) {
      const video = element.querySelector('video');
      const player = element.player;
      if (!video || typeof player?.textTracks !== 'function') continue;

      const track = captionTrack(player);
      // A disabled track is never downloaded. 'hidden' loads it without drawing it.
      if (track && track.mode === 'disabled') track.mode = 'hidden';
      const cues = Array.from(track?.cues || []);
      const signature = `${track?.src} ${track?.language} ${track?.label} ${cues.length} ${cues[0]?.text}`;
      if (sent.get(video) === signature) continue;
      // Nothing to say about a player that never had captions.
      if (!cues.length && !sent.has(video)) continue;
      sent.set(video, signature);

      video.dataset.keepSubsId ||= `videojs-${++nextId}`;
      window.postMessage({
        source: 'keep-subs-videojs',
        id: video.dataset.keepSubsId,
        lines: cues.map((cue) => ({ start: cue.startTime, end: cue.endTime, text: cue.text })),
      }, '*');
    }
  }

  // The reader may start after this script, so it can ask to be told again.
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-request') return;
    document.querySelectorAll('.video-js video').forEach((video) => sent.delete(video));
    scan();
  });

  setInterval(scan, 1000);
})();
