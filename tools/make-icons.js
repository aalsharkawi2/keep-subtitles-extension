// Renders icons/icon.svg to the PNG sizes the browser needs, using an installed Chrome or Edge.
// Set CHROME_PATH if Chrome is not in the default Windows location. Run with: npm run icons
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const icons = path.join(__dirname, '..', 'icons');

async function main() {
  const svg = fs.readFileSync(path.join(icons, 'icon.svg'), 'utf8');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-sync', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  let nextId = 0;
  let buffer = '';
  const pending = new Map();
  chrome.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) !== -1; buffer = buffer.slice(end + 1)) {
      const message = JSON.parse(buffer.slice(0, end));
      pending.get(message.id)?.(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve) => {
    pending.set(++nextId, resolve);
    chrome.stdio[3].write(JSON.stringify({ id: nextId, method, params, sessionId }) + '\0');
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, sessionId);
  for (const size of [16, 32, 48, 128]) {
    await send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false }, sessionId);
    const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    await send('Runtime.evaluate', {
      expression: `new Promise((done) => {
        document.body.style.margin = 0;
        const image = new Image(${size}, ${size});
        image.onload = () => requestAnimationFrame(() => requestAnimationFrame(done));
        image.style.display = 'block';
        image.src = '${source}';
        document.body.replaceChildren(image);
      })`,
      awaitPromise: true,
    }, sessionId);
    const { data } = await send('Page.captureScreenshot', {}, sessionId);
    fs.writeFileSync(path.join(icons, `icon-${size}.png`), Buffer.from(data, 'base64'));
  }
  await send('Browser.close');
  chrome.kill();
}

main();
