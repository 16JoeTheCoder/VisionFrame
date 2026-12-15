//! Core contracts for VisionFrame (pure-Rust stack).
//! Preset ids, manifest schema and settings keys stay compatible with the Electron app.

pub mod manifest;
pub mod prompt;
pub mod settings;

pub use manifest::*;
pub use prompt::*;
pub use settings::*;

pub const APP_NAME: &str = "VisionFrame";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Local timestamp matching the Electron `formatLocalTimestamp` helper (`YYYY-MM-DD_HH-MM-SS`).
pub fn format_local_timestamp(date: chrono::DateTime<chrono::Local>) -> String {
    date.format("%Y-%m-%d_%H-%M-%S").to_string()
}

/// Lowercase URL/file slug compatible with `slugifyTarget` in `presets.ts`.
pub fn slugify_target(target: Option<&str>) -> String {
    let raw = target.unwrap_or("").trim();
    if raw.is_empty() {
        return "capture".into();
    }
    let mut candidate = raw.to_string();
    let with_scheme = if raw.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')).any(|c| c == ':') {
        raw.to_string()
    } else {
        format!("https://{raw}")
    };
    if let Some(rest) = with_scheme
        .strip_prefix("https://")
        .or_else(|| with_scheme.strip_prefix("http://"))
    {
        let (host, path) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx..]),
            None => (rest, ""),
        };
        let path = if path == "/" { "" } else { path };
        candidate = format!("{host}{path}");
    }
    let slug: String = candidate
        .to_lowercase()
        .replace("https://", "")
        .replace("http://", "")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let slug: String = slug.chars().take(48).collect();
    let slug = slug.trim_end_matches('-').to_string();
    if slug.is_empty() { "capture".into() } else { slug }
}

pub fn human_title_for_target(target: Option<&str>) -> String {
    let raw = target.unwrap_or("").trim();
    if raw.is_empty() {
        return "Untitled capture".into();
    }
    raw.to_string()
}

/// A frame buffer captured from xcap or decoded from disk.
#[derive(Clone, Debug)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}
