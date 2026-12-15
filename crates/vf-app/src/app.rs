use crate::shortcuts::{
    shortcut_defs, ShortcutAction, ShortcutManager, ShortcutRegistration,
};
use crate::tray::{self, AppTray, TrayAction};
use anyhow::{anyhow, Context, Result};
use eframe::egui;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use vf_capture::{CaptureEnvironment, SourceInfo, SourceKind};
use vf_core::{
    format_local_timestamp, human_title_for_target, slugify_target, AppSettings, Frame, KeyframeMode,
    PresetId,
};
use vf_extract::{capture_ui_tree_or_fallback, extract_ocr, platform_source};
use vf_media::{select_even_spread, MarkerInput, PackOptions};
use vf_server::ServerHandle;

#[derive(Clone)]
pub struct RecordedFrame {
    pub timestamp_ms: f64,
    pub frame: Frame,
}

pub struct RecordingSession {
    pub stop: Arc<AtomicBool>,
    pub frames: Arc<Mutex<Vec<RecordedFrame>>>,
    pub started: Instant,
    pub source: SourceInfo,
    pub interval_ms: u64,
    pub worker: Option<std::thread::JoinHandle<()>>,
    pub markers: Vec<MarkerInput>,
    pub section_counter: u32,
    pub samples_per_second: f64,
}

impl RecordingSession {
    pub fn elapsed_ms(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0
    }

    pub fn frame_count(&self) -> usize {
        self.frames.lock().map(|f| f.len()).unwrap_or(0)
    }

    pub fn flash_marker_label(&self) -> Option<&str> {
        let last = self.markers.last()?;
        if self.elapsed_ms() - last.timestamp_ms <= 1800.0 {
            Some(last.label.as_str())
        } else {
            None
        }
    }
}

