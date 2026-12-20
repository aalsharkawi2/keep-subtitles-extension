const enabledInput = document.getElementById('enabled');
const fontSizeInput = document.getElementById('fontSize');
const fontSizeValue = document.getElementById('fontSizeValue');
const positionInputs = [...document.querySelectorAll('input[name="position"]')];
const status = document.getElementById('status');
const preview = document.getElementById('preview');
const previewBox = document.getElementById('previewBox');
const list = document.getElementById('sources');

let rendered = ''; // what the list currently shows, to avoid needless redraws

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function showLook(fontSize, position) {
  fontSizeValue.textContent = `${fontSize}px`;
  // The preview is a small picture of the page, so its text is drawn at a reduced scale.
  previewBox.style.fontSize = `${Math.round(fontSize * 0.65)}px`;
  preview.classList.toggle('top', position === 'top');
}

function sourceCard(source, activeKey) {
  const radio = element('input', { type: 'radio', name: 'source', checked: source.key === activeKey });
  radio.addEventListener('change', () => chrome.runtime.sendMessage({ type: 'pin', key: source.key }));

  const card = element('div', { className: 'source' },
    element('label', {},
      radio,
      element('span', { className: 'title', textContent: source.title, title: source.title, dir: 'auto' }),
      element('span', { className: source.playing ? 'badge live' : 'badge', textContent: source.playing ? 'Playing' : 'Paused' })));

  // Says whether the captions in use time every word.
  if (source.rolling !== undefined) {
    const textContent = source.rolling
      ? 'Word-timed captions: word by word'
      : 'These captions have no word timing: whole lines. For word by word, choose "auto-generated" in YouTube.';
    card.append(element('div', { className: 'note', textContent }));
  }

  if (source.tracks.length > 1) {
    const select = element('select', { title: 'Subtitle track' }, ...source.tracks.map((t) =>
      element('option', { value: t.index, textContent: t.label, selected: t.index === source.trackIndex })));
    select.addEventListener('change', () => chrome.runtime.sendMessage({
      type: 'select-track', tabId: source.tabId, frameId: source.frameId, index: Number(select.value),
    }));
    card.append(select);
  }
  return card;
}

function showSources(sources, activeKey) {
  // The current line changes all the time and is not shown here.
  const signature = JSON.stringify([activeKey, sources.map(({ text, ...rest }) => rest)]);
  // Redrawing would close a drop-down the user has open.
  if (signature === rendered || document.activeElement?.tagName === 'SELECT') return;
  rendered = signature;

  if (!sources.length) {
    list.replaceChildren(element('div', { className: 'empty' },
      element('strong', { textContent: 'Nothing to follow yet' }),
      'Play a video that has subtitles. Reload video tabs that were open before the extension was installed or reloaded.'));
    return;
  }
  list.replaceChildren(...sources.map((s) => sourceCard(s, activeKey)));
}

async function load() {
  const state = await chrome.runtime.sendMessage({ type: 'get-state' });
  const { enabled, fontSize, position } = state.settings;
  enabledInput.checked = enabled;
  status.textContent = enabled ? 'On: subtitles follow you across tabs' : 'Off';
  // Leave the slider alone while it is being dragged.
  if (document.activeElement !== fontSizeInput) {
    fontSizeInput.value = fontSize;
    showLook(fontSize, position);
  }
  for (const input of positionInputs) input.checked = input.value === position;
  showSources(state.sources, state.activeKey);
}

const currentPosition = () => positionInputs.find((input) => input.checked)?.value;

enabledInput.addEventListener('change', async () => {
  await chrome.storage.local.set({ enabled: enabledInput.checked });
  load();
});
fontSizeInput.addEventListener('input', () => {
  const fontSize = Number(fontSizeInput.value);
  showLook(fontSize, currentPosition());
  chrome.storage.local.set({ fontSize });
});
for (const input of positionInputs) {
  input.addEventListener('change', () => {
    showLook(Number(fontSizeInput.value), input.value);
    chrome.storage.local.set({ position: input.value });
  });
}

// Shows the shortcut the browser really assigned, which can differ from the suggested one or be missing.
async function showShortcut() {
  const commands = await chrome.commands.getAll();
  const keys = commands.find((command) => command.name === 'toggle-subtitles')?.shortcut;
  const target = document.getElementById('shortcut');
  if (!keys) {
    target.textContent = 'No keyboard shortcut set';
    return;
  }
  target.replaceChildren(...keys.split('+').map((key) => element('kbd', { textContent: key })), ' turns subtitles on or off');
}

document.getElementById('changeShortcut').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

showShortcut();
load();
setInterval(load, 1000);
