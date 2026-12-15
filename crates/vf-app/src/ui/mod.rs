//! egui UI: main control window + always-on-top "● REC" overlay viewport.

use crate::app::VisionFrameApp;
use eframe::egui;
use std::path::Path;
use std::time::Duration;
use vf_core::PresetId;

pub fn format_clock(ms: f64) -> String {
    let safe = ms.max(0.0);
    let total_seconds = (safe / 1000.0).floor() as u64;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    let tenths = ((safe % 1000.0) / 100.0).floor() as u64;
    if hours > 0 {
        format!("{hours:02}:{minutes:02}:{seconds:02}.{tenths}")
    } else {
        format!("{minutes:02}:{seconds:02}.{tenths}")
    }
}

fn open_folder_path(path: &Path) {
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let _ = path;
}

pub fn draw_recording_overlay(ctx: &egui::Context, app: &VisionFrameApp) {
    let Some(rec) = &app.recording else {
        return;
    };
    let elapsed = format_clock(rec.elapsed_ms());
    let frames = rec.frame_count();
    let sections = rec.markers.len();
    let flash = rec.flash_marker_label().map(|s| s.to_string());

    let builder = egui::ViewportBuilder::default()
        .with_title("VisionFrame REC")
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top()
        .with_taskbar(false)
        .with_mouse_passthrough(true)
        .with_inner_size([420.0, 46.0])
        .with_position([24.0, 24.0]);

    ctx.show_viewport_immediate(
        egui::ViewportId::from_hash_of("vf-rec-overlay"),
        builder,
        |ui, _class| {
            let frame = egui::Frame::new()
                .fill(egui::Color32::from_rgba_unmultiplied(12, 14, 18, 225))
                .corner_radius(10)
                .inner_margin(egui::Margin::same(8));
            egui::CentralPanel::default().frame(frame).show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.colored_label(egui::Color32::from_rgb(255, 70, 70), "● REC");
                    ui.strong(elapsed.clone());
                    ui.label(format!("|  {sections} sections  |  {frames} frames"));
                    if let Some(label) = &flash {
                        ui.colored_label(
                            egui::Color32::from_rgb(255, 200, 80),
                            format!("+ {label}"),
                        );
                    }
                });
            });
        },
    );
}