pub struct PackOutcome {
    pub folder: PathBuf,
    pub manifest_path: PathBuf,
    pub base_url: Option<String>,
    pub mcp_url: Option<String>,
    pub server: Option<ServerHandle>,
    pub keyframes: usize,
    pub bursts: usize,
    pub scroll_detected: bool,
    pub overlap_px: u32,
    pub stitched_height_px: u32,
    pub ocr_frames: usize,
    pub ui_tree_nodes: usize,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

pub struct VisionFrameApp {
    pub settings: AppSettings,
    pub env: CaptureEnvironment,
    pub sources: Vec<SourceInfo>,
    pub selected_source: usize,
    pub target_url: String,
    pub viewport_tag: String,
    pub recording: Option<RecordingSession>,
    pub packing: bool,
    pub status: String,
    pub last_error: Option<String>,
    pub last_warnings: Vec<String>,
    pub last_outcome: Option<PackOutcome>,
    outcome_rx: mpsc::Receiver<PackOutcome>,
    outcome_tx: mpsc::Sender<PackOutcome>,
    pub shortcuts: Option<ShortcutManager>,
    pub shortcut_registrations: Vec<ShortcutRegistration>,
    pub tray: Option<AppTray>,
    pub server_note: String,
}

fn fallback_source() -> SourceInfo {
    SourceInfo {
        id: "synthetic".into(),
        name: "Synthetic test display (xcap unavailable)".into(),
        kind: SourceKind::Screen,
        display_id: "0".into(),
        width: 1280,
        height: 720,
        x: 0,
        y: 0,
        primary: true,
    }
}

fn refresh_sources() -> Vec<SourceInfo> {
    let mut all = vf_capture::list_monitors().unwrap_or_default();
    if let Ok(windows) = vf_capture::list_windows() {
        all.extend(windows);
    }
    if all.is_empty() {
        all.push(fallback_source());
    }
    all
}

impl VisionFrameApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        let settings = vf_core::load_settings().unwrap_or_default();
        let env = vf_capture::environment();
        let sources = refresh_sources();
        let (outcome_tx, outcome_rx) = mpsc::channel();
        let mut shortcut_registrations = Vec::new();
        let shortcuts = match ShortcutManager::new() {
            Ok(manager) => {
                shortcut_registrations = manager.registrations.clone();
                Some(manager)
            }
            Err(err) => {
                eprintln!("[vf-app] global shortcuts unavailable: {err:#}");
                for def in shortcut_defs() {
                    shortcut_registrations.push(ShortcutRegistration {
                        action: def.action,
                        accelerator: def.accelerator,
                        registered: false,
                        error: Some(format!("{err:#}")),
                    });
                }
                None
            }
        };
        let tray = match AppTray::new() {
            Ok(tray) => Some(tray),
            Err(err) => {
                eprintln!("[vf-app] tray unavailable: {err:#}");
                None
            }
        };
        let server_note = String::new();
        Self {
            settings,
            env,
            sources,
            selected_source: 0,
            target_url: String::new(),
            viewport_tag: "Desktop 1440p".into(),
            recording: None,
            packing: false,
            status: "Ready — press Ctrl+Alt+R or click Start Recording".into(),
            last_error: None,
            last_warnings: Vec::new(),
            last_outcome: None,
            outcome_rx,
            outcome_tx,
            shortcuts,
            shortcut_registrations,
            tray,
            server_note,
        }
    }

    pub fn current_source(&self) -> SourceInfo {
        self.sources
            .get(self.selected_source)
            .cloned()
            .unwrap_or_else(fallback_source)
    }

    pub fn persist_settings(&mut self) {
        if let Err(err) = vf_core::save_settings(&self.settings) {
            self.last_warnings.push(format!("settings not saved: {err}"));
        }
    }

    pub fn refresh_sources(&mut self) {
        let current_id = self.current_source().id;
        self.sources = refresh_sources();
        self.selected_source = self
            .sources
            .iter()
            .position(|s| s.id == current_id)
            .unwrap_or(0);
    }

    pub fn toggle_recording(&mut self, ctx: &egui::Context) {
        if self.recording.is_some() {
            self.stop_recording(ctx);
        } else {
            self.start_recording(ctx);
        }
    }

    pub fn start_recording(&mut self, ctx: &egui::Context) {
        if self.recording.is_some() || self.packing {
            return;
        }
        let source = self.current_source();
        let samples_per_second = self.settings.fixed_fps.clamp(1, 10) as f64;
        let interval_ms = (1000.0 / samples_per_second).round().max(50.0) as u64;
        let stop = Arc::new(AtomicBool::new(false));
        let frames: Arc<Mutex<Vec<RecordedFrame>>> = Arc::new(Mutex::new(Vec::new()));
        let thread_frames = frames.clone();
        let thread_stop = stop.clone();
        let thread_source = source.clone();
        let started = Instant::now();
        let worker = std::thread::Builder::new()
            .name("vf-capture-loop".into())
            .spawn(move || {
                let mut index = 0u32;
                while !thread_stop.load(Ordering::Relaxed) {
                    let tick = Instant::now();
                    let timestamp_ms = started.elapsed().as_secs_f64() * 1000.0;
                    let frame = if thread_source.id == "synthetic" {
                        vf_capture::synthetic_frame(1280, 720, index / 2)
                    } else {
                        match std::panic::catch_unwind(|| vf_capture::capture_source(&thread_source)) {
                            Ok(Ok(frame)) => frame,
                            Ok(Err(err)) => {
                                eprintln!("[vf-app] capture failed: {err:#}");
                                vf_capture::synthetic_frame(1280, 720, index / 2)
                            }
                            Err(_) => {
                                eprintln!("[vf-app] capture panicked; using synthetic frame");
                                vf_capture::synthetic_frame(1280, 720, index / 2)
                            }
                        }
                    };
                    if let Ok(mut guard) = thread_frames.lock() {
                        guard.push(RecordedFrame {
                            timestamp_ms,
                            frame,
                        });
                    }
                    index += 1;
                    let mut remaining = Duration::from_millis(interval_ms).saturating_sub(tick.elapsed());
                    while remaining > Duration::ZERO && !thread_stop.load(Ordering::Relaxed) {
                        let step = remaining.min(Duration::from_millis(40));
                        std::thread::sleep(step);
                        remaining = remaining.saturating_sub(step);
                    }
                }
            })
            .ok();
        self.recording = Some(RecordingSession {
            stop,
            frames,
            started,
            source: source.clone(),
            interval_ms,
            worker,
            markers: Vec::new(),
            section_counter: 0,
            samples_per_second,
        });
        self.status = format!(
            "Recording {} at {:.0} samples/s — Ctrl+Alt+M adds a section marker",
            source.name, samples_per_second
        );
        self.last_error = None;
        if let Some(tray) = &self.tray {
            tray.set_recording(true);
        }
        self.persist_settings();
        ctx.request_repaint();
    }

    pub fn add_marker(&mut self) {
        let Some(rec) = self.recording.as_mut() else {
            self.status = "Start recording before adding a marker".into();
            return;
        };
        rec.section_counter += 1;
        let timestamp_ms = rec.elapsed_ms();
        let label = format!("Section {}", rec.section_counter);
        rec.markers.push(MarkerInput {
            timestamp_ms,
            label: label.clone(),
        });
        self.status = format!("Added {label} at {:.1}s", timestamp_ms / 1000.0);
    }

    pub fn stop_recording(&mut self, ctx: &egui::Context) {
        let Some(mut rec) = self.recording.take() else {
            return;
        };
        rec.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = rec.worker.take() {
            let _ = worker.join();
        }
        let frames = rec.frames.lock().map(|mut f| std::mem::take(&mut *f)).unwrap_or_default();
        if let Some(tray) = &self.tray {
            tray.set_recording(false);
        }
        if frames.is_empty() {
            self.last_error = Some("Recording produced no frames".into());
            self.status = "Recording stopped with no frames".into();
            return;
        }
        let duration_ms = rec.elapsed_ms();
        self.packing = true;
        self.status = format!("Packing {} frames…", frames.len());
        let settings = self.settings.clone();
        let target_url = self.target_url.clone();
        let viewport_tag = self.viewport_tag.clone();
        let markers = rec.markers.clone();
        let fps = rec.samples_per_second;
        let tx = self.outcome_tx.clone();
        let ctx_clone = ctx.clone();
        std::thread::Builder::new()
            .name("vf-pack-worker".into())
            .spawn(move || {
                let outcome = run_pack_job(
                    settings,
                    frames,
                    markers,
                    duration_ms,
                    fps,
                    target_url,
                    viewport_tag,
                );
                let _ = tx.send(outcome);
                ctx_clone.request_repaint();
            })
            .ok();
    }

    fn handle_outcome(&mut self, outcome: PackOutcome) {
        self.packing = false;
        if let Some(err) = &outcome.error {
            self.last_error = Some(err.clone());
            self.status = format!("Pack failed: {err}");
            return;
        }
        // Keep the loopback server alive for the most recent pack.
        let _server_alive = outcome.server.is_some();
        self.server_note = outcome.base_url.clone().unwrap_or_default();
        self.last_warnings = outcome.warnings.clone();
        self.status = format!(
            "Pack ready: {} keyframes, {} bursts{}",
            outcome.keyframes,
            outcome.bursts,
            if outcome.scroll_detected {
                format!(", scroll stitched ({}px overlap removed)", outcome.overlap_px)
            } else {
                String::new()
            }
        );
        self.last_error = None;
        self.last_outcome = Some(outcome);
    }

    fn apply_shortcut(&mut self, action: ShortcutAction, ctx: &egui::Context) {
        match action {
            ShortcutAction::ToggleRecording => self.toggle_recording(ctx),
            ShortcutAction::AddMarker => self.add_marker(),
        }
    }

    fn apply_tray_action(&mut self, action: TrayAction, ctx: &egui::Context) {
        match action {
            TrayAction::ToggleRecording => self.toggle_recording(ctx),
            TrayAction::AddMarker => self.add_marker(),
            TrayAction::ShowWindow => {
                ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
            }
            TrayAction::Quit => {
                if self.recording.is_some() {
                    self.stop_recording(ctx);
                }
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            }
        }
    }
}

