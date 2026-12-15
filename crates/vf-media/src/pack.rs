//! Orchestrates deduplication, keyframe selection, WebP bursts, contact sheets and manifest packing.

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use vf_core::{
    build_markdown_brief, build_prompt_payload, format_local_timestamp, human_title_for_target,
    slugify_target, BurstArtifact, Frame, KeyframeMode, Manifest, ManifestFiles, ManifestMetrics,
    MarkerManifest, OcrBlock, PresetId, ScrollBlock, ScrollSectionInfo, UiTreeBlock,
};

use crate::diff::{deduplicate, frame_difference, select_even_spread};
use crate::scroll::analyze_frames;
use crate::sheet::{save_contact_sheet, ContactSheetInfo};
use crate::webp::write_animated_webp;

#[derive(Clone, Debug)]
pub struct PackOptions {
    pub out_dir: PathBuf,
    pub preset: PresetId,
    pub fps: f64,
    pub duration_ms: f64,
    pub timestamps_ms: Vec<f64>,
    pub dedup_threshold: f64,
    pub scene_sensitivity: f32,
    pub keyframe_mode: KeyframeMode,
    pub fixed_fps: u32,
    pub max_keyframes: usize,
    pub burst_fps: u32,
    pub webp_quality: u8,
    pub contact_sheet_columns: u32,
    pub contact_sheet_thumb_width: u32,
    pub save_keyframes: bool,
    pub keyframe_jpeg: bool,
    pub target_url: String,
    pub viewport_tag: String,
    pub session_id: Option<String>,
    pub port: u16,
    pub markers: Vec<MarkerInput>,
    pub ocr: Option<OcrBlock>,
    pub ui_tree: Option<UiTreeBlock>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarkerInput {
    pub timestamp_ms: f64,
    #[serde(default)]
    pub label: String,
}

impl Default for PackOptions {
    fn default() -> Self {
        Self {
            out_dir: PathBuf::from("target/smoke-pack"),
            preset: PresetId::AiCritiquePack,
            fps: 4.0,
            duration_ms: 0.0,
            timestamps_ms: Vec::new(),
            dedup_threshold: 0.985,
            scene_sensitivity: 0.08,
            keyframe_mode: KeyframeMode::Scene,
            fixed_fps: 2,
            max_keyframes: 24,
            burst_fps: 8,
            webp_quality: 80,
            contact_sheet_columns: 2,
            contact_sheet_thumb_width: 640,
            save_keyframes: true,
            keyframe_jpeg: false,
            target_url: String::new(),
            viewport_tag: String::new(),
            session_id: None,
            port: 7317,
            markers: Vec::new(),
            ocr: None,
            ui_tree: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackResult {
    pub folder: String,
    pub manifest_path: String,
    pub contact_sheet: ContactSheetInfo,
    pub keyframes: Vec<String>,
    pub bursts: Vec<String>,
    pub prompt_markdown: String,
    pub prompt_json: String,
    pub manifest: Manifest,
}

fn save_frame_file(frame: &Frame, path: &Path, jpeg: bool) -> Result<u64> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let img = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
        .ok_or_else(|| anyhow!("frame buffer mismatch"))?;
    if jpeg {
        let rgb = image::DynamicImage::ImageRgba8(img).to_rgb8();
        let mut out = std::fs::File::create(path)?;
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88);
        enc.encode_image(&rgb)?;
    } else {
        img.save(path)?;
    }
    Ok(std::fs::metadata(path).map(|m| m.len()).unwrap_or(0))
}

fn timestamp_for(opts: &PackOptions, frame_index: usize) -> f64 {
    if let Some(ts) = opts.timestamps_ms.get(frame_index) {
        *ts
    } else if opts.fps > 0.0 {
        frame_index as f64 * 1000.0 / opts.fps
    } else {
        frame_index as f64 * 250.0
    }
}

/// Build the complete visual pack into `opts.out_dir`.
pub fn pack_frames(frames: &[Frame], opts: &PackOptions) -> Result<PackResult> {
    if frames.is_empty() {
        return Err(anyhow!("pack_frames requires at least one frame"));
    }
    let folder = opts.out_dir.clone();
    std::fs::create_dir_all(&folder)?;
    let keyframes_dir = folder.join("keyframes");
    if opts.save_keyframes {
        std::fs::create_dir_all(&keyframes_dir)?;
    }

    let raw_frame_bytes: u64 = frames
        .iter()
        .map(|f| (f.width as u64) * (f.height as u64) * 4 + 64)
        .sum();

    // 1. Frame dedup (perceptual + pixel diff).
    let dedup = deduplicate(frames, opts.dedup_threshold);
    let unique_frames: Vec<Frame> = dedup.kept.iter().map(|i| frames[*i].clone()).collect();
    let unique_orig_idx = dedup.kept.clone();

    // 2. Scroll analysis + start-to-finish keyframe selection.
    //    - Scrolled sessions: stitch unique page strips, drop overlaps, slice into non-overlapping
    //      tiles that cover the whole page once from top to bottom.
    //    - Otherwise: evenly spread keyframes across the full deduplicated timeline (first..last).
    let max_keys = opts.max_keyframes.max(1);
    let scroll_analysis = analyze_frames(frames);
    let mut files_scroll: Vec<String> = Vec::new();
    let mut scroll_block: Option<ScrollBlock> = None;
    let key_frame_refs: Vec<Frame> = if scroll_analysis.detected {
        let scroll_dir = folder.join("scroll");
        if opts.save_keyframes {
            std::fs::create_dir_all(&scroll_dir)?;
        }
        let mut section_infos = Vec::new();
        for (idx, section) in scroll_analysis.sections.iter().enumerate() {
            let rel = format!("scroll/section-{:02}.png", idx + 1);
            if opts.save_keyframes {
                save_frame_file(&section.stitched, &folder.join(&rel), false)?;
            }
            files_scroll.push(rel.clone());
            section_infos.push(ScrollSectionInfo {
                file: rel,
                width: section.stitched.width,
                height: section.stitched.height,
                source_frames: section.source_frames.len(),
            });
        }
        let tiles = scroll_analysis.tiles(max_keys);
        scroll_block = Some(ScrollBlock {
            detected: true,
            direction: "down".into(),
            stitched_height_px: scroll_analysis.stitched_height_px(),
            total_scroll_px: scroll_analysis.total_scroll_px,
            overlap_px: scroll_analysis.overlap_px,
            source_frames: frames.len(),
            unique_tiles: tiles.len(),
            sections: section_infos,
        });
        tiles
    } else {
        let key_indices = select_even_spread(unique_frames.len(), max_keys);
        let key_indices = if key_indices.is_empty() { vec![0] } else { key_indices };
        key_indices
            .iter()
            .filter_map(|i| unique_frames.get(*i).cloned())
            .collect()
    };

    let mut keyframes_rel: Vec<String> = Vec::new();
    let mut keyframe_paths: Vec<PathBuf> = Vec::new();
    let mut keyframe_bytes: u64 = 0;
    let ext = if opts.keyframe_jpeg { "jpg" } else { "png" };
    for (ordinal, frame) in key_frame_refs.iter().enumerate() {
        if opts.save_keyframes {
            let rel = format!("keyframes/keyframe-{ordinal:03}.{ext}");
            let path = folder.join(&rel);
            keyframe_bytes += save_frame_file(frame, &path, opts.keyframe_jpeg)?;
            keyframes_rel.push(rel);
            keyframe_paths.push(path);
        } else {
            keyframes_rel.push(format!("memory:keyframe-{ordinal:03}"));
        }
    }

    // 3. Contact sheet.
    let sheet_info = save_contact_sheet(
        &key_frame_refs,
        &folder.join("contact-sheet.png"),
        "contact-sheet.png",
        opts.contact_sheet_columns,
        opts.contact_sheet_thumb_width,
    )?;

    // 4. Animated WebP bursts: around flagged markers, or one auto burst of all keyframes.
    let mut bursts_rel = Vec::new();
    let mut burst_artifacts = Vec::new();
    let mut manifest_markers: Vec<MarkerManifest> = Vec::new();
    let mut burst_bytes = 0u64;
    let mut marker_burst_frame_count = 0usize;
    let burst_delay = (1000.0 / (opts.burst_fps.max(1) as f64)).round().max(1.0) as u32;

    let burst_specs: Vec<(f64, String, Vec<Frame>)> = if opts.markers.is_empty() {
        vec![(
            timestamp_for(opts, 0),
            "Auto-detected keyframe burst".to_string(),
            key_frame_refs.clone(),
        )]
    } else {
        opts.markers
            .iter()
            .enumerate()
            .map(|(idx, marker)| {
                // Gather unique frames near the marker timestamp (window of +/- 1s), fallback to all keyframes.
                let marker_ts = marker.timestamp_ms.max(0.0);
                let mut near: Vec<(usize, f64)> = unique_orig_idx
                    .iter()
                    .enumerate()
                    .map(|(u_idx, orig)| {
                        let ts = timestamp_for(opts, *orig);
                        (u_idx, (ts - marker_ts).abs())
                    })
                    .filter(|(_, delta)| *delta <= 900.0)
                    .collect();
                near.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
                near.truncate(8);
                let mut chosen: Vec<usize> = near.into_iter().map(|(i, _)| i).collect();
                chosen.sort_unstable();
                if chosen.is_empty() {
                    chosen = (0..unique_frames.len()).collect();
                }
                let burst_frames = chosen.into_iter().map(|i| unique_frames[i].clone()).collect();
                let label = if marker.label.trim().is_empty() {
                    format!("Flagged moment {}", idx + 1)
                } else {
                    marker.label.clone()
                };
                (marker_ts, label, burst_frames)
            })
            .collect()
    };

    for (idx, (ts, label, burst_frames)) in burst_specs.into_iter().enumerate() {
        if burst_frames.is_empty() {
            continue;
        }
        let ordinal = idx + 1;
        let rel = format!("bursts/burst-{ordinal:02}.webp");
        let path = folder.join(&rel);
        let info = write_animated_webp(&path, &burst_frames, burst_delay, 0, opts.webp_quality)?;
        burst_bytes += info.bytes;
        marker_burst_frame_count += info.frame_count;
        bursts_rel.push(rel.clone());
        burst_artifacts.push(BurstArtifact {
            index: ordinal as u32,
            timestamp_ms: ts,
            label: label.clone(),
            file: rel.clone(),
            frame_count: info.frame_count,
        });
        manifest_markers.push(MarkerManifest {
            index: ordinal as u32,
            timestamp_ms: ts,
            label,
            frames: vec![rel],
        });
    }

    // 5. Manifest + extraction blocks.
    let now = chrono::Local::now();
    let session_id = opts
        .session_id
        .clone()
        .unwrap_or_else(|| format!("vf-{}-{}", format_local_timestamp(now), slugify_target(Some(&opts.target_url))));
    let created_at = now.to_rfc3339();
    let mut manifest = Manifest::new(session_id, created_at, opts.fps.max(0.001), opts.preset);
    manifest.target_url = opts.target_url.clone();
    manifest.viewport_tag = opts.viewport_tag.clone();
    manifest.duration_ms = if opts.duration_ms > 0.0 {
        opts.duration_ms
    } else if opts.fps > 0.0 {
        (frames.len() as f64 - 1.0).max(0.0) * 1000.0 / opts.fps
    } else {
        frames.len() as f64 * 250.0
    };
    manifest.files = ManifestFiles {
        mp4: None,
        contact_sheet: Some(sheet_info.file.clone()),
        keyframes: keyframes_rel.clone(),
        markers: manifest_markers,
        bursts: bursts_rel.clone(),
        ocr: Vec::new(),
        ui_trees: Vec::new(),
        prompt_json: Some("prompt.json".into()),
        prompt_markdown: Some("prompt.md".into()),
        scroll: files_scroll,
    };
    manifest.metrics = ManifestMetrics {
        raw_webm_bytes: 0,
        mp4_bytes: 0,
        keyframe_count: keyframes_rel.len(),
        marker_burst_frame_count,
        raw_frame_bytes,
        keyframe_bytes,
        burst_bytes,
        contact_sheet_bytes: sheet_info.bytes,
        captured_frames: frames.len() as u64,
        deduped_frames: dedup.dropped.len() as u64,
    };
    manifest.bursts = burst_artifacts;
    manifest.scroll = scroll_block;

    if let Some(ocr) = &opts.ocr {
        manifest.ocr = Some(ocr.clone());
        let rel = "ocr.json".to_string();
        std::fs::write(folder.join(&rel), serde_json::to_string_pretty(ocr)?)?;
        manifest.files.ocr.push(rel);
    }
    if let Some(tree) = &opts.ui_tree {
        manifest.ui_tree = Some(tree.clone());
        let rel = "ui-tree.json".to_string();
        std::fs::write(folder.join(&rel), serde_json::to_string_pretty(tree)?)?;
        manifest.files.ui_trees.push(rel);
    }
    manifest.set_live_payloads(opts.port);

    let folder_str = folder.to_string_lossy().to_string();
    let markdown = build_markdown_brief(&manifest, &folder_str);
    let prompt_json_path = folder.join("prompt.json");
    let prompt_md_path = folder.join("prompt.md");
    std::fs::write(&prompt_md_path, &markdown)?;
    let payload = build_prompt_payload(&manifest, &folder_str);
    std::fs::write(&prompt_json_path, serde_json::to_string_pretty(&payload)?)?;
    let manifest_path = manifest.write_to(&folder)?;

    // Keep title helper referenced for downstream display.
    let _title = human_title_for_target(if opts.target_url.is_empty() { None } else { Some(&opts.target_url) });

    Ok(PackResult {
        folder: folder_str.clone(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        contact_sheet: sheet_info,
        keyframes: keyframe_paths.iter().map(|p| p.to_string_lossy().to_string()).collect(),
        bursts: bursts_rel
            .iter()
            .map(|b| folder.join(b).to_string_lossy().to_string())
            .collect(),
        prompt_markdown: prompt_md_path.to_string_lossy().to_string(),
        prompt_json: prompt_json_path.to_string_lossy().to_string(),
        manifest,
    })
}

/// Small helper used by smoke gates to confirm two frames differ.
pub fn visual_delta(frames: &[Frame]) -> Vec<f64> {
    frames
        .windows(2)
        .map(|w| frame_difference(&w[0], &w[1]))
        .collect()
}
