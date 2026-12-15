use crate::settings::PresetId;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Frozen manifest schema (schemaVersion 1) with additive pure-Rust blocks.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema_version: u32,
    pub app: String,
    pub session_id: String,
    pub created_at: String,
    pub target_url: String,
    pub viewport_tag: String,
    pub duration_ms: f64,
    pub fps: f64,
    pub preset: PresetId,
    pub files: ManifestFiles,
    pub metrics: ManifestMetrics,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bursts: Vec<BurstArtifact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr: Option<OcrBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_tree: Option<UiTreeBlock>,
    /// Scroll-aware capture metadata (stitched page sections + non-overlapping tiles).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll: Option<ScrollBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api: Option<ApiBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<McpBlock>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFiles {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mp4: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact_sheet: Option<String>,
    #[serde(default)]
    pub keyframes: Vec<String>,
    #[serde(default)]
    pub markers: Vec<MarkerManifest>,
    /// Animated WebP bursts (additive; absent in legacy manifests).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bursts: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ocr: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ui_trees: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_markdown: Option<String>,
    /// Stitched scroll section images (additive).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scroll: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerManifest {
    pub index: u32,
    pub timestamp_ms: f64,
    pub label: String,
    pub frames: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManifestMetrics {
    pub raw_webm_bytes: u64,
    pub mp4_bytes: u64,
    pub keyframe_count: usize,
    pub marker_burst_frame_count: usize,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub raw_frame_bytes: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub keyframe_bytes: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub burst_bytes: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub contact_sheet_bytes: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub captured_frames: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub deduped_frames: u64,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BurstArtifact {
    pub index: u32,
    pub timestamp_ms: f64,
    pub label: String,
    pub file: String,
    pub frame_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub confidence: f32,
    pub bbox: [i32; 4],
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OcrFrame {
    pub frame: String,
    pub width: u32,
    pub height: u32,
    pub text: String,
    pub lines: Vec<OcrLine>,
    #[serde(default)]
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OcrBlock {
    pub engine: String,
    pub generated_at: String,
    #[serde(default)]
    pub model_dir: String,
    pub frames: Vec<OcrFrame>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UiNode {
    pub role: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[i32; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<UiNode>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScrollSectionInfo {
    pub file: String,
    pub width: u32,
    pub height: u32,
    pub source_frames: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScrollBlock {
    pub detected: bool,
    /// `down` when content was stitched by scrolling downward.
    pub direction: String,
    /// Total page pixels captured during the session (sum of scroll deltas + first viewport).
    pub stitched_height_px: u32,
    pub total_scroll_px: u32,
    /// Pixels that appeared in two consecutive frames and were discarded from the stitch/tiles.
    pub overlap_px: u32,
    pub source_frames: usize,
    /// Non-overlapping keyframe tiles covering the stitched page(s) start to finish.
    pub unique_tiles: usize,
    pub sections: Vec<ScrollSectionInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeBlock {
    pub source: String,
    pub captured_at: String,
    #[serde(default)]
    pub window: String,
    #[serde(default)]
    pub node_count: usize,
    pub tree: UiNode,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiEndpoint {
    pub method: String,
    pub path: String,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiBlock {
    pub base_url: String,
    pub endpoints: Vec<ApiEndpoint>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBlock {
    pub transport: String,
    pub endpoint: String,
    pub tools: Vec<McpToolInfo>,
}

pub fn api_endpoints() -> Vec<ApiEndpoint> {
    let e = |method: &str, path: &str, description: &str| ApiEndpoint {
        method: method.into(),
        path: path.into(),
        description: description.into(),
    };
    vec![
        e("GET", "/health", "Liveness and pack identifier"),
        e("GET", "/api/manifest", "Full manifest.json payload"),
        e("GET", "/api/frames", "Keyframe, burst and contact-sheet file list"),
        e("GET", "/api/frames/{name}", "Serve a captured frame, burst or contact sheet"),
        e("GET", "/api/ocr", "OCR text blocks for every extracted frame"),
        e("GET", "/api/ui-tree", "OS accessibility UI tree snapshot"),
        e("GET", "/api/scroll", "Scroll-stitch metadata for the pack"),
        e("GET", "/api/frame-base64/{name}", "Serve a frame as JSON + base64"),
        e("GET", "/api/prompt/{format}", "AI review prompt as json or markdown"),
        e("POST", "/mcp", "MCP JSON-RPC endpoint (streamable HTTP)"),
    ]
}

pub fn default_api_block(base_url: &str) -> ApiBlock {
    ApiBlock {
        base_url: base_url.trim_end_matches('/').to_string(),
        endpoints: api_endpoints(),
    }
}

pub fn mcp_tools() -> Vec<McpToolInfo> {
    let empty = json!({"type": "object", "properties": {}});
    vec![
        McpToolInfo {
            name: "get_manifest".into(),
            description: "Return the VisionFrame manifest for this capture pack.".into(),
            input_schema: empty.clone(),
        },
        McpToolInfo {
            name: "list_frames".into(),
            description: "List keyframes, animated bursts and the contact sheet.".into(),
            input_schema: empty.clone(),
        },
        McpToolInfo {
            name: "get_frame".into(),
            description: "Fetch a frame image as base64 (png/jpeg/webp) or metadata.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "File name from list_frames"},
                    "encoding": {"type": "string", "enum": ["metadata", "base64"], "default": "metadata"}
                },
                "required": ["name"]
            }),
        },
        McpToolInfo {
            name: "get_contact_sheet".into(),
            description: "Return contact sheet metadata and optionally base64 PNG.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {"encoding": {"type": "string", "enum": ["metadata", "base64"], "default": "base64"}}
            }),
        },
        McpToolInfo {
            name: "get_ocr_text".into(),
            description: "Return OCR text extracted from keyframes.".into(),
            input_schema: empty.clone(),
        },
        McpToolInfo {
            name: "get_ui_tree".into(),
            description: "Return the accessibility UI tree captured with the session.".into(),
            input_schema: empty.clone(),
        },
        McpToolInfo {
            name: "get_scroll".into(),
            description: "Return scroll-stitch metadata and non-overlapping tile coverage.".into(),
            input_schema: empty.clone(),
        },
        McpToolInfo {
            name: "get_prompt".into(),
            description: "Return the AI critique prompt (json or markdown).".into(),
            input_schema: json!({
                "type": "object",
                "properties": {"format": {"type": "string", "enum": ["json", "markdown"], "default": "markdown"}}
            }),
        },
    ]
}

pub fn default_mcp_block(base_url: &str) -> McpBlock {
    McpBlock {
        transport: "streamable-http".into(),
        endpoint: format!("{}/mcp", base_url.trim_end_matches('/')),
        tools: mcp_tools(),
    }
}

pub fn base_url_for_port(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

impl Manifest {
    pub fn new(session_id: String, created_at: String, fps: f64, preset: PresetId) -> Self {
        Self {
            schema_version: 1,
            app: "VisionFrame".into(),
            session_id,
            created_at,
            target_url: String::new(),
            viewport_tag: String::new(),
            duration_ms: 0.0,
            fps,
            preset,
            files: ManifestFiles::default(),
            metrics: ManifestMetrics::default(),
            bursts: Vec::new(),
            ocr: None,
            ui_tree: None,
            scroll: None,
            api: None,
            mcp: None,
        }
    }

    pub fn with_live_payloads(mut self, port: u16) -> Self {
        self.set_live_payloads(port);
        self
    }

    pub fn set_live_payloads(&mut self, port: u16) {
        let base = base_url_for_port(port);
        self.api = Some(default_api_block(&base));
        self.mcp = Some(default_mcp_block(&base));
    }

    pub fn write_to(&self, folder: &Path) -> std::io::Result<PathBuf> {
        let path = folder.join("manifest.json");
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        std::fs::write(&path, json)?;
        Ok(path)
    }
}