impl Drop for VisionFrameApp {
    fn drop(&mut self) {
        if let Some(rec) = &self.recording {
            rec.stop.store(true, Ordering::Relaxed);
            if let Some(worker) = &rec.worker {
                // Best-effort: signal stop; worker exits within 40ms.
                let _ = worker;
            }
        }
    }
}

fn run_pack_job(
    settings: AppSettings,
    recorded: Vec<RecordedFrame>,
    markers: Vec<MarkerInput>,
    duration_ms: f64,
    fps: f64,
    target_url: String,
    viewport_tag: String,
) -> PackOutcome {
    let mut warnings = Vec::new();
    let folder_name = format!(
        "capture-{}-{}",
        format_local_timestamp(chrono::Local::now()),
        slugify_target(if target_url.is_empty() { None } else { Some(&target_url) })
    );
    let out_dir = PathBuf::from(&settings.output_dir).join(&folder_name);
    let timestamps: Vec<f64> = recorded.iter().map(|f| f.timestamp_ms).collect();
    let frames: Vec<Frame> = recorded.into_iter().map(|f| f.frame).collect();

    let ocr_block = if settings.ocr_enabled {
        let spread = select_even_spread(frames.len(), 5);
        let named: Vec<(String, Frame)> = spread
            .iter()
            .filter_map(|i| frames.get(*i).map(|f| (format!("frame-{i:03}.png"), f.clone())))
            .collect();
        match extract_ocr(&named) {
            Ok(block) => Some(block),
            Err(err) => {
                warnings.push(format!("OCR skipped: {err:#}"));
                None
            }
        }
    } else {
        None
    };
    let ui_tree_block = if settings.ui_tree_enabled {
        let tree = capture_ui_tree_or_fallback();
        if tree.node_count == 0 {
            warnings.push(format!("UI tree unavailable ({})", tree.window));
        }
        Some(tree)
    } else {
        None
    };

    let opts = PackOptions {
        out_dir: out_dir.clone(),
        preset: settings.preset,
        fps,
        duration_ms,
        timestamps_ms: timestamps,
        dedup_threshold: settings.dedup_threshold as f64,
        scene_sensitivity: settings.scene_sensitivity,
        keyframe_mode: settings.keyframe_mode,
        fixed_fps: settings.fixed_fps,
        max_keyframes: settings.max_keyframes.max(3) as usize,
        burst_fps: settings.burst_fps.max(1),
        webp_quality: settings.webp_quality.round().clamp(1.0, 100.0) as u8,
        contact_sheet_columns: settings.contact_sheet_columns.max(1),
        contact_sheet_thumb_width: 480,
        save_keyframes: true,
        keyframe_jpeg: false,
        target_url: target_url.clone(),
        viewport_tag: viewport_tag.clone(),
        session_id: None,
        port: settings.server_port,
        markers,
        ocr: ocr_block,
        ui_tree: ui_tree_block,
    };

    match vf_media::pack_frames(&frames, &opts) {
        Ok(result) => {
            let pack_dir = PathBuf::from(&result.folder);
            let server = match vf_server::spawn_server(pack_dir.clone(), settings.server_port) {
                Ok(handle) => Some(handle),
                Err(err) => {
                    warnings.push(format!(
                        "port {} unavailable ({err:#}); using an ephemeral port",
                        settings.server_port
                    ));
                    vf_server::spawn_server(pack_dir.clone(), 0).ok()
                }
            };
            let base_url = server.as_ref().map(|s| s.base_url.clone());
            let mcp_url = server.as_ref().map(|s| s.mcp_url());
            let scroll = result.manifest.scroll.as_ref();
            PackOutcome {
                folder: pack_dir,
                manifest_path: PathBuf::from(&result.manifest_path),
                base_url,
                mcp_url,
                server,
                keyframes: result.manifest.metrics.keyframe_count,
                bursts: result.manifest.bursts.len(),
                scroll_detected: scroll.map(|s| s.detected).unwrap_or(false),
                overlap_px: scroll.map(|s| s.overlap_px).unwrap_or(0),
                stitched_height_px: scroll.map(|s| s.stitched_height_px).unwrap_or(0),
                ocr_frames: result.manifest.ocr.as_ref().map(|o| o.frames.len()).unwrap_or(0),
                ui_tree_nodes: result.manifest.ui_tree.as_ref().map(|t| t.node_count).unwrap_or(0),
                warnings,
                error: None,
            }
        }
        Err(err) => PackOutcome {
            folder: out_dir,
            manifest_path: PathBuf::new(),
            base_url: None,
            mcp_url: None,
            server: None,
            keyframes: 0,
            bursts: 0,
            scroll_detected: false,
            overlap_px: 0,
            stitched_height_px: 0,
            ocr_frames: 0,
            ui_tree_nodes: 0,
            warnings,
            error: Some(format!("{err:#}")),
        },
    }
}

