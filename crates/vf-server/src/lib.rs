//! Localhost-only loopback server: `axum` HTTP evidence routes + `rmcp` MCP endpoint.

use anyhow::{anyhow, Context, Result};
use serde_json::Value;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};

pub mod mcp;
pub mod routes;

pub use mcp::PackServer;
pub use routes::{api_router, router, AppState};

/// Files belonging to a capture pack, resolved relative to the pack folder.
#[derive(Clone, Debug, Default)]
pub struct PackFiles {
    pub contact_sheet: Option<String>,
    pub keyframes: Vec<String>,
    pub bursts: Vec<String>,
    pub scroll: Vec<String>,
    pub prompts: Vec<String>,
}

impl PackFiles {
    pub fn from_dir(pack_dir: &Path) -> Self {
        let mut files = PackFiles::default();
        if let Ok(raw) = std::fs::read_to_string(pack_dir.join("manifest.json")) {
            if let Ok(manifest) = serde_json::from_str::<vf_core::Manifest>(&raw) {
                files.contact_sheet = manifest.files.contact_sheet;
                files.keyframes = manifest.files.keyframes;
                files.bursts = manifest
                    .files
                    .bursts
                    .into_iter()
                    .chain(manifest.bursts.into_iter().map(|b| b.file))
                    .collect();
                files.bursts.sort();
                files.bursts.dedup();
                files.scroll = manifest.files.scroll;
                return files;
            }
        }
        // Fallback scan when no manifest exists yet.
        if pack_dir.join("contact-sheet.png").is_file() {
            files.contact_sheet = Some("contact-sheet.png".into());
        }
        for (dir, exts) in [("keyframes", ["png", "jpg"]), ("bursts", ["webp", "other"])] {
            let folder = pack_dir.join(dir);
            if let Ok(entries) = std::fs::read_dir(&folder) {
                let mut names: Vec<String> = entries
                    .filter_map(|e| e.ok())
                    .filter(|e| {
                        e.path()
                            .extension()
                            .and_then(|x| x.to_str())
                            .map(|x| exts.iter().any(|ext| x.eq_ignore_ascii_case(ext)))
                            .unwrap_or(false)
                    })
                    .map(|e| format!("{dir}/{}", e.file_name().to_string_lossy()))
                    .collect();
                names.sort();
                if dir == "keyframes" {
                    files.keyframes.extend(names);
                } else {
                    files.bursts.extend(names);
                }
            }
        }
        files
    }
}

pub fn content_type_for(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".md") {
        "text/markdown; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

/// Join a client-supplied relative name under `pack_dir`, rejecting traversal and absolute paths.
pub fn safe_join(pack_dir: &Path, rel: &str) -> Option<PathBuf> {
    let normalized = rel.replace('\\', "/");
    let trimmed = normalized.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut out = PathBuf::from(pack_dir);
    for part in trimmed.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(':') {
            return None;
        }
        out.push(part);
    }
    // Extra guard: no component may escape via absolute prefixes.
    if out
        .strip_prefix(pack_dir)
        .ok()?
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return None;
    }
    Some(out)
}

pub fn read_json_file(path: &Path) -> Result<Value> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    serde_json::from_str(&raw).with_context(|| format!("failed to parse {}", path.display()))
}

/// Handle to a loopback server running on a background thread.
pub struct ServerHandle {
    pub addr: SocketAddr,
    pub base_url: String,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl ServerHandle {
    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.base_url)
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Bind localhost on `port` (`0` = ephemeral) and serve the pack on a background thread.
pub fn spawn_server(pack_dir: impl Into<PathBuf>, port: u16) -> Result<ServerHandle> {
    let pack_dir = pack_dir.into();
    let std_listener = std::net::TcpListener::bind(("127.0.0.1", port))
        .with_context(|| format!("failed to bind 127.0.0.1:{port}"))?;
    std_listener.set_nonblocking(true)?;
    let addr = std_listener.local_addr()?;
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let join = std::thread::Builder::new()
        .name("vf-server".into())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
                Ok(rt) => rt,
                Err(err) => {
                    eprintln!("[vf-server] failed to start tokio runtime: {err}");
                    return;
                }
            };
            rt.block_on(async move {
                let listener = match tokio::net::TcpListener::from_std(std_listener) {
                    Ok(listener) => listener,
                    Err(err) => {
                        eprintln!("[vf-server] invalid listener: {err}");
                        return;
                    }
                };
                let app = router(pack_dir);
                if let Err(err) = axum::serve(listener, app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.await;
                    })
                    .await
                {
                    eprintln!("[vf-server] server error: {err}");
                }
            });
        })
        .map_err(|e| anyhow!("failed to spawn server thread: {e}"))?;
    Ok(ServerHandle {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        addr,
        shutdown: Some(tx),
        join: Some(join),
    })
}

/// Serve a pack on localhost until Ctrl-C (used by `vf-cli serve`).
pub async fn serve(pack_dir: impl Into<PathBuf>, port: u16) -> Result<()> {
    let pack_dir = pack_dir.into();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let addr = listener.local_addr()?;
    eprintln!("VisionFrame server: http://{addr}  (MCP: http://{addr}/mcp)");
    eprintln!("Serving pack: {}", pack_dir.display());
    axum::serve(listener, router(pack_dir))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .context("server error")?;
    Ok(())
}
