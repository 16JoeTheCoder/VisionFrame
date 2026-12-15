//! MCP tools exposed over the loopback `/mcp` streamable-HTTP endpoint via `rmcp`.

use base64::Engine;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

use crate::{content_type_for, read_json_file, safe_join, PackFiles};

#[derive(Clone)]
pub struct PackServer {
    pack_dir: PathBuf,
}

impl PackServer {
    pub fn new(pack_dir: PathBuf) -> Self {
        Self { pack_dir }
    }
}

fn structured(value: Value) -> CallToolResponse {
    CallToolResult::structured(value).into()
}

fn tool_error(message: impl Into<String>) -> CallToolResponse {
    let message = message.into();
    CallToolResult::error(vec![ContentBlock::text(message.clone())]).into()
}

fn arg_str<'a>(args: &'a JsonObject, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str())
}

fn frames_index(pack_dir: &Path) -> Value {
    let files = PackFiles::from_dir(pack_dir);
    json!({
        "manifest": "manifest.json",
        "contactSheet": files.contact_sheet,
        "keyframes": files.keyframes,
        "bursts": files.bursts,
        "scrollSections": files.scroll,
        "prompts": ["prompt.md", "prompt.json"],
        "extraction": ["ocr.json", "ui-tree.json"],
    })
}

fn frame_payload(pack_dir: &Path, args: &JsonObject, force_base64: Option<bool>) -> CallToolResponse {
    let Some(name) = arg_str(args, "name") else {
        return tool_error("missing required argument 'name'");
    };
    let Some(rel) = safe_join(pack_dir, name) else {
        return tool_error(format!("invalid file name: {name}"));
    };
    let Ok(bytes) = std::fs::read(&rel) else {
        return tool_error(format!("file not found: {name}"));
    };
    let encoding = arg_str(args, "encoding").unwrap_or("metadata");
    let want_base64 = force_base64.unwrap_or_else(|| encoding == "base64");
    let mut payload = json!({
        "name": name,
        "bytes": bytes.len(),
        "contentType": content_type_for(name),
    });
    if want_base64 {
        payload["encoding"] = json!("base64");
        payload["base64"] = json!(base64::engine::general_purpose::STANDARD.encode(&bytes));
    } else {
        payload["encoding"] = json!("metadata");
    }
    structured(payload)
}

impl ServerHandler for PackServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("visionframe", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "VisionFrame capture evidence server: manifest, keyframes, animated WebP bursts, contact sheet, OCR text, accessibility UI tree and AI critique prompts.",
            )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = vf_core::mcp_tools()
            .into_iter()
            .map(|info| {
                let schema: JsonObject = info
                    .input_schema
                    .as_object()
                    .cloned()
                    .unwrap_or_default();
                Tool::new(info.name, info.description, schema)
            })
            .collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = request.arguments.clone().unwrap_or_default();
        let pack_dir = &self.pack_dir;
        let response = match request.name.as_ref() {
            "get_manifest" => match read_json_file(&pack_dir.join("manifest.json")) {
                Ok(value) => structured(value),
                Err(err) => tool_error(format!("manifest unavailable: {err}")),
            },
            "list_frames" => structured(frames_index(pack_dir)),
            "get_frame" => frame_payload(pack_dir, &args, None),
            "get_contact_sheet" => {
                let sheet = PackFiles::from_dir(pack_dir)
                    .contact_sheet
                    .unwrap_or_else(|| "contact-sheet.png".to_string());
                let mut sheet_args = args.clone();
                sheet_args.insert("name".into(), Value::String(sheet));
                if !sheet_args.contains_key("encoding") {
                    sheet_args.insert("encoding".into(), Value::String("base64".into()));
                }
                frame_payload(pack_dir, &sheet_args, None)
            }
            "get_ocr_text" => match read_json_file(&pack_dir.join("ocr.json")) {
                Ok(value) => structured(value),
                Err(_) => match read_json_file(&pack_dir.join("manifest.json")) {
                    Ok(manifest) => structured(manifest.get("ocr").cloned().unwrap_or(Value::Null)),
                    Err(err) => tool_error(format!("OCR data unavailable: {err}")),
                },
            },
            "get_ui_tree" => match read_json_file(&pack_dir.join("ui-tree.json")) {
                Ok(value) => structured(value),
                Err(_) => match read_json_file(&pack_dir.join("manifest.json")) {
                    Ok(manifest) => structured(manifest.get("uiTree").cloned().unwrap_or(Value::Null)),
                    Err(err) => tool_error(format!("UI tree unavailable: {err}")),
                },
            },
            "get_scroll" => match read_json_file(&pack_dir.join("manifest.json")) {
                Ok(manifest) => match manifest.get("scroll").cloned() {
                    Some(value) if !value.is_null() => structured(value),
                    _ => tool_error("no scroll block in manifest (standard timeline capture)"),
                },
                Err(err) => tool_error(format!("manifest unavailable: {err}")),
            },
            "get_prompt" => {
                let format = arg_str(&args, "format").unwrap_or("markdown").to_lowercase();
                match format.as_str() {
                    "json" => match read_json_file(&pack_dir.join("prompt.json")) {
                        Ok(value) => structured(value),
                        Err(err) => tool_error(format!("prompt.json unavailable: {err}")),
                    },
                    _ => match std::fs::read_to_string(pack_dir.join("prompt.md")) {
                        Ok(markdown) => structured(json!({ "format": "markdown", "prompt": markdown })),
                        Err(err) => tool_error(format!("prompt.md unavailable: {err}")),
                    },
                }
            }
            other => tool_error(format!("unknown tool: {other}")),
        };
        Ok(response)
    }
}
