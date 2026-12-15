//! Wayland XDG Desktop Portal restore-token persistence via `ashpd`.
//! The token is stored in settings.json so the OS share modal does not repeat every launch.

use anyhow::Result;

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use ashpd::desktop::screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType};
    use ashpd::desktop::PersistMode;
    use vf_core::{load_settings, save_restore_token};

    /// Ask the XDG Desktop Portal for a persistent ScreenCast selection and return its restore token.
    pub async fn request_restore_token(existing: Option<&str>) -> Result<Option<String>> {
        let proxy = Screencast::new().await?;
        let session = proxy.create_session(Default::default()).await?;
        let options = SelectSourcesOptions::default()
            .set_cursor_mode(CursorMode::EMBEDDED)
            .set_sources(SourceType::MONITOR | SourceType::WINDOW)
            .set_multiple(false)
            .set_persist_mode(PersistMode::ExplicitlyRevoked)
            .set_restore_token(existing);
        proxy.select_sources(&session, options).await?;
        let response = proxy.start(&session, None, Default::default()).await?.response()?;
        Ok(response.restore_token().map(ToOwned::to_owned))
    }

    pub fn ensure_restore_token() -> Result<Option<String>> {
        let settings = load_settings().unwrap_or_default();
        if let Some(existing) = settings.restore_token.as_deref() {
            return Ok(Some(existing.to_string()));
        }
        let token = pollster::block_on(request_restore_token(None))
            .map_err(|e| anyhow::anyhow!("XDG portal ScreenCast request failed: {e}"))?;
        if let Some(token) = &token {
            save_restore_token(token)?;
        }
        Ok(token)
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::*;
    use vf_core::load_settings;

    pub async fn request_restore_token(_existing: Option<&str>) -> Result<Option<String>> {
        Ok(None)
    }

    /// Non-Linux platforms do not use XDG portals; return any stored token untouched.
    pub fn ensure_restore_token() -> Result<Option<String>> {
        Ok(load_settings().ok().and_then(|s| s.restore_token))
    }
}

pub use imp::{ensure_restore_token, request_restore_token};
