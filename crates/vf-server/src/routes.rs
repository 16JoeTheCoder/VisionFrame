//! Localhost HTTP routes serving captured frames, contact sheets, OCR text and UI trees.

use axum::extract::{Path as AxumPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;
use vf_core::Manifest;

use crate::mcp::PackServer;
use crate::{content_type_for, read_json_file, safe_join, PackFiles};

#[derive(Clone)]
pub struct AppState {
    pub pack_dir: PathBuf,
}

pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: message.into(),
        }
    }
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

fn load_manifest(state: &AppState) -> Result<Manifest, ApiError> {
    let path = state.pack_dir.join("manifest.json");
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| ApiError::not_found(format!("manifest.json not found: {e}")))?;
    serde_json::from_str(&raw).map_err(|e| ApiError::internal(format!("invalid manifest.json: {e}")))
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let session = load_manifest(&state).ok().map(|m| m.session_id);
    Json(json!({
        "status": "ok",
        "app": "VisionFrame",
        "version": env!("CARGO_PKG_VERSION"),
        "packDir": state.pack_dir.to_string_lossy(),
        "sessionId": session,
        "localhostOnly": true,
    }))
}

async fn get_manifest(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    read_json_file(&state.pack_dir.join("manifest.json"))
        .map(Json)
        .map_err(|e| ApiError::not_found(format!("manifest unavailable: {e}")))
}

async fn get_frames(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let manifest = load_manifest(&state)?;
    let files = PackFiles::from_dir(&state.pack_dir);
    let mut all = Vec::new();
    for f in &files.keyframes {
        all.push(f.clone());
    }
    for f in &files.bursts {
        all.push(f.clone());
    }
    for f in &files.scroll {
        all.push(f.clone());
    }
    if let Some(sheet) = &files.contact_sheet {
        all.push(sheet.clone());
    }
    Ok(Json(json!({
        "sessionId": manifest.session_id,
        "contactSheet": files.contact_sheet,
        "keyframes": files.keyframes,
        "bursts": files.bursts,
        "scrollSections": files.scroll,
        "burstArtifacts": manifest.bursts,
        "files": all,
    })))
}

async fn get_frame(
    State(state): State<AppState>,
    AxumPath(name): AxumPath<String>,
) -> Result<Response, ApiError> {
    let clean = name.trim_start_matches('/');
    let Some(path) = safe_join(&state.pack_dir, clean) else {
        return Err(ApiError::bad_request("invalid frame path"));
    };
    let ext_ok = matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp")
    );
    if !ext_ok {
        return Err(ApiError::bad_request("only png/jpeg/webp frames are served"));
    }
    let bytes = std::fs::read(&path).map_err(|_| ApiError::not_found(format!("frame not found: {clean}")))?;
    Ok((
        [
            (header::CONTENT_TYPE, content_type_for(clean)),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}

async fn get_ocr(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    if let Ok(value) = read_json_file(&state.pack_dir.join("ocr.json")) {
        return Ok(Json(value));
    }
    let manifest = load_manifest(&state)?;
    manifest
        .ocr
        .map(|ocr| Json(serde_json::to_value(ocr).unwrap_or(Value::Null)))
        .ok_or_else(|| ApiError::not_found("no OCR block in pack"))
}

async fn get_ui_tree(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    if let Ok(value) = read_json_file(&state.pack_dir.join("ui-tree.json")) {
        return Ok(Json(value));
    }
    let manifest = load_manifest(&state)?;
    manifest
        .ui_tree
        .map(|tree| Json(serde_json::to_value(tree).unwrap_or(Value::Null)))
        .ok_or_else(|| ApiError::not_found("no UI tree block in pack"))
}

async fn get_scroll(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let manifest = load_manifest(&state)?;
    manifest
        .scroll
        .map(|scroll| Json(serde_json::to_value(scroll).unwrap_or(Value::Null)))
        .ok_or_else(|| ApiError::not_found("no scroll block in pack"))
}

async fn get_prompt(
    State(state): State<AppState>,
    AxumPath(format): AxumPath<String>,
) -> Result<Response, ApiError> {
    let manifest = load_manifest(&state)?;
    let folder = state.pack_dir.to_string_lossy().to_string();
    match format.to_ascii_lowercase().as_str() {
        "json" => {
            let value = match read_json_file(&state.pack_dir.join("prompt.json")) {
                Ok(v) => v,
                Err(_) => serde_json::to_value(vf_core::build_prompt_payload(&manifest, &folder))
                    .map_err(|e| ApiError::internal(e.to_string()))?,
            };
            Ok(Json(value).into_response())
        }
        "markdown" | "md" | "txt" => {
            let markdown = std::fs::read_to_string(state.pack_dir.join("prompt.md"))
                .unwrap_or_else(|_| vf_core::build_markdown_brief(&manifest, &folder));
            Ok((
                [(header::CONTENT_TYPE, "text/markdown; charset=utf-8")],
                markdown,
            )
                .into_response())
        }
        _ => Err(ApiError::bad_request("format must be json or markdown")),
    }
}

async fn get_frame_base64(
    State(state): State<AppState>,
    AxumPath(name): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let clean = name.trim_start_matches('/');
    let Some(path) = safe_join(&state.pack_dir, clean) else {
        return Err(ApiError::bad_request("invalid frame path"));
    };
    let bytes = std::fs::read(&path).map_err(|_| ApiError::not_found(format!("frame not found: {clean}")))?;
    Ok(Json(json!({
        "name": clean,
        "bytes": bytes.len(),
        "contentType": content_type_for(clean),
        "base64": base64::engine::general_purpose::STANDARD.encode(&bytes),
    })))
}

pub fn api_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/manifest", get(get_manifest))
        .route("/api/frames", get(get_frames))
        .route("/api/frames/{*name}", get(get_frame))
        .route("/api/frame-base64/{*name}", get(get_frame_base64))
        .route("/api/ocr", get(get_ocr))
        .route("/api/ui-tree", get(get_ui_tree))
        .route("/api/scroll", get(get_scroll))
        .route("/api/prompt/{format}", get(get_prompt))
        .with_state(state)
}

pub fn router(pack_dir: PathBuf) -> Router {
    let mcp_config = rmcp::transport::streamable_http_server::StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_sse_keep_alive(None);
    let dir_for_factory = pack_dir.clone();
    let service: rmcp::transport::streamable_http_server::StreamableHttpService<
        PackServer,
        rmcp::transport::streamable_http_server::session::local::LocalSessionManager,
    > = rmcp::transport::streamable_http_server::StreamableHttpService::new(
        move || Ok(PackServer::new(dir_for_factory.clone())),
        Default::default(),
        mcp_config,
    );
    api_router(AppState { pack_dir }).route_service("/mcp", service).fallback(not_found)
}

async fn not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" })))
}
