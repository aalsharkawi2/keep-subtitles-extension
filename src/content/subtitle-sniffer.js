// Runs inside every page: notices subtitle files that any video player downloads, and passes a copy to the
// extension. It only observes; requests and responses reach the page unchanged.
(function () {
  'use strict';

  const MAX_BYTES = 3 * 1024 * 1024;
  const captured = new Map(); // url -> message

  const looksLikeSubtitles = (text) =>
    /^\uFEFF?\s*WEBVTT/.test(text) || /^\uFEFF?\s*\d+\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(text);

  function publish(url, body) {
    if (body.length > MAX_BYTES || !looksLikeSubtitles(body)) return;
    const message = { source: 'keep-subs-file', url: new URL(url, location.href).href, body };
    captured.set(message.url, message);
    if (captured.size > 200) captured.delete(captured.keys().next().value);
    window.postMessage(message, '*');
  }

  /** Decides from the headers whether a response is worth reading, so video data is never copied. */
  function mightBeSubtitles(url, type, length) {
    if (/\.(vtt|srt|webvtt)([?#]|$)/i.test(url) || /vtt|subrip/i.test(type)) return true;
    return /^(text\/plain|application\/octet-stream|binary\/)/i.test(type) && length > 0 && length < MAX_BYTES;
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = originalFetch.apply(this, args);
    result.then((response) => {
      const type = response.headers.get('content-type') || '';
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || !mightBeSubtitles(response.url, type, length)) return;
      response.clone().text().then((body) => publish(response.url, body)).catch(() => {});
    }).catch(() => {});
    return result;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.addEventListener('load', () => {
      try {
        const address = this.responseURL || String(url);
        const type = this.getResponseHeader('content-type') || '';
        if (this.responseType === '' || this.responseType === 'text') {
          publish(address, this.responseText);
        } else if (this.responseType === 'arraybuffer' && this.response) {
          if (mightBeSubtitles(address, type, this.response.byteLength)) {
            publish(address, new TextDecoder().decode(this.response));
          }
        }
      } catch {
        // Never let observing break the page.
      }
    });
    return open.call(this, method, url, ...rest);
  };

  // The reader starts later than this script, so it asks for anything it missed.
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'keep-subs-request') return;
    captured.forEach((message) => window.postMessage(message, '*'));
  });
})();
