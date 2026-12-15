# VisionFrame

VisionFrame is a studio-grade desktop screen recorder for Windows (x64) and Linux (x64, Wayland/PipeWire + X11), built for one job: **make it so AI can see**.

Record a UI flow, press **Flag Moment** on the exact animation glitch, stop, and VisionFrame packages a compressed MP4 plus the evidence a multimodal coding agent needs to review the motion:

- `recording.mp4` — 720p H.264, faststart, AAC
- `keyframes/` — smart scene-change frames (or fixed-fps frames), with an automatic fallback so the pack is never empty
- `markers/` — 5-frame micro-bursts extracted around every flag
- `contact_sheet.jpg` — a timestamped 3-column grid, so an AI can scan the whole flow in one image call
- `manifest.json` — a stable machine-readable contract of the session, files, flags, and compression metrics

Press **Copy AI Prompt** and paste a self-contained brief into OpenCode, Claude, or any agent with filesystem access. The prompt points to the exact folder, asks the model to inspect the contact sheet first, dive into flagged bursts, cross-reference the repo's CSS/JS animation code, and return prioritized fixes with file/line targets.

## Stack

- Electron 45 + electron-vite 6 + React 19 + TypeScript (strict)
- Tailwind CSS + lucide-react
- FFmpeg and FFprobe via `ffmpeg-static` / `ffprobe-static`, spawned through Node `child_process.spawn`
- `electron-builder` + `electron-updater` + `electron-log`
- Atomic JSON settings in Electron's `userData` folder

## Requirements

- Node.js 22.12+ (Node 24 recommended)
- Windows 10/11 x64 or a Linux x64 desktop
- Linux Wayland requires `xdg-desktop-portal` and PipeWire
- Microphone permission is only requested when **Mic** is enabled

## Local development

```bash
npm install
npm run verify:ffmpeg   # real synthetic WebM -> full AI Critique Pack proof
npm run dev
```

`npm run verify:ffmpeg` generates a real 4-second 1280×720 WebM using the bundled libvpx build, runs the actual conversion pipeline with a flag at `2000ms`, and asserts the MP4, keyframes, marker burst, contact sheet, manifest schema, and raw-WebM cleanup.

Useful checks:

```bash
npm run typecheck
npm run build
npx electron-builder --dir
npm run verify:ffmpeg
```

## Recording on Wayland

VisionFrame avoids the classic double-dialog bug:

- It never calls `desktopCapturer.getSources()` to populate an in-app thumbnail grid on Wayland. Thumbnail pickers are a Windows/X11 feature.
- On Wayland, starting a recording opens the desktop portal once. Electron's display-media handler uses the system picker where available and otherwise selects the portal-backed PipeWire source.
- `win.setPosition()` and other unsupported global-position tricks are never used.
- Global shortcuts are best-effort. Wayland compositors may refuse them; the system tray always offers **Flag Animation Moment**, **Pause / Resume**, **Stop & Convert**, and **Show VisionFrame** while recording.

X11 and Windows get the full visual source grid with thumbnails. Windows additionally supports system-audio loopback; on Linux the capture is video-only unless the microphone is enabled.

## The three presets

| Preset | Output |
| --- | --- |
| **AI Critique Pack** (default) | Timestamped folder with compressed MP4, keyframes, marker bursts, contact sheet, and manifest |
| **MP4 Clean** | One high-clarity H.264 MP4 directly in the output folder |
| **Keyframes Only** | Evidence pack without the full MP4 |

The default output folder is `~/Videos/VisionFrame`. Change it from the folder pill in the top bar or in **Settings**.

Raw WebM is written to disk in 1-second chunks (`.tmp_<session>.recording.webm`) so long captures never accumulate in RAM. It is deleted only after every FFmpeg pass succeeds. Disable **Auto-delete raw WebM** to keep a `raw.webm` backup inside the clip folder.

## Suggested AI review loop

1. Record the interaction with **AI Critique Pack** selected.
2. Press **Flag Moment** (`Ctrl/Cmd + Shift + M` or the tray) whenever something feels off. Add a short label if useful.
3. Stop. Wait for the conversion card to finish.
4. Click **Copy AI Prompt** on the clip, then paste it into OpenCode/Claude with the target repository open.
5. The agent reads `contact_sheet.jpg` first, then the flagged bursts in `markers/`, then the MP4 for timing.

## Packaging and releases

`electron-builder.yml` publishes to `16JoeTheCoder/VisionFrame`:

- Windows: NSIS installer (`oneClick: false`, directory selectable) + portable `.exe`
- Linux: AppImage + `.deb` (`category: Video`)
- `ffmpeg-static` and `ffprobe-static` are explicitly unpacked from `app.asar`; the main process rewrites `app.asar` → `app.asar.unpacked`, verifies existence, and fixes executable permissions on Linux.

### Ship a release

```bash
npm version patch
git push origin main --follow-tags
```

Or explicitly:

```bash
git tag v0.1.0
git push origin v0.1.0
```

The **Release** workflow first creates the GitHub Release once on Ubuntu (`gh release view || gh release create`), then parallel Windows and Ubuntu jobs run `npm ci`, typecheck, build, and `electron-builder --publish always` with `GITHUB_TOKEN`. This prevents the two OS jobs from racing to create the same release.

To re-run a release from the Actions UI, dispatch **Release** and enter a tag such as `v0.1.0`; it must match `package.json`.

### Updates

- 5 seconds after launch and on **Check for Updates**
- Windows NSIS and Linux AppImage: `electron-updater` downloads with progress, then **Restart & Install**
- Windows portable and Linux `.deb`: VisionFrame checks the latest GitHub release and opens the release page
- Updates are never installed or promoted while recording or converting; the newest state is released as soon as the studio is idle
- Linux `.deb` can be upgraded by installing the newer package from the GitHub release

## Project layout

```text
src/
  shared/       Frozen IPC contract, manifest/settings schemas, presets, AI prompt builder
  main/         Electron lifecycle, tray, shortcuts, capture, converter, settings, diagnostics, updater
  preload/      Strict contextBridge API
  renderer/     React studio UI, recorder hook, clip inspector, doctor/settings
scripts/        Real FFmpeg verification pipeline
resources/      App + tray icon
```

## Security notes

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`
- Clip media is served through a custom `visionframe-media://` protocol. The handler resolves real paths and rejects anything outside the configured output folder.
- External links are restricted to `http(s)` and opened in the OS browser.
- The renderer never receives Node filesystem access.

## License

MIT