impl eframe::App for VisionFrameApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        let tray_actions = tray::poll_tray_events();
        for action in tray_actions {
            self.apply_tray_action(action, &ctx);
        }
        let shortcut_actions = self
            .shortcuts
            .as_ref()
            .map(|sc| sc.poll())
            .unwrap_or_default();
        for action in shortcut_actions {
            self.apply_shortcut(action, &ctx);
        }
        while let Ok(outcome) = self.outcome_rx.try_recv() {
            self.handle_outcome(outcome);
        }
        if self.recording.is_some() || self.packing {
            ctx.request_repaint_after(Duration::from_millis(100));
        }
        crate::ui::draw_main(ui, self);
        if self.recording.is_some() {
            crate::ui::draw_recording_overlay(&ctx, self);
        }
    }
}

/// Headless initialization used by `vf-app --smoke-test` (no window, tray or hotkey hooks).
pub fn smoke_test_report() -> Result<Value> {
    let settings = vf_core::load_settings().unwrap_or_default();
    std::fs::create_dir_all(&settings.output_dir)
        .with_context(|| format!("cannot create output dir {}", settings.output_dir))?;
    let env = vf_capture::environment();
    let sources = refresh_sources();
    let defs = shortcut_defs();
    let tray_labels = tray::tray_menu_labels();
    let models_dir = vf_extract::models_dir();
    let server_bind_ok = std::net::TcpListener::bind(("127.0.0.1", 0)).is_ok();
    if !server_bind_ok {
        return Err(anyhow!("failed to bind loopback socket"));
    }
    Ok(json!({
        "status": "ok",
        "app": "VisionFrame",
        "version": env!("CARGO_PKG_VERSION"),
        "headless": true,
        "platform": env.platform,
        "sessionType": env.session_type,
        "isWayland": env.is_wayland,
        "settings": {
            "outputDir": settings.output_dir,
            "preset": settings.preset.as_str(),
            "keyframeMode": settings.keyframe_mode,
            "maxKeyframes": settings.max_keyframes,
            "ocrEnabled": settings.ocr_enabled,
            "uiTreeEnabled": settings.ui_tree_enabled,
            "serverPort": settings.server_port,
            "restoreTokenPresent": settings.restore_token.is_some(),
        },
        "sources": sources.iter().map(|s| json!({"id": s.id, "name": s.name, "kind": s.kind, "width": s.width, "height": s.height})).collect::<Vec<_>>(),
        "shortcuts": defs,
        "trayMenu": tray_labels,
        "extraction": {
            "ocr": "ocrs + rten (lazy models)",
            "modelsDir": models_dir.to_string_lossy(),
            "modelsDownloaded": vf_extract::models_downloaded(),
            "uiTreeSource": platform_source(),
        },
        "recordingPlan": {
            "keyframes": "evenly spread start-to-finish",
            "scroll": "stitch overlaps + non-overlapping tiles",
            "overlay": true,
            "startStopShortcut": crate::shortcuts::ACCEL_TOGGLE,
            "markerShortcut": crate::shortcuts::ACCEL_MARKER,
        },
        "titleHint": human_title_for_target(None),
        "presets": [PresetId::AiCritiquePack.as_str(), PresetId::Mp4Clean.as_str(), PresetId::KeyframesOnly.as_str()],
        "keyframeModes": [KeyframeMode::Scene, KeyframeMode::Fps],
    }))
}
