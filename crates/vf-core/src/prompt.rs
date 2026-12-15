use crate::manifest::Manifest;
use serde::{Deserialize, Serialize};

pub fn format_timestamp(ms: f64) -> String {
    format!("{:.2}s", (ms.max(0.0)) / 1000.0)
}

fn forward(path: &str) -> String {
    path.replace('\\', "/")
}

/// JSON payload consumed by local scripts / the loopback server.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPayload {
    pub session_id: String,
    pub title: String,
    pub summary: String,
    pub markdown: String,
    pub evidence: PromptEvidence,
    pub questions: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptEvidence {
    pub folder: String,
    pub manifest: String,
    pub contact_sheet: Option<String>,
    pub keyframes: Vec<String>,
    pub bursts: Vec<String>,
    pub ocr_frames: usize,
    pub ui_tree_nodes: usize,
}

/// Mirrors `buildAiCritiquePrompt` from the Electron app, adapted to pure-Rust evidence.
pub fn build_ai_critique_prompt(manifest: &Manifest, folder_path: &str) -> String {
    let folder = forward(folder_path);
    let contact_sheet = manifest
        .files
        .contact_sheet
        .as_ref()
        .map(|f| format!("{folder}/{f}"))
        .unwrap_or_else(|| "not available".into());
    let keyframes: Vec<String> = manifest
        .files
        .keyframes
        .iter()
        .map(|f| format!("{folder}/{f}"))
        .collect();
    let marker_lines = if manifest.files.markers.is_empty() {
        "  None flagged in this session.".to_string()
    } else {
        manifest
            .files
            .markers
            .iter()
            .map(|marker| {
                let frames: Vec<String> = marker
                    .frames
                    .iter()
                    .map(|f| format!("{folder}/{f}"))
                    .collect();
                format!(
                    "  {:02}. {} — {}\n      frames: {}",
                    marker.index,
                    format_timestamp(marker.timestamp_ms),
                    if marker.label.is_empty() {
                        "Flagged animation moment"
                    } else {
                        &marker.label
                    },
                    frames.join(", ")
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let burst_lines = if manifest.bursts.is_empty() {
        "  None encoded in this session.".to_string()
    } else {
        manifest
            .bursts
            .iter()
            .map(|burst| {
                format!(
                    "  {:02}. {} — {} ({} frames)",
                    burst.index,
                    format_timestamp(burst.timestamp_ms),
                    burst.label,
                    burst.frame_count
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let ocr_summary = match &manifest.ocr {
        Some(ocr) if !ocr.frames.is_empty() => ocr
            .frames
            .iter()
            .map(|frame| {
                let text = frame.text.trim().replace('\n', " | ");
                format!("   - {}: {}", frame.frame, if text.is_empty() { "(no text)" } else { &text })
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => "   - No OCR text available.".into(),
    };
    let scroll_summary = match &manifest.scroll {
        Some(scroll) if scroll.detected => format!(
            "   - Scroll capture detected: {}px of unique page stitched from {} frames; {}px of overlap removed; {} non-overlapping tiles cover the full page from top to bottom (stitched sections: {}).",
            scroll.stitched_height_px,
            scroll.source_frames,
            scroll.overlap_px,
            scroll.unique_tiles,
            scroll.sections.len()
        ),
        _ => "   - Standard timeline capture: keyframes are evenly spread from start to finish.".into(),
    };
    let ui_summary = match &manifest.ui_tree {
        Some(tree) if tree.node_count > 0 => format!(
            "   - Source: {} — {} nodes, window \"{}\" (see {folder}/ui-tree.json)",
            tree.source, tree.node_count, tree.window
        ),
        _ => "   - No accessibility tree captured.".into(),
    };

    format!(
        "You are my senior UI animation and interaction reviewer. I recorded a live UI session with VisionFrame and need you to diagnose visual, motion, and interaction issues directly from the captured evidence.\n\n\
CAPTURE PACK\n\
Folder: {folder}\n\
Manifest: {folder}/manifest.json\n\
Session: {session_id}\n\
Created: {created_at}\n\
Target: {target}\n\
Viewport: {viewport}\n\
Duration: {duration:.2}s at {fps} fps\n\
Preset: {preset}\n\n\
EVIDENCE, IN PRIORITY ORDER\n\
1. Contact sheet (inspect this first for the macro flow and visual hierarchy):\n   {contact_sheet}\n\
2. Scene keyframes ({keyframe_count} frames):\n{keyframes}\n\
3. Flagged animation moments and animated WebP bursts:\n{marker_lines}\n{burst_lines}\n\
4. Scroll coverage:\n{scroll_summary}\n\
5. OCR text extracted from keyframes:\n{ocr_summary}\n\
6. OS accessibility UI tree:\n{ui_summary}\n\n\
WHAT I NEED FROM YOU\n\
- Inspect the contact sheet first and describe the end-to-end visual flow, hierarchy, and any layout or contrast defects.\n\
- Zoom into each flagged marker burst frame-by-frame. Identify easing glitches, jumps, delayed states, layout shift, clipping, blur, jank, or incorrect enter/exit motion.\n\
- Cross-reference the visual evidence, OCR text, and UI tree against the current repository's CSS, component, and animation code. Cite the exact file and line range responsible for each issue.\n\
- Return a prioritized fix list. For every fix give: severity (P0/P1/P2), the timestamp or frame evidence, the root cause, and the exact code edit or direction.\n\
- Separate confirmed defects from subjective taste suggestions. Do not invent issues that are not visible in the evidence.\n\
- Finish with a short list of what already looks strong so I know what not to change.",
        session_id = manifest.session_id,
        created_at = manifest.created_at,
        target = if manifest.target_url.is_empty() { "not specified" } else { &manifest.target_url },
        viewport = if manifest.viewport_tag.is_empty() { "not specified" } else { &manifest.viewport_tag },
        duration = manifest.duration_ms / 1000.0,
        fps = manifest.fps,
        preset = manifest.preset.as_str(),
        keyframe_count = keyframes.len(),
        keyframes = if keyframes.is_empty() {
            "   - None".to_string()
        } else {
            keyframes.iter().map(|f| format!("   - {f}")).collect::<Vec<_>>().join("\n")
        },
    )
}

pub fn build_generic_ai_prompt(folder_path: &str) -> String {
    let folder = forward(folder_path);
    format!(
        "You are my senior UI animation and interaction reviewer. Inspect this VisionFrame capture pack and produce a prioritized critique.\n\n\
Folder: {folder}\nManifest: {folder}/manifest.json\n\n\
Focus on visual hierarchy, layout stability, contrast, motion continuity, easing quality, and interaction feedback. Use the contact sheet, keyframes, animated WebP bursts, OCR text and UI tree. Cross-reference what you see against this repository's CSS/JS animation code and cite exact file and line ranges for every proposed fix. Return P0/P1/P2 issues with timestamps, root cause, and a concrete code direction. Do not invent issues that are not visible in the capture."
    )
}

pub fn build_markdown_brief(manifest: &Manifest, folder_path: &str) -> String {
    let folder = forward(folder_path);
    let mut out = String::new();
    out.push_str(&format!("# VisionFrame AI Brief — {}\n\n", manifest.session_id));
    out.push_str(&format!("- **Created:** {}\n", manifest.created_at));
    out.push_str(&format!("- **Target:** {}\n", if manifest.target_url.is_empty() { "not specified" } else { &manifest.target_url }));
    out.push_str(&format!("- **Viewport:** {}\n", if manifest.viewport_tag.is_empty() { "not specified" } else { &manifest.viewport_tag }));
    out.push_str(&format!("- **Duration:** {:.2}s @ {} fps\n", manifest.duration_ms / 1000.0, manifest.fps));
    out.push_str(&format!("- **Preset:** {}\n", manifest.preset.as_str()));
    out.push_str(&format!("- **Folder:** `{folder}`\n\n"));
    out.push_str("## Evidence\n\n");
    if let Some(sheet) = &manifest.files.contact_sheet {
        out.push_str(&format!("- Contact sheet: `{sheet}`\n"));
    }
    if let Some(scroll) = &manifest.scroll {
        if scroll.detected {
            out.push_str(&format!(
                "- Scroll capture: {}px stitched, {}px overlap removed, {} non-overlapping tiles from top to bottom\n",
                scroll.stitched_height_px, scroll.overlap_px, scroll.unique_tiles
            ));
        }
    }
    out.push_str(&format!("- Keyframes ({}): {}\n", manifest.files.keyframes.len(), manifest.files.keyframes.join(", ")));
    if !manifest.files.markers.is_empty() {
        out.push_str("- Sections / markers:\n");
        for marker in &manifest.files.markers {
            out.push_str(&format!(
                "  {}. {} — {}\n",
                marker.index,
                format_timestamp(marker.timestamp_ms),
                if marker.label.is_empty() { "Section" } else { &marker.label }
            ));
        }
    }
    if !manifest.bursts.is_empty() {
        out.push_str(&format!("- Bursts ({}): {}\n", manifest.bursts.len(), manifest.bursts.iter().map(|b| b.file.clone()).collect::<Vec<_>>().join(", ")));
    }
    if let Some(ocr) = &manifest.ocr {
        out.push_str(&format!("\n## OCR ({} frames, engine `{}`)\n\n", ocr.frames.len(), ocr.engine));
        for frame in &ocr.frames {
            out.push_str(&format!("### {}\n\n{}\n\n", frame.frame, if frame.text.trim().is_empty() { "_(no text)_" } else { frame.text.trim() }));
        }
    }
    if let Some(tree) = &manifest.ui_tree {
        out.push_str(&format!("\n## UI Tree\n\n- Source: `{}`\n- Window: `{}`\n- Nodes: {}\n\n", tree.source, tree.window, tree.node_count));
    }
    out.push_str("\n## Prompt\n\n");
    out.push_str(&build_ai_critique_prompt(manifest, folder_path));
    out.push('\n');
    out
}

pub fn build_prompt_payload(manifest: &Manifest, folder_path: &str) -> PromptPayload {
    let folder = forward(folder_path);
    PromptPayload {
        session_id: manifest.session_id.clone(),
        title: crate::human_title_for_target(if manifest.target_url.is_empty() { None } else { Some(&manifest.target_url) }),
        summary: format!(
            "{} keyframes, {} bursts, {} OCR frames, {} UI nodes",
            manifest.files.keyframes.len(),
            manifest.bursts.len(),
            manifest.ocr.as_ref().map(|o| o.frames.len()).unwrap_or(0),
            manifest.ui_tree.as_ref().map(|t| t.node_count).unwrap_or(0),
        ),
        markdown: build_markdown_brief(manifest, folder_path),
        evidence: PromptEvidence {
            folder: folder.clone(),
            manifest: format!("{folder}/manifest.json"),
            contact_sheet: manifest.files.contact_sheet.as_ref().map(|f| format!("{folder}/{f}")),
            keyframes: manifest.files.keyframes.iter().map(|f| format!("{folder}/{f}")).collect(),
            bursts: manifest.bursts.iter().map(|b| format!("{folder}/{}", b.file)).collect(),
            ocr_frames: manifest.ocr.as_ref().map(|o| o.frames.len()).unwrap_or(0),
            ui_tree_nodes: manifest.ui_tree.as_ref().map(|t| t.node_count).unwrap_or(0),
        },
        questions: vec![
            "Inspect the contact sheet first and describe the end-to-end visual flow, hierarchy, and any layout or contrast defects.".into(),
            "Zoom into each flagged marker burst frame-by-frame and identify easing glitches, jumps, layout shift, clipping or jank.".into(),
            "Cross-reference the evidence against the repository code and cite exact file and line ranges.".into(),
            "Return a prioritized P0/P1/P2 fix list, separating confirmed defects from subjective taste.".into(),
        ],
    }
}
