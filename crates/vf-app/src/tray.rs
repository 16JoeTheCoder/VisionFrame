//! System tray icon and menu via `tray-icon`.

use anyhow::{Context, Result};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

pub const MENU_TOGGLE: &str = "vf.toggle-recording";
pub const MENU_MARKER: &str = "vf.add-marker";
pub const MENU_SHOW: &str = "vf.show-window";
pub const MENU_QUIT: &str = "vf.quit";

pub const TOGGLE_TEXT_IDLE: &str = "Start Recording  (Ctrl+Alt+R)";
pub const TOGGLE_TEXT_RECORDING: &str = "Stop Recording  (Ctrl+Alt+R)";
pub const MARKER_TEXT: &str = "Add Section Marker  (Ctrl+Alt+M)";
pub const SHOW_TEXT: &str = "Show VisionFrame";
pub const QUIT_TEXT: &str = "Quit";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayAction {
    ToggleRecording,
    AddMarker,
    ShowWindow,
    Quit,
}

pub struct AppTray {
    _tray: TrayIcon,
    _menu: Menu,
    toggle_item: MenuItem,
    marker_item: MenuItem,
}

/// Simple RGBA tray/app icon: dark rounded square with a red recording dot.
pub fn icon_rgba() -> Vec<u8> {
    let size = 32u32;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let i = ((y * size + x) * 4) as usize;
            let dx = x as f32 - 15.5;
            let dy = y as f32 - 15.5;
            let in_square = dx.abs() < 14.0 && dy.abs() < 14.0;
            let corner = dx.abs() > 10.0 && dy.abs() > 10.0 && (dx.abs() - 10.0).powi(2) + (dy.abs() - 10.0).powi(2) > 16.0;
            if in_square && !corner {
                rgba[i] = 22;
                rgba[i + 1] = 24;
                rgba[i + 2] = 30;
                rgba[i + 3] = 255;
            }
            let dist = (dx * dx + dy * dy).sqrt();
            if dist < 8.5 {
                rgba[i] = 244;
                rgba[i + 1] = 63;
                rgba[i + 2] = 63;
                rgba[i + 3] = 255;
            }
            if dist < 4.0 {
                rgba[i] = 255;
                rgba[i + 1] = 240;
                rgba[i + 2] = 240;
                rgba[i + 3] = 255;
            }
        }
    }
    rgba
}

pub fn frame_icon() -> Result<Icon> {
    Icon::from_rgba(icon_rgba(), 32, 32).map_err(|e| anyhow::anyhow!("icon error: {e}"))
}

impl AppTray {
    pub fn new() -> Result<Self> {
        let menu = Menu::new();
        let toggle_item = MenuItem::with_id(
            MENU_TOGGLE,
            TOGGLE_TEXT_IDLE,
            true,
            None::<tray_icon::menu::accelerator::Accelerator>,
        );
        let marker_item = MenuItem::with_id(
            MENU_MARKER,
            MARKER_TEXT,
            false,
            None::<tray_icon::menu::accelerator::Accelerator>,
        );
        let show_item = MenuItem::with_id(
            MENU_SHOW,
            SHOW_TEXT,
            true,
            None::<tray_icon::menu::accelerator::Accelerator>,
        );
        let quit_item = MenuItem::with_id(
            MENU_QUIT,
            QUIT_TEXT,
            true,
            None::<tray_icon::menu::accelerator::Accelerator>,
        );
        let separator = PredefinedMenuItem::separator();
        menu.append_items(&[
            &toggle_item,
            &marker_item,
            &separator,
            &show_item,
            &quit_item,
        ])
        .context("failed to build tray menu")?;

        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu.clone()))
            .with_tooltip("VisionFrame — Ctrl+Alt+R record · Ctrl+Alt+M section marker")
            .with_icon(frame_icon()?)
            .build()
            .context("failed to create tray icon")?;

        Ok(Self {
            _tray: tray,
            _menu: menu,
            toggle_item,
            marker_item,
        })
    }

    pub fn set_recording(&self, recording: bool) {
        self.toggle_item
            .set_text(if recording { TOGGLE_TEXT_RECORDING } else { TOGGLE_TEXT_IDLE });
        self.marker_item.set_enabled(recording);
    }
}

/// Drain pending tray menu events and map them to app actions.
pub fn poll_tray_events() -> Vec<TrayAction> {
    let mut actions = Vec::new();
    while let Ok(event) = MenuEvent::receiver().try_recv() {
        match event.id.0.as_str() {
            MENU_TOGGLE => actions.push(TrayAction::ToggleRecording),
            MENU_MARKER => actions.push(TrayAction::AddMarker),
            MENU_SHOW => actions.push(TrayAction::ShowWindow),
            MENU_QUIT => actions.push(TrayAction::Quit),
            _ => {}
        }
    }
    actions
}

pub fn tray_menu_labels() -> Vec<&'static str> {
    vec![
        TOGGLE_TEXT_IDLE,
        MARKER_TEXT,
        SHOW_TEXT,
        QUIT_TEXT,
    ]
}
