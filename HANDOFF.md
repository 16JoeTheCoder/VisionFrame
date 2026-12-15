# VisionFrame Pure-Rust Handoff

**Crates:** `vf-core` (contracts) | `vf-capture` (xcap; Wayland ashpd restore_token in settings.json) | `vf-media` (even keyframes, scroll stitch/tiles, WebP bursts, sheet, pack) | `vf-extract` (lazy ocrs/rten models in data_local/visionframe/models; Windows UIA / Linux AT-SPI) | `vf-server` (axum, rmcp) | `vf-cli` | `vf-app` (app/tray/shortcuts/ui).

**vf-cli:**
- `smoke-capture --frames N --out DIR [--interval-ms MS]`
- `smoke-pack [--frames N] [--out DIR] [--preset ai-critique-pack|mp4-clean|keyframes-only] [--scroll]`
- `smoke-api [--out DIR] [--skip-ocr]`
- `pack --input DIR --out DIR [--preset P] [--fps F] [--target-url U] [--viewport V] [--marker "Label@ms"]... [--ocr] [--ui-tree] [--max-keyframes N] [--port P]`
- `serve --dir DIR [--port P]`

**vf-app:** `--smoke-test` (headless, exit 0). Shortcuts: `Ctrl+Alt+R` start/stop, `Ctrl+Alt+M` section marker. Tray: Start/Stop, Marker, Show, Quit. Overlay: REC + timer/sections/frames. Packs in `<outputDir>/capture-<timestamp>-<slug>/`: manifest, keyframes (even start-to-finish / scroll tiles), contact-sheet.png, bursts/*.webp, scroll/*.png, ocr.json, ui-tree.json, prompt.md/json.

**HTTP (127.0.0.1:port):** GET `/health`, `/api/manifest`, `/api/frames`, `/api/frames/{name}`, `/api/frame-base64/{name}`, `/api/ocr`, `/api/ui-tree`, `/api/scroll`, `/api/prompt/{json|markdown}`; POST `/mcp`.
**MCP:** get_manifest, list_frames, get_frame, get_contact_sheet, get_ocr_text, get_ui_tree, get_scroll, get_prompt.

**Gates:** `cargo check -p vf-core`; `cargo run -p vf-cli -- smoke-capture --frames 3`; `cargo run -p vf-cli -- smoke-pack --frames 4 --out target/smoke-pack`; `cargo run -p vf-cli -- smoke-api`; `cargo run -p vf-app -- --smoke-test`.

**Release:** tag `v*` / dispatch `.github/workflows/release.yml`. `ubuntu-22.04` -> appimagetool AppImage + tar.gz; `windows-latest` with `RUSTFLAGS="-C target-feature=+crt-static"` -> standalone exe zip. `dist-workspace.toml` pins cargo-dist 0.34.0.
