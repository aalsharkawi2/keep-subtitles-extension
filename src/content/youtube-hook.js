// Runs inside YouTube's own page context. YouTube stops redrawing captions in hidden tabs, so instead of
// reading them off the screen we keep a copy of the caption file that the player downloads.
(function () {
  'use strict';

  const captured = new Map(); // video id -> the last caption file the player asked for

  function isCaptionUrl(url) {
    return String(url).includes('/api/timedtext');
  }

  function publish(message) {
    window.postMessage(message, location.origin);
  }

  function capture(url, body) {
    if (!body) return;
    const videoId = new URL(url, location.href).searchParams.get('v');
    const message = { source: 'keep-subs-hook', videoId, body };
    captured.set(videoId, message);
    publish(message);
  }

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (isCaptionUrl(url)) {
      this.addEventListener('load', () => {
        const body = this.responseType === 'json' ? JSON.stringify(this.response) : this.responseText;
        capture(url, body);
      });
    }
    return open.call(this, method, url, ...rest);
  };

  const originalFetch = window.fetch;
  window.fetch = function (input, init) {
    const result = originalFetch.call(this, input, init);
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    if (isCaptionUrl(url)) {
      result.then((response) => response.clone().text()).then((body) => capture(url, body)).catch(() => {});
    }
    return result;
  };

  // The reader starts later than this script, so it asks for anything it missed.
  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.source === 'keep-subs-request') captured.forEach(publish);
  });
})();
