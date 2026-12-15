//! Cross-platform capture with `xcap` plus Wayland XDG Desktop Portal restore-token handling.

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use vf_core::Frame;

pub mod wayland;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CaptureEnvironment {
    pub platform: String,
    pub is_wayland: bool,
    pub session_type: String,
}

pub fn environment() -> CaptureEnvironment {
    let platform = std::env::consts::OS.to_string();
    let xdg = std::env::var("XDG_SESSION_TYPE").ok().unwrap_or_default().to_lowercase();
    let wayland_display = std::env::var("WAYLAND_DISPLAY").ok().filter(|v| !v.is_empty());
    let is_wayland = cfg!(target_os = "linux") && (xdg == "wayland" || (xdg.is_empty() && wayland_display.is_some()));
    let session_type = if cfg!(target_os = "windows") {
        "windows".to_string()
    } else if is_wayland {
        "wayland".to_string()
    } else if !xdg.is_empty() {
        xdg
    } else {
        platform.clone()
    };
    CaptureEnvironment {
        platform,
        is_wayland,
        session_type,
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Screen,
    Window,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: String,
    pub name: String,
    pub kind: SourceKind,
    pub display_id: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub primary: bool,
}

pub fn list_monitors() -> Result<Vec<SourceInfo>> {
    let monitors = xcap::Monitor::all().context("xcap failed to enumerate monitors")?;
    let mut out = Vec::new();
    for monitor in monitors {
        let id = monitor.id().unwrap_or(0);
        let name = monitor
            .friendly_name()
            .or_else(|_| monitor.name())
            .unwrap_or_else(|_| format!("Monitor {id}"));
        out.push(SourceInfo {
            id: format!("monitor:{id}"),
            name,
            kind: SourceKind::Screen,
            display_id: id.to_string(),
            width: monitor.width().unwrap_or(0),
            height: monitor.height().unwrap_or(0),
            x: monitor.x().unwrap_or(0),
            y: monitor.y().unwrap_or(0),
            primary: monitor.is_primary().unwrap_or(false),
        });
    }
    Ok(out)
}

pub fn list_windows() -> Result<Vec<SourceInfo>> {
    let windows = xcap::Window::all().context("xcap failed to enumerate windows")?;
    let mut out = Vec::new();
    for window in windows {
        let width = window.width().unwrap_or(0);
        let height = window.height().unwrap_or(0);
        if width == 0 || height == 0 || window.is_minimized().unwrap_or(false) {
            continue;
        }
        let id = window.id().unwrap_or(0);
        let app = window.app_name().unwrap_or_default();
        let title = window.title().unwrap_or_default();
        let name = match (app.trim().is_empty(), title.trim().is_empty()) {
            (false, false) => format!("{app} — {title}"),
            (false, true) => app,
            (true, false) => title,
            (true, true) => format!("Window {id}"),
        };
        out.push(SourceInfo {
            id: format!("window:{id}"),
            name,
            kind: SourceKind::Window,
            display_id: id.to_string(),
            width,
            height,
            x: window.x().unwrap_or(0),
            y: window.y().unwrap_or(0),
            primary: window.is_focused().unwrap_or(false),
        });
    }
    Ok(out)
}

/// Enumerate screens (monitors) first, then windows.
pub fn list_sources() -> Result<Vec<SourceInfo>> {
    let mut sources = list_monitors().unwrap_or_default();
    if let Ok(windows) = list_windows() {
        sources.extend(windows);
    }
    if sources.is_empty() {
        return Err(anyhow!("no capture sources available (xcap returned no monitors or windows)"));
    }
    Ok(sources)
}

fn monitor_to_frame(monitor: xcap::Monitor) -> Result<Frame> {
    let image = monitor.capture_image().context("xcap monitor capture failed")?;
    let (width, height) = (image.width(), image.height());
    Ok(Frame {
        width,
        height,
        rgba: image.into_raw(),
    })
}

fn window_to_frame(window: xcap::Window) -> Result<Frame> {
    let image = window.capture_image().context("xcap window capture failed")?;
    let (width, height) = (image.width(), image.height());
    Ok(Frame {
        width,
        height,
        rgba: image.into_raw(),
    })
}

pub fn capture_monitor(id: Option<&str>) -> Result<Frame> {
    let monitors = xcap::Monitor::all().context("xcap failed to enumerate monitors")?;
    if monitors.is_empty() {
        return Err(anyhow!("no monitors found"));
    }
    let chosen = match id {
        Some(want) => monitors
            .into_iter()
            .find(|m| format!("monitor:{}", m.id().unwrap_or(0)) == want)
            .ok_or_else(|| anyhow!("monitor {want} not found"))?,
        None => {
            let fallback = monitors
                .iter()
                .position(|m| m.is_primary().unwrap_or(false))
                .unwrap_or(0);
            monitors.into_iter().nth(fallback).unwrap()
        }
    };
    monitor_to_frame(chosen)
}

pub fn capture_window(id: &str) -> Result<Frame> {
    let windows = xcap::Window::all().context("xcap failed to enumerate windows")?;
    let chosen = windows
        .into_iter()
        .find(|w| format!("window:{}", w.id().unwrap_or(0)) == id)
        .ok_or_else(|| anyhow!("window {id} not found"))?;
    window_to_frame(chosen)
}

pub fn capture_source(source: &SourceInfo) -> Result<Frame> {
    match source.kind {
        SourceKind::Screen => capture_monitor(Some(&source.id)),
        SourceKind::Window => capture_window(&source.id),
    }
}

/// Capture the primary monitor, falling back to the first monitor.
pub fn capture_primary() -> Result<(String, Frame)> {
    let monitors = xcap::Monitor::all().context("xcap failed to enumerate monitors")?;
    if monitors.is_empty() {
        return Err(anyhow!("no monitors found"));
    }
    let idx = monitors
        .iter()
        .position(|m| m.is_primary().unwrap_or(false))
        .unwrap_or(0);
    let monitor = monitors.into_iter().nth(idx).unwrap();
    let name = monitor
        .friendly_name()
        .or_else(|_| monitor.name())
        .unwrap_or_else(|_| "monitor".into());
    Ok((name, monitor_to_frame(monitor)?))
}

/// Deterministic synthetic frame used when no desktop session exists (CI / smoke gates).
pub fn synthetic_frame(width: u32, height: u32, index: u32) -> Frame {
    let width = width.max(64);
    let height = height.max(64);
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    let phase = (index as u32).wrapping_mul(23);
    for y in 0..height {
        for x in 0..width {
            let i = ((y * width + x) * 4) as usize;
            let band = ((x + phase * 3) / 48) % 8;
            let r = ((x * 255 / width) as u8).wrapping_add(phase as u8);
            let g = ((y * 255 / height) as u8).wrapping_add((band * 17) as u8);
            let b = ((x + y + phase * 5) % 256) as u8;
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = 255;
        }
    }
    // Moving white marker block so successive frames visibly differ.
    let bx = (phase * 7) % width.saturating_sub(120).max(1);
    let by = (height / 3).min(height.saturating_sub(80));
    for y in by..(by + 72).min(height) {
        for x in bx..(bx + 112).min(width) {
            let i = ((y * width + x) * 4) as usize;
            rgba[i] = 245;
            rgba[i + 1] = 248;
            rgba[i + 2] = 252;
            rgba[i + 3] = 255;
        }
    }
    Frame {
        width,
        height,
        rgba,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedFrameInfo {
    pub index: u32,
    pub file: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub timestamp_ms: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureReport {
    pub out_dir: String,
    pub source_id: String,
    pub source_name: String,
    pub synthetic_fallback: bool,
    pub fallback_reason: Option<String>,
    pub frames: Vec<CapturedFrameInfo>,
}

pub fn save_frame_png(frame: &Frame, path: &Path) -> Result<u64> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let image = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
        .ok_or_else(|| anyhow!("frame buffer size mismatch"))?;
    image.save(path).with_context(|| format!("failed to save {}", path.display()))?;
    Ok(std::fs::metadata(path).map(|m| m.len()).unwrap_or(0))
}

/// Capture `frames` frames into `out_dir` as PNGs (falls back to synthetic frames if xcap fails).
pub fn smoke_capture(frames: u32, out_dir: &Path, interval_ms: u64) -> Result<CaptureReport> {
    std::fs::create_dir_all(out_dir)?;
    let env = environment();
    if env.is_wayland {
        if let Err(err) = wayland::ensure_restore_token() {
            eprintln!("[vf-capture] Wayland portal restore_token unavailable: {err:#}");
        }
    }

    let frames = frames.max(1);
    let mut selected: Option<SourceInfo> = None;
    let mut fallback_reason: Option<String> = None;
    match list_monitors() {
        Ok(monitors) => {
            selected = monitors
                .iter()
                .find(|m| m.primary)
                .or_else(|| monitors.first())
                .cloned();
            if selected.is_none() {
                fallback_reason = Some("xcap returned no monitors".into());
            }
        }
        Err(err) => fallback_reason = Some(format!("{err:#}")),
    }

    let mut report = CaptureReport {
        out_dir: out_dir.display().to_string(),
        source_id: "synthetic".into(),
        source_name: "Synthetic fallback".into(),
        synthetic_fallback: false,
        fallback_reason: None,
        frames: Vec::new(),
    };
    if let Some(source) = &selected {
        report.source_id = source.id.clone();
        report.source_name = source.name.clone();
    }

    let start = Instant::now();
    let mut synthetic = selected.is_none();
    for index in 0..frames {
        let frame = if !synthetic {
            let source = selected.clone().unwrap();
            let attempt = std::panic::catch_unwind(|| capture_source(&source));
            match attempt {
                Ok(Ok(frame)) => frame,
                Ok(Err(err)) => {
                    fallback_reason = Some(format!("{err:#}"));
                    synthetic = true;
                    synthetic_frame(1280, 720, index)
                }
                Err(_) => {
                    fallback_reason = Some("xcap panicked during capture".into());
                    synthetic = true;
                    synthetic_frame(1280, 720, index)
                }
            }
        } else {
            if index > 0 && interval_ms > 0 {
                std::thread::sleep(Duration::from_millis(interval_ms));
            }
            synthetic_frame(1280, 720, index)
        };
        let file = format!("frame-{index:03}.png");
        let bytes = save_frame_png(&frame, &out_dir.join(&file))?;
        report.frames.push(CapturedFrameInfo {
            index,
            file,
            width: frame.width,
            height: frame.height,
            bytes,
            timestamp_ms: start.elapsed().as_secs_f64() * 1000.0,
        });
        if !synthetic && index + 1 < frames && interval_ms > 0 {
            std::thread::sleep(Duration::from_millis(interval_ms));
        }
    }
    report.synthetic_fallback = synthetic;
    report.fallback_reason = fallback_reason;
    let lines = serde_json::to_string_pretty(&report)?;
    std::fs::write(out_dir.join("capture.json"), lines)?;
    Ok(report)
}

pub fn default_capture_dir() -> PathBuf {
    vf_core::default_output_dir().join("captures")
}
