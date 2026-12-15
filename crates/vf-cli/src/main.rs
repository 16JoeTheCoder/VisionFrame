use anyhow::{anyhow, Context, Result};
use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use vf_core::{Frame, KeyframeMode, PresetId};
use vf_media::{MarkerInput, PackOptions};

#[derive(Parser, Debug)]
#[command(name = "vf-cli", version, about = "VisionFrame pure-Rust capture → AI evidence CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Capture N frames from the primary monitor (synthetic fallback when headless).
    SmokeCapture {
        #[arg(long, default_value_t = 3)]
        frames: u32,
        #[arg(long, default_value = "target/smoke-capture")]
        out: PathBuf,
        #[arg(long, default_value_t = 120)]
        interval_ms: u64,
    },
    /// Build a visual pack (keyframes, animated WebP burst, contact sheet, manifest).
    SmokePack {
        #[arg(long, default_value_t = 4)]
        frames: u32,
        #[arg(long, default_value = "target/smoke-pack")]
        out: PathBuf,
        #[arg(long, default_value = "ai-critique-pack")]
        preset: String,
        /// Generate a synthetic scrolling page and verify scroll stitching + non-overlapping tiles.
        #[arg(long, default_value_t = false)]
        scroll: bool,
    },
    /// End-to-end gate: lazy OCR + UI tree + pack + localhost HTTP + MCP tool calls.
    SmokeApi {
        #[arg(long, default_value = "target/smoke-api-pack")]
        out: PathBuf,
        /// Disable OCR in the smoke run (still exercises HTTP + MCP with UI tree).
        #[arg(long, default_value_t = false)]
        skip_ocr: bool,
    },
    /// Pack PNG frames from a directory (e.g. target/smoke-capture) into an AI evidence pack.
    Pack {
        #[arg(long)]
        input: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value = "ai-critique-pack")]
        preset: String,
        #[arg(long, default_value_t = 4.0)]
        fps: f64,
        #[arg(long, default_value = "")]
        target_url: String,
        #[arg(long, default_value = "")]
        viewport: String,
        /// Flag markers as "label@timestampMs" (repeatable).
        #[arg(long = "marker")]
        markers: Vec<String>,
        #[arg(long, default_value_t = false)]
        ocr: bool,
        #[arg(long, default_value_t = false)]
        ui_tree: bool,
        #[arg(long, default_value_t = 7317)]
        port: u16,
        #[arg(long, default_value_t = 24)]
        max_keyframes: u32,
    },
    /// Serve an existing pack over localhost HTTP + MCP.
    Serve {
        #[arg(long)]
        dir: PathBuf,
        #[arg(long, default_value_t = 7317)]
        port: u16,
    },
    /// List monitors and windows available through xcap.
    Sources,
}

fn frame_from_file(path: &Path) -> Result<Frame> {
    let img = image::open(path)
        .with_context(|| format!("failed to open {}", path.display()))?
        .to_rgba8();
    let (width, height) = img.dimensions();
    Ok(Frame {
        width,
        height,
        rgba: img.into_raw(),
    })
}

