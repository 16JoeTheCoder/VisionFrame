use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use thiserror::Error;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PresetId {
    AiCritiquePack,
    Mp4Clean,
    KeyframesOnly,
}

impl Default for PresetId {
    fn default() -> Self {
        Self::AiCritiquePack
    }
}

impl PresetId {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::AiCritiquePack => "ai-critique-pack",
            Self::Mp4Clean => "mp4-clean",
            Self::KeyframesOnly => "keyframes-only",
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            Self::AiCritiquePack => "AI Critique Pack",
            Self::Mp4Clean => "MP4 Clean",
            Self::KeyframesOnly => "Keyframes Only",
        }
    }
    pub fn from_str_loose(value: &str) -> Option<Self> {
        match value {
            "ai-critique-pack" => Some(Self::AiCritiquePack),
            "mp4-clean" => Some(Self::Mp4Clean),
            "keyframes-only" => Some(Self::KeyframesOnly),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum KeyframeMode {
    #[default]
    Scene,
    Fps,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum CaptureResolution {
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "1080p")]
    P1080,
    #[default]
    Native,
}

/// Settings file kept at `<config_dir>/visionframe/settings.json`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub output_dir: String,
    pub preset: PresetId,
    pub scene_sensitivity: f32,
    pub keyframe_mode: KeyframeMode,
    pub fixed_fps: u32,
    pub max_keyframes: u32,
    pub auto_delete_raw: bool,
    pub minimize_on_record: bool,
    pub capture_fps: u32,
    pub capture_resolution: CaptureResolution,
    pub mic_enabled: bool,
    pub system_audio: bool,
    /// XDG Desktop Portal ScreenCast restore token (persisted on Linux Wayland).
    #[serde(rename = "restore_token", skip_serializing_if = "Option::is_none")]
    pub restore_token: Option<String>,
    pub ocr_enabled: bool,
    pub ui_tree_enabled: bool,
    pub server_port: u16,
    pub dedup_threshold: f32,
    pub burst_fps: u32,
    pub contact_sheet_columns: u32,
    pub webp_quality: f32,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            output_dir: default_output_dir().to_string_lossy().to_string(),
            preset: PresetId::AiCritiquePack,
            scene_sensitivity: 0.08,
            keyframe_mode: KeyframeMode::Scene,
            fixed_fps: 2,
            max_keyframes: 24,
            auto_delete_raw: false,
            minimize_on_record: false,
            capture_fps: 60,
            capture_resolution: CaptureResolution::Native,
            mic_enabled: false,
            system_audio: false,
            restore_token: None,
            ocr_enabled: true,
            ui_tree_enabled: true,
            server_port: 7317,
            dedup_threshold: 0.985,
            burst_fps: 8,
            contact_sheet_columns: 4,
            webp_quality: 80.0,
        }
    }
}

pub fn default_output_dir() -> PathBuf {
    dirs::video_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("VisionFrame")
}

pub fn config_dir() -> PathBuf {
    dirs::config_dir()
        .or_else(|| dirs::data_local_dir())
        .unwrap_or_else(|| PathBuf::from("."))
        .join("visionframe")
}

pub fn settings_path() -> PathBuf {
    config_dir().join("settings.json")
}

#[derive(Debug, Error)]
pub enum SettingsError {
    #[error("failed to read settings: {0}")]
    Read(#[from] std::io::Error),
    #[error("failed to parse settings: {0}")]
    Parse(#[from] serde_json::Error),
}

pub fn load_settings() -> Result<AppSettings, SettingsError> {
    load_settings_from(&settings_path())
}

pub fn load_settings_from(path: &std::path::Path) -> Result<AppSettings, SettingsError> {
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(path)?;
    let settings: AppSettings = serde_json::from_str(&raw)?;
    Ok(settings)
}

pub fn save_settings(settings: &AppSettings) -> Result<(), SettingsError> {
    save_settings_to(settings, &settings_path())
}

pub fn save_settings_to(settings: &AppSettings, path: &std::path::Path) -> Result<(), SettingsError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings)?;
    fs::write(path, json)?;
    Ok(())
}

/// Persist the Wayland portal restore token into settings.json (no-op if unchanged).
pub fn save_restore_token(token: &str) -> Result<AppSettings, SettingsError> {
    let mut settings = load_settings().unwrap_or_default();
    if settings.restore_token.as_deref() == Some(token) {
        return Ok(settings);
    }
    settings.restore_token = Some(token.to_string());
    save_settings(&settings)?;
    Ok(settings)
}
