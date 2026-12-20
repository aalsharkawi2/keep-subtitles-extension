# Keep Subtitles

A browser extension that shows the subtitles of a video playing in one tab on whatever tab you are reading.
Plain JavaScript, Manifest V3, no dependencies and no build step.

## Install (Edge or Chrome)

1. Open `edge://extensions` or `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Reload any video tabs that were already open. After reloading the extension, do the same.

## Try it

```powershell
npm run demo
```

Open http://127.0.0.1:8123, press play, then switch to another tab.

## Use

- The video that started playing most recently is followed. The toolbar popup can pin a different one.
- The popup also chooses the subtitle language, text size and position.
- The **×** on the box hides it on all tabs. The round purple button in the corner of the page brings it back; it is there while a video is playing, and you can drag it anywhere.
- The box stays up through pauses of up to 1.5 seconds between lines.
- The video title scrolls along the bottom of the box.
- On YouTube the popup says whether the current captions can appear word by word.
- `Alt+S` turns the whole overlay on or off. The popup shows the assigned shortcut and links to the page for changing it.

## How it works

| File | Role |
| --- | --- |
| `src/content/video-watcher.js` | Runs in every frame and reads the current subtitle line of the main video |
| `src/content/youtube-hook.js` | YouTube only: keeps a copy of the caption file the player downloads |
| `src/content/videojs-hook.js` | Video.js players that draw their own captions: hands over the cue list |
| `src/content/subtitle-sniffer.js` | All other sites: passes on subtitle files the player downloads |
| `src/content/tiktok-hook.js` | TikTok only: reads the subtitle file belonging to the reel on screen |
| `src/background.js` | Picks the video to follow and forwards its line to the active tab |
| `src/content/overlay.js` | Draws the line on the active tab |
| `src/shared/` | Pure logic, covered by the unit tests |

## Limits

- Works with videos that use standard HTML text tracks (`<track>`, or players that add tracks to the video element).
- Works with Video.js players that keep captions to themselves, such as the preview videos on master.dev.
- YouTube: turn captions (CC) on. The language is the one chosen in YouTube's own settings. Auto-generated captions appear word by word, two lines at a time, as on YouTube. YouTube stops drawing captions in hidden tabs, so the extension reads the caption file the player downloads. This relies on YouTube internals and may break when YouTube changes.
- On other sites, the extension picks up the WebVTT or SRT file the player downloads. Turn captions on in the player, so that it downloads one. Files that time every word, such as VK Video's auto-generated captions, appear word by word.
- Players inside a shadow root (a walled-off part of the page), such as VK Video's, are found too.
- Not covered: subtitles burned into the picture, delivered inside the video stream or in other formats (such as TTML), or fetched by a background worker. Many paid streaming services fall in this group. Videos without subtitles need speech recognition, which is not built yet.
- The overlay cannot appear on browser pages (`edge://`, `chrome://`), extension stores, the built-in PDF viewer, or outside the browser.

## Troubleshooting

Download managers such as Internet Download Manager can intercept video and audio requests in the browser, which
leaves a player empty or stops it partway. If a video misbehaves, turn off the manager's browser integration and reload.

## Test

```powershell
npm test
```

```powershell
npm run test:e2e
```

YouTube withholds captions from automated browsers, so the end-to-end test uses a stand-in page for it. Check real YouTube by hand.

The end-to-end test starts a headless browser with a temporary profile. If Chrome is not installed, point it at Edge first:

```powershell
$env:CHROME_PATH = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
```

## Roadmap

1. **Existing subtitles** (this version).
2. More site readers (streaming players that draw their own captions).
3. **Generated subtitles** for videos without any. Options, from easiest:
   - The browser's Web Speech API, fed with tab audio (`chrome.tabCapture`). Support for audio-track input varies and some engines send audio to a server.
   - A Whisper model running locally in the extension (WebGPU/WASM). Private and still JavaScript only, but needs a model download and a reasonably fast machine.
   - The operating system's own live captions (Windows Live Captions) has no API an extension can read, so it cannot be wired into this overlay.

## License

[MIT](LICENSE)
