//! Global shortcuts via `global-hotkey`:
//! Ctrl+Alt+R = start/stop recording, Ctrl+Alt+M = add section marker.

use anyhow::{Context, Result};
use global_hotkey::hotkey::HotKey;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Serialize;
use std::str::FromStr;

pub const ACCEL_TOGGLE: &str = "Ctrl+Alt+R";
pub const ACCEL_MARKER: &str = "Ctrl+Alt+M";

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutDef {
    pub action: &'static str,
    pub accelerator: &'static str,
    pub label: &'static str,
}

pub fn shortcut_defs() -> Vec<ShortcutDef> {
    vec![
        ShortcutDef {
            action: "toggle-recording",
            accelerator: ACCEL_TOGGLE,
            label: "Start / stop recording",
        },
        ShortcutDef {
            action: "add-marker",
            accelerator: ACCEL_MARKER,
            label: "Add section marker while recording",
        },
    ]
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutRegistration {
    pub action: &'static str,
    pub accelerator: &'static str,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShortcutAction {
    ToggleRecording,
    AddMarker,
}

pub struct ShortcutManager {
    _manager: GlobalHotKeyManager,
    toggle_id: u32,
    marker_id: u32,
    pub registrations: Vec<ShortcutRegistration>,
}

impl ShortcutManager {
    pub fn new() -> Result<Self> {
        let manager = GlobalHotKeyManager::new().context("global hotkey manager unavailable")?;
        let toggle = HotKey::from_str(ACCEL_TOGGLE).context("invalid toggle shortcut")?;
        let marker = HotKey::from_str(ACCEL_MARKER).context("invalid marker shortcut")?;

        let toggle_result = manager.register(toggle);
        let marker_result = manager.register(marker);

        let registrations = vec![
            ShortcutRegistration {
                action: "toggle-recording",
                accelerator: ACCEL_TOGGLE,
                registered: toggle_result.is_ok(),
                error: toggle_result.err().map(|e| e.to_string()),
            },
            ShortcutRegistration {
                action: "add-marker",
                accelerator: ACCEL_MARKER,
                registered: marker_result.is_ok(),
                error: marker_result.err().map(|e| e.to_string()),
            },
        ];

        Ok(Self {
            _manager: manager,
            toggle_id: toggle.id(),
            marker_id: marker.id(),
            registrations,
        })
    }

    /// Drain pending hotkey events and return the pressed actions.
    pub fn poll(&self) -> Vec<ShortcutAction> {
        let mut actions = Vec::new();
        while let Ok(event) = GlobalHotKeyEvent::receiver().try_recv() {
            if event.state != HotKeyState::Pressed {
                continue;
            }
            if event.id == self.toggle_id {
                actions.push(ShortcutAction::ToggleRecording);
            } else if event.id == self.marker_id {
                actions.push(ShortcutAction::AddMarker);
            }
        }
        actions
    }
}
