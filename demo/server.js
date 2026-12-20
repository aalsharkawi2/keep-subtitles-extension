// Tiny static server for the demo page. The subtitles are generated in memory.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const SECONDS = 60;

function vtt(label) {
  const time = (s) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000`;
  let out = 'WEBVTT\n\n';
  for (let s = 0; s < SECONDS; s += 2) out += `${time(s)} --> ${time(s + 2)}\n${label} ${s / 2 + 1}\n\n`;
  return out;
}

function createServer() {
  const files = {
    '/': ['text/html; charset=utf-8', () => fs.readFileSync(path.join(__dirname, 'index.html'))],
    '/reading': ['text/html; charset=utf-8', () => '<!doctype html><title>Reading tab</title><h1>Another tab</h1>'],
    '/captions.en.vtt': ['text/vtt; charset=utf-8', () => vtt('English line')],
    '/captions.fr.vtt': ['text/vtt; charset=utf-8', () => vtt('Ligne française')],
  };

  return http.createServer((request, response) => {
    const file = files[request.url.split('?')[0]];
    if (!file) return response.writeHead(404).end('Not found');
    response.writeHead(200, { 'Content-Type': file[0] }).end(file[1]());
  });
}

module.exports = { createServer };

if (require.main === module) {
  createServer().listen(8123, '127.0.0.1', () => console.log('Demo video: http://127.0.0.1:8123'));
}
