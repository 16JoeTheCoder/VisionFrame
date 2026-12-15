#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod shortcuts;
mod tray;
mod ui;

use anyhow::Result;

fn main() -> Result<()> {
    if std::env::args().any(|arg| arg == "--smoke-test") {
        let report = app::smoke_test_report()?;
        println!("{}", serde_json::to_string_pretty(&report)?);
        return Ok(());
    }

    let icon = egui_icon();
    let native_options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("VisionFrame")
            .with_inner_size([1040.0, 780.0])
            .with_min_inner_size([820.0, 600.0])
            .with_icon(icon),
        ..Default::default()
    };
    eframe::run_native(
        "VisionFrame",
        native_options,
        Box::new(|cc| Ok(Box::new(app::VisionFrameApp::new(cc)))),
    )
    .map_err(|err| anyhow::anyhow!("failed to start VisionFrame UI: {err}"))?;
    Ok(())
}

fn egui_icon() -> eframe::egui::IconData {
    eframe::egui::IconData {
        rgba: tray::icon_rgba(),
        width: 32,
        height: 32,
    }
}