pub fn draw_main(ui: &mut egui::Ui, app: &mut VisionFrameApp) {
    let ctx = ui.ctx().clone();
    let mut toggle_clicked = false;
    let mut marker_clicked = false;
    let mut refresh_clicked = false;
    let mut save_clicked = false;
    let mut copy_text: Option<String> = None;
    let mut open_folder: Option<std::path::PathBuf> = None;

    egui::Panel::top("vf-header").show(ui, |ui| {
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            ui.heading("VisionFrame");
            ui.label(
                egui::RichText::new("pure-Rust capture → AI evidence")
                    .weak()
                    .size(12.0),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if app.recording.is_some() {
                    ui.colored_label(
                        egui::Color32::from_rgb(255, 70, 70),
                        format!("● REC {}", format_clock(app.recording.as_ref().unwrap().elapsed_ms())),
                    );
                } else if app.packing {
                    ui.spinner();
                    ui.label("Packing…");
                } else {
                    ui.label(egui::RichText::new("Idle").weak());
                }
            });
        });
        ui.add_space(4.0);
    });

    egui::CentralPanel::default().show(ui, |ui| {
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            // Capture source + output configuration.
            ui.group(|ui| {
                ui.strong("Capture & output");
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    ui.label("Source");
                    let current = app
                        .sources
                        .get(app.selected_source)
                        .map(|s| s.name.clone())
                        .unwrap_or_else(|| "none".into());
                    egui::ComboBox::from_id_salt("vf-source")
                        .selected_text(current)
                        .width(420.0)
                        .show_ui(ui, |ui| {
                            for (idx, source) in app.sources.iter().enumerate() {
                                let label = format!(
                                    "{} — {} ({}x{})",
                                    if source.kind == vf_capture::SourceKind::Screen { "Screen" } else { "Window" },
                                    source.name,
                                    source.width,
                                    source.height
                                );
                                ui.selectable_value(&mut app.selected_source, idx, label);
                            }
                        });
                    if ui.button("Refresh").clicked() {
                        refresh_clicked = true;
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("Output folder");
                    ui.add(egui::TextEdit::singleline(&mut app.settings.output_dir).desired_width(460.0));
                });
                ui.horizontal(|ui| {
                    ui.label("Preset");
                    egui::ComboBox::from_id_salt("vf-preset")
                        .selected_text(app.settings.preset.label())
                        .show_ui(ui, |ui| {
                            for preset in [PresetId::AiCritiquePack, PresetId::Mp4Clean, PresetId::KeyframesOnly] {
                                ui.selectable_value(&mut app.settings.preset, preset, preset.label());
                            }
                        });
                    ui.label("Target URL");
                    ui.add(egui::TextEdit::singleline(&mut app.target_url).desired_width(240.0).hint_text("https://example.com"));
                    ui.label("Viewport");
                    ui.add(egui::TextEdit::singleline(&mut app.viewport_tag).desired_width(130.0));
                });
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    ui.checkbox(&mut app.settings.ocr_enabled, "Lazy OCR (ocrs)");
                    ui.checkbox(&mut app.settings.ui_tree_enabled, "Accessibility UI tree");
                });
                ui.horizontal(|ui| {
                    ui.label("Keyframe mode");
                    egui::ComboBox::from_id_salt("vf-kmode")
                        .selected_text(match app.settings.keyframe_mode {
                            vf_core::KeyframeMode::Scene => "even spread (start → finish)",
                            vf_core::KeyframeMode::Fps => "even spread (fixed rate)",
                        })
                        .show_ui(ui, |ui| {
                            ui.selectable_value(&mut app.settings.keyframe_mode, vf_core::KeyframeMode::Scene, "even spread (start → finish)");
                            ui.selectable_value(&mut app.settings.keyframe_mode, vf_core::KeyframeMode::Fps, "even spread (fixed rate)");
                        });
                    ui.label("Max keyframes");
                    ui.add(egui::Slider::new(&mut app.settings.max_keyframes, 3..=60));
                    ui.label("Samples/s");
                    ui.add(egui::Slider::new(&mut app.settings.fixed_fps, 1..=10));
                });
                ui.horizontal(|ui| {
                    ui.label("Contact sheet columns");
                    ui.add(egui::Slider::new(&mut app.settings.contact_sheet_columns, 1..=8));
                    ui.label("Dedup threshold");
                    ui.add(egui::Slider::new(&mut app.settings.dedup_threshold, 0.90..=0.999));
                    ui.label("WebP quality");
                    ui.add(egui::Slider::new(&mut app.settings.webp_quality, 30.0..=100.0));
                });
                ui.label(
                    egui::RichText::new(
                        "Keyframes and contact sheet are evenly spread from start to finish. Scrolled sessions are stitched with overlaps removed and sliced into non-overlapping tiles covering the whole page once.",
                    )
                    .weak()
                    .size(11.0),
                );
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    if ui.button("Save settings").clicked() {
                        save_clicked = true;
                    }
                    ui.label(format!(
                        "Env: {} / {} · server port {}",
                        app.env.platform, app.env.session_type, app.settings.server_port
                    ));
                });
            });

            ui.add_space(8.0);

            // Recording controls.
            ui.group(|ui| {
                ui.strong("Recording");
                ui.add_space(4.0);
                let is_recording = app.recording.is_some();
                ui.horizontal(|ui| {
                    if is_recording {
                        if ui
                            .add(
                                egui::Button::new(
                                    egui::RichText::new("■ Stop Recording (Ctrl+Alt+R)").strong(),
                                )
                                .fill(egui::Color32::from_rgb(140, 32, 32)),
                            )
                            .clicked()
                        {
                            toggle_clicked = true;
                        }
                        if ui.button("＋ Add Section Marker (Ctrl+Alt+M)").clicked() {
                            marker_clicked = true;
                        }
                    } else {
                        if ui
                            .add_enabled(
                                !app.packing,
                                egui::Button::new(
                                    egui::RichText::new("● Start Recording (Ctrl+Alt+R)").strong(),
                                )
                                .fill(egui::Color32::from_rgb(140, 32, 32)),
                            )
                            .clicked()
                        {
                            toggle_clicked = true;
                        }
                        if ui.add_enabled(false, egui::Button::new("＋ Add Section Marker (Ctrl+Alt+M)")).clicked() {
                            marker_clicked = true;
                        }
                    }
                });
                if let Some(rec) = &app.recording {
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        ui.colored_label(egui::Color32::from_rgb(255, 70, 70), "● REC overlay visible on screen");
                        ui.label(format!(
                            "· {} · {} · {:.0} samples/s (every {}ms) · {} frames captured · {} sections",
                            format_clock(rec.elapsed_ms()),
                            rec.source.name,
                            rec.samples_per_second,
                            rec.interval_ms,
                            rec.frame_count(),
                            rec.markers.len()
                        ));
                    });
                    if !rec.markers.is_empty() {
                        ui.label("Sections marked during this recording:");
                        for marker in &rec.markers {
                            ui.label(format!(
                                "  · {} at {:.2}s",
                                marker.label,
                                marker.timestamp_ms / 1000.0
                            ));
                        }
                    }
                } else {
                    ui.label(
                        egui::RichText::new(
                            "The on-screen REC badge appears while recording. Ctrl+Alt+R starts/stops; Ctrl+Alt+M drops a section marker at the current moment.",
                        )
                        .weak()
                        .size(11.0),
                    );
                }
            });

            ui.add_space(8.0);

            // Shortcuts + tray status.
            ui.group(|ui| {
                ui.strong("Shortcuts & tray");
                for reg in &app.shortcut_registrations {
                    let label = crate::shortcuts::shortcut_defs()
                        .iter()
                        .find(|d| d.action == reg.action)
                        .map(|d| format!("{} — {}", d.accelerator, d.label))
                        .unwrap_or_else(|| reg.accelerator.to_string());
                    if reg.registered {
                        ui.label(format!("✓ {label}"));
                    } else {
                        ui.colored_label(
                            egui::Color32::from_rgb(255, 190, 90),
                            format!(
                                "⚠ {label} (unavailable: {})",
                                reg.error.clone().unwrap_or_else(|| "registration failed".into())
                            ),
                        );
                    }
                }
                ui.label(format!(
                    "System tray: {}",
                    if app.tray.is_some() { "active" } else { "unavailable (menu-driven fallback)" }
                ));
            });

            if !app.status.is_empty() {
                ui.add_space(6.0);
                ui.label(&app.status);
            }
            if let Some(err) = &app.last_error {
                ui.colored_label(egui::Color32::from_rgb(255, 100, 100), format!("Error: {err}"));
            }
            for warning in &app.last_warnings {
                ui.colored_label(egui::Color32::from_rgb(255, 190, 90), format!("Note: {warning}"));
            }

            ui.add_space(8.0);

            // Latest pack / loopback server.
            ui.group(|ui| {
                ui.strong("Latest pack & localhost API / MCP");
                if let Some(outcome) = &app.last_outcome {
                    ui.label(format!("Folder: {}", outcome.folder.display()));
                    ui.label(format!("Manifest: {}", outcome.manifest_path.display()));
                    ui.label(format!(
                        "{} keyframes · {} bursts · {} OCR frames · {} UI tree nodes",
                        outcome.keyframes,
                        outcome.bursts,
                        outcome.ocr_frames,
                        outcome.ui_tree_nodes
                    ));
                    if outcome.scroll_detected {
                        ui.label(format!(
                            "Scroll capture: stitched {}px, removed {}px of overlap, non-overlapping tiles cover the full page",
                            outcome.stitched_height_px, outcome.overlap_px
                        ));
                    }
                    if let Some(base) = &outcome.base_url {
                        ui.horizontal(|ui| {
                            ui.label(format!("HTTP: {base}"));
                            if ui.button("Copy").clicked() {
                                copy_text = Some(base.clone());
                            }
                        });
                        ui.label(format!("MCP: {}/mcp", base));
                    }
                    if let Some(mcp) = &outcome.mcp_url {
                        if ui.button("Copy MCP URL").clicked() {
                            copy_text = Some(mcp.clone());
                        }
                    }
                    if ui.button("Open pack folder").clicked() {
                        open_folder = Some(outcome.folder.clone());
                    }
                } else {
                    ui.label(
                        egui::RichText::new(
                            "No pack yet. Record a session, add markers along the way, stop, and the pack + localhost server start automatically.",
                        )
                        .weak(),
                    );
                }
            });
            ui.add_space(12.0);
        });
    });

    if refresh_clicked {
        app.refresh_sources();
        app.status = format!("Found {} capture sources", app.sources.len());
    }
    if save_clicked {
        app.persist_settings();
        app.status = "Settings saved".into();
    }
    if toggle_clicked {
        app.toggle_recording(&ctx);
    }
    if marker_clicked {
        app.add_marker();
    }
    if let Some(text) = copy_text {
        ctx.copy_text(text);
        app.status = "Copied to clipboard".into();
    }
    if let Some(folder) = open_folder {
        open_folder_path(&folder);
    }
    let _ = Duration::from_millis(0);
}