fn load_frames_from_dir(dir: &Path) -> Result<(Vec<Frame>, Vec<f64>)> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .with_context(|| format!("failed to read {}", dir.display()))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            matches!(
                p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
                Some("png" | "jpg" | "jpeg" | "webp")
            )
        })
        .collect();
    files.sort();
    if files.is_empty() {
        return Err(anyhow!("no PNG/JPEG/WebP frames found in {}", dir.display()));
    }
    let mut frames = Vec::new();
    let mut timestamps = Vec::new();
    let capture_meta = std::fs::read_to_string(dir.join("capture.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let recorded = capture_meta
        .as_ref()
        .and_then(|v| v.get("frames"))
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();
    for (idx, file) in files.iter().enumerate() {
        frames.push(frame_from_file(file)?);
        let ts = recorded
            .get(idx)
            .and_then(|f| f.get("timestampMs"))
            .and_then(|t| t.as_f64())
            .unwrap_or(idx as f64 * 250.0);
        timestamps.push(ts);
    }
    Ok((frames, timestamps))
}

// Minimal 5x7 bitmap font for smoke OCR rendering.
fn glyph(c: char) -> Option<[&'static str; 7]> {
    Some(match c {
        'V' => ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
        'I' => ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
        'S' => ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
        'O' => ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
        'N' => ["10001", "11001", "10101", "10101", "10011", "10001", "10001"],
        'F' => ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
        'R' => ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
        'A' => ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
        'M' => ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
        'E' => ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
        'C' => ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
        'T' => ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
        '2' => ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
        '0' => ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
        '6' => ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
        ' ' => ["00000"; 7],
        _ => return None,
    })
}

fn render_text_frame(width: u32, height: u32, lines: &[&str]) -> Frame {
    let mut rgba = vec![255u8; (width * height * 4) as usize];
    let scale = 4u32;
    let line_gap = 18u32;
    let glyph_h = 7 * scale;
    let total_h = lines.len() as u32 * glyph_h + (lines.len().saturating_sub(1) as u32) * line_gap;
    let mut y0 = (height.saturating_sub(total_h)) / 2;
    for line in lines {
        let char_w = 6 * scale;
        let total_w = line.chars().count() as u32 * char_w;
        let mut x0 = (width.saturating_sub(total_w)) / 2;
        for ch in line.chars() {
            if let Some(rows) = glyph(ch.to_ascii_uppercase()) {
                for (ry, row) in rows.iter().enumerate() {
                    for (cx, bit) in row.chars().enumerate() {
                        if bit == '1' {
                            for sy in 0..scale {
                                for sx in 0..scale {
                                    let x = x0 + cx as u32 * scale + sx;
                                    let y = y0 + ry as u32 * scale + sy;
                                    if x < width && y < height {
                                        let i = ((y * width + x) * 4) as usize;
                                        rgba[i] = 10;
                                        rgba[i + 1] = 10;
                                        rgba[i + 2] = 12;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            x0 += char_w;
        }
        y0 += glyph_h + line_gap;
    }
    Frame {
        width,
        height,
        rgba,
    }
}

/// Deterministic tall "web page" used to verify scroll detection, overlap removal and tiling.
fn synthetic_scroll_page(width: u32, height: u32) -> Frame {
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    for y in 0..height {
        let band = y / 150;
        let band_tint = ((band * 37) % 180) as u8;
        for x in 0..width {
            let i = ((y * width + x) * 4) as usize;
            let mut r = 242u8.saturating_sub(band_tint / 3);
            let mut g = 244u8.saturating_sub((band_tint / 4) % 48);
            let mut b = 248u8;
            // Distinct header bar per band
            if y % 150 < 26 && x > 24 && x < width - 24 {
                r = 30 + ((band * 23) % 120) as u8;
                g = 48 + ((band * 41) % 100) as u8;
                b = 90 + ((band * 17) % 90) as u8;
            }
            // Text-like rows of varying length inside each band
            let in_body = y % 150 >= 44 && y % 150 < 140 && (y % 150) % 14 < 5;
            if in_body && x > 40 && x < width - 40 {
                let row_in_band = ((y % 150) - 44) / 14;
                let len = 240 + ((row_in_band * 97 + band * 53) % 520);
                if x < 40 + len {
                    r = 48;
                    g = 52;
                    b = 60;
                }
            }
            // Colored block on the right side of each band
            let block_y = band * 150 + 52;
            if y >= block_y && y < block_y + 78 && x > width - 260 && x < width - 50 {
                r = (50 + band * 29) as u8;
                g = (120 + band * 13) as u8;
                b = (200 - band * 11) as u8;
            }
            // Vertical stripe markers for unambiguous matching
            if y % 150 >= 26 && y % 150 < 44 && x > 24 + (band % 5) * 40 && x < 30 + (band % 5) * 40 {
                r = 220;
                g = 40;
                b = 40;
            }
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = 255;
        }
    }
    Frame {
        width,
        height,
        rgba,
    }
}

fn synthetic_scroll_frames(viewport_w: u32, viewport_h: u32, page_h: u32) -> Vec<Frame> {
    let page = synthetic_scroll_page(viewport_w, page_h);
    let max_off = page_h.saturating_sub(viewport_h);
    let mut offsets = vec![0u32];
    let steps = 6u32;
    for i in 1..=steps {
        offsets.push((max_off as f64 * i as f64 / steps as f64).round() as u32);
    }
    offsets.dedup();
    offsets
        .into_iter()
        .map(|off| vf_media::crop_rows(&page, off, off + viewport_h))
        .collect()
}

fn http_get(url: &str) -> Result<(u16, String)> {
    let mut resp = ureq::get(url).call().map_err(|e| anyhow!("GET {url} failed: {e}"))?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_to_string()?;
    Ok((status, body))
}

fn http_get_bytes(url: &str) -> Result<(u16, Vec<u8>)> {
    let mut resp = ureq::get(url).call().map_err(|e| anyhow!("GET {url} failed: {e}"))?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_to_vec()?;
    Ok((status, body))
}

fn mcp_post(url: &str, payload: &Value) -> Result<Value> {
    let body = serde_json::to_string(payload)?;
    let mut resp = ureq::post(url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2025-03-26")
        .send(body)
        .map_err(|e| anyhow!("POST {url} failed: {e}"))?;
    let text = resp.body_mut().read_to_string()?;
    serde_json::from_str(&text).with_context(|| format!("MCP response was not JSON: {text}"))
}

fn run_smoke_api(out: &Path, skip_ocr: bool) -> Result<Value> {
    std::fs::create_dir_all(out)?;
    let frame_a = render_text_frame(800, 200, &["VISIONFRAME OCR TEST"]);
    let frame_b = render_text_frame(800, 200, &["VISIONFRAME 2026"]);
    let mut ocr_status = if skip_ocr { "skipped".to_string() } else { "pending".to_string() };
    let ocr_block = if skip_ocr {
        None
    } else {
        match vf_extract::extract_ocr(&[("keyframe-000.png".to_string(), frame_a.clone())]) {
            Ok(block) => {
                let text = block.frames.first().map(|f| f.text.clone()).unwrap_or_default();
                ocr_status = if text.trim().is_empty() {
                    "ran-no-text".to_string()
                } else {
                    format!("ran: {}", text.trim().replace('\n', " | "))
                };
                Some(block)
            }
            Err(err) => {
                ocr_status = format!("unavailable: {err:#}");
                None
            }
        }
    };

    let ui_tree_block = {
        let tree = vf_extract::capture_ui_tree_or_fallback();
        if tree.node_count == 0 {
            eprintln!("[smoke-api] UI tree unavailable, storing fallback block: {}", tree.window);
        }
        tree
    };

    let opts = PackOptions {
        out_dir: out.to_path_buf(),
        preset: PresetId::AiCritiquePack,
        fps: 2.0,
        duration_ms: 1000.0,
        timestamps_ms: vec![0.0, 500.0],
        dedup_threshold: 0.999,
        scene_sensitivity: 0.02,
        keyframe_mode: KeyframeMode::Scene,
        max_keyframes: 2,
        contact_sheet_columns: 2,
        contact_sheet_thumb_width: 400,
        webp_quality: 80,
        burst_fps: 2,
        target_url: "https://example.com/visionframe-smoke".into(),
        viewport_tag: "Desktop 1440p".into(),
        ocr: ocr_block,
        ui_tree: Some(ui_tree_block),
        ..PackOptions::default()
    };
    let result = vf_media::pack_frames(&[frame_a, frame_b], &opts)?;
    let pack_dir = PathBuf::from(&result.folder);

    let mut server = vf_server::spawn_server(pack_dir, 0)?;
    let base = server.base_url.clone();
    let mcp = server.mcp_url();

    let (health_status, health_body) = http_get(&format!("{base}/health"))?;
    let (manifest_status, manifest_body) = http_get(&format!("{base}/api/manifest"))?;
    let manifest_json: Value = serde_json::from_str(&manifest_body)?;
    let (frames_status, frames_body) = http_get(&format!("{base}/api/frames"))?;
    let frames_json: Value = serde_json::from_str(&frames_body)?;
    let (ocr_status_code, _) = http_get(&format!("{base}/api/ocr"))?;
    let (tree_status_code, _) = http_get(&format!("{base}/api/ui-tree"))?;
    let (prompt_status, prompt_body) = http_get(&format!("{base}/api/prompt/markdown"))?;

    // Fetch the first keyframe (wildcard path includes subfolder).
    let first_key = manifest_json["files"]["keyframes"][0]
        .as_str()
        .unwrap_or("keyframes/keyframe-000.png")
        .replace('\\', "/");
    let (img_status, img_bytes) = http_get_bytes(&format!("{base}/api/frames/{first_key}"))?;
    let png_ok = img_bytes.starts_with(&[0x89, b'P', b'N', b'G']);

    let init = mcp_post(
        &mcp,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "vf-smoke", "version": env!("CARGO_PKG_VERSION")}
            }
        }),
    )?;
    let tools = mcp_post(
        &mcp,
        &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}),
    )?;
    let tool_count = tools["result"]["tools"].as_array().map(|a| a.len()).unwrap_or(0);
    let call_ocr = mcp_post(
        &mcp,
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "get_ocr_text", "arguments": {}}
        }),
    )?;
    let call_manifest = mcp_post(
        &mcp,
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "get_manifest", "arguments": {}}
        }),
    )?;

    server.shutdown();

    let report = json!({
        "packDir": result.folder,
        "server": {"baseUrl": base, "mcpUrl": mcp, "localhostOnly": true},
        "http": {
            "healthStatus": health_status,
            "health": serde_json::from_str::<Value>(&health_body).ok(),
            "manifestStatus": manifest_status,
            "schemaVersion": manifest_json["schemaVersion"],
            "framesStatus": frames_status,
            "frameCount": frames_json["files"].as_array().map(|a| a.len()).unwrap_or(0),
            "firstFrame": first_key,
            "imageStatus": img_status,
            "imagePngMagic": png_ok,
            "ocrStatus": ocr_status_code,
            "uiTreeStatus": tree_status_code,
            "promptStatus": prompt_status,
            "promptBytes": prompt_body.len(),
        },
        "ocr": ocr_status,
        "uiTree": result.manifest.ui_tree.as_ref().map(|t| json!({
            "source": t.source,
            "window": t.window,
            "nodeCount": t.node_count,
        })),
        "mcp": {
            "initializeOk": init["result"].is_object(),
            "toolCount": tool_count,
            "toolsCallOcrHasResult": call_ocr["result"].is_object(),
            "toolsCallManifestHasResult": call_manifest["result"].is_object(),
        },
        "manifest": {
            "sessionId": result.manifest.session_id,
            "files": result.manifest.files,
            "bursts": result.manifest.bursts,
            "api": result.manifest.api,
            "mcp": result.manifest.mcp,
        }
    });
    std::fs::write(out.join("smoke-api.json"), serde_json::to_string_pretty(&report)?)?;
    Ok(report)
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Commands::SmokeCapture {
            frames,
            out,
            interval_ms,
        } => {
            let report = vf_capture::smoke_capture(frames, &out, interval_ms)?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            if report.synthetic_fallback {
                eprintln!(
                    "note: captured synthetic frames ({})",
                    report.fallback_reason.unwrap_or_else(|| "no display".into())
                );
            }
            Ok(())
        }
        Commands::SmokePack {
            frames,
            out,
            preset,
            scroll,
        } => {
            let frames = frames.max(1);
            let (source_frames, max_keys): (Vec<Frame>, usize) = if scroll {
                (synthetic_scroll_frames(960, 540, 1400), frames.max(2) as usize)
            } else {
                (
                    (0..frames)
                        .map(|i| vf_capture::synthetic_frame(1280, 720, i))
                        .collect(),
                    frames as usize,
                )
            };
            let frame_count = source_frames.len();
            let preset = PresetId::from_str_loose(&preset)
                .with_context(|| format!("unknown preset '{preset}'"))?;
            let opts = PackOptions {
                out_dir: out.clone(),
                preset,
                fps: 4.0,
                duration_ms: (frame_count.saturating_sub(1)) as f64 * 250.0,
                timestamps_ms: (0..frame_count).map(|i| i as f64 * 250.0).collect(),
                dedup_threshold: 0.995,
                scene_sensitivity: 0.03,
                max_keyframes: max_keys,
                contact_sheet_columns: if scroll { 3 } else { frames.min(2).max(1) },
                contact_sheet_thumb_width: 480,
                webp_quality: 80,
                burst_fps: 8,
                ..PackOptions::default()
            };
            let result = vf_media::pack_frames(&source_frames, &opts)?;
            let summary = json!({
                "folder": result.folder,
                "manifestPath": result.manifest_path,
                "contactSheet": result.contact_sheet,
                "keyframes": result.keyframes,
                "bursts": result.bursts,
                "promptMarkdown": result.prompt_markdown,
                "promptJson": result.prompt_json,
                "metrics": result.manifest.metrics,
                "scroll": result.manifest.scroll,
                "schemaVersion": result.manifest.schema_version,
                "app": result.manifest.app,
                "preset": result.manifest.preset,
            });
            println!("{}", serde_json::to_string_pretty(&summary)?);
            Ok(())
        }
        Commands::SmokeApi { out, skip_ocr } => {
            let report = run_smoke_api(&out, skip_ocr)?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            Ok(())
        }
        Commands::Pack {
            input,
            out,
            preset,
            fps,
            target_url,
            viewport,
            markers,
            ocr,
            ui_tree,
            port,
            max_keyframes,
        } => {
            let (frames, mut timestamps) = load_frames_from_dir(&input)?;
            // Frames captured live may span several seconds; preserve order and timestamps.
            if timestamps.len() != frames.len() {
                timestamps = (0..frames.len()).map(|i| i as f64 * 1000.0 / fps.max(1.0)).collect();
            }
            let preset = PresetId::from_str_loose(&preset)
                .with_context(|| format!("unknown preset '{preset}'"))?;
            let mut parsed_markers = Vec::new();
            for raw in &markers {
                let (label, ts) = raw.rsplit_once('@').unwrap_or((raw.as_str(), "0"));
                parsed_markers.push(MarkerInput {
                    timestamp_ms: ts.trim().parse::<f64>().unwrap_or(0.0),
                    label: label.trim().to_string(),
                });
            }
            let ocr_block = if ocr {
                // OCR only evenly spread frames (start to finish) to keep extraction cheap.
                let spread = vf_media::select_even_spread(frames.len(), 6);
                let spread = if spread.is_empty() { vec![0] } else { spread };
                let key_names: Vec<(String, Frame)> = spread
                    .iter()
                    .filter_map(|i| frames.get(*i).map(|f| (format!("frame-{i:03}.png"), f.clone())))
                    .collect();
                Some(vf_extract::extract_ocr(&key_names).context("OCR extraction failed")?)
            } else {
                None
            };
            let ui_tree_block = if ui_tree {
                Some(vf_extract::capture_ui_tree_or_fallback())
            } else {
                None
            };
            let duration_ms = timestamps.last().copied().unwrap_or(0.0);
            let opts = PackOptions {
                out_dir: out.clone(),
                preset,
                fps,
                duration_ms,
                timestamps_ms: timestamps,
                target_url,
                viewport_tag: viewport,
                markers: parsed_markers,
                ocr: ocr_block,
                ui_tree: ui_tree_block,
                port,
                contact_sheet_columns: 3,
                contact_sheet_thumb_width: 480,
                max_keyframes: max_keyframes.max(3) as usize,
                webp_quality: 80,
                burst_fps: 8,
                ..PackOptions::default()
            };
            let result = vf_media::pack_frames(&frames, &opts)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "folder": result.folder,
                    "manifestPath": result.manifest_path,
                    "keyframes": result.keyframes,
                    "bursts": result.bursts,
                    "contactSheet": result.contact_sheet,
                    "metrics": result.manifest.metrics,
                    "ocr": result.manifest.ocr.as_ref().map(|o| o.frames.len()),
                    "uiTreeNodes": result.manifest.ui_tree.as_ref().map(|t| t.node_count),
                }))?
            );
            Ok(())
        }
        Commands::Serve { dir, port } => vf_server::serve(dir, port).await,
        Commands::Sources => {
            let sources = vf_capture::list_sources()?;
            println!("{}", serde_json::to_string_pretty(&sources)?);
            Ok(())
        }
    }
}
