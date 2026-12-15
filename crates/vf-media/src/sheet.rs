//! Contact-sheet grid tiling using the `image` crate.

use anyhow::{anyhow, Result};
use std::path::Path;
use vf_core::Frame;

const GAP: u32 = 8;
const MARGIN: u32 = 12;

fn resize_frame(frame: &Frame, width: u32, height: u32) -> Result<Frame> {
    let img = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
        .ok_or_else(|| anyhow!("frame buffer size mismatch"))?;
    let resized = image::imageops::resize(&img, width, height, image::imageops::FilterType::Triangle);
    Ok(Frame {
        width,
        height,
        rgba: resized.into_raw(),
    })
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSheetInfo {
    pub file: String,
    pub width: u32,
    pub height: u32,
    pub columns: u32,
    pub rows: u32,
    pub thumb_width: u32,
    pub thumb_height: u32,
    pub frame_count: usize,
    pub bytes: u64,
}

/// Tile frames into a single PNG contact sheet on a dark neutral background.
pub fn build_contact_sheet(
    frames: &[Frame],
    columns: u32,
    thumb_width: u32,
    border: bool,
) -> Result<Frame> {
    if frames.is_empty() {
        return Err(anyhow!("contact sheet requires at least one frame"));
    }
    let cols = columns.max(1);
    let first = &frames[0];
    let aspect = if first.width == 0 { 9.0 / 16.0 } else { first.height as f32 / first.width as f32 };
    let tw = thumb_width.max(64);
    let th = ((tw as f32 * aspect).round() as u32).max(32);
    let rows = (frames.len() as u32 + cols - 1) / cols;
    let width = MARGIN * 2 + cols * tw + (cols.saturating_sub(1)) * GAP;
    let height = MARGIN * 2 + rows * th + (rows.saturating_sub(1)) * GAP;

    let mut canvas = vec![0u8; (width * height * 4) as usize];
    // Dark slate background
    for px in canvas.chunks_exact_mut(4) {
        px[0] = 18;
        px[1] = 20;
        px[2] = 24;
        px[3] = 255;
    }

    for (idx, frame) in frames.iter().enumerate() {
        let col = idx as u32 % cols;
        let row = idx as u32 / cols;
        let ox = MARGIN + col * (tw + GAP);
        let oy = MARGIN + row * (th + GAP);
        let thumb = resize_frame(frame, tw, th)?;
        for y in 0..th {
            for x in 0..tw {
                let src = ((y * tw + x) * 4) as usize;
                let dst = (((oy + y) * width + (ox + x)) * 4) as usize;
                let edge = border && (x == 0 || y == 0 || x == tw - 1 || y == th - 1);
                if edge {
                    canvas[dst] = 64;
                    canvas[dst + 1] = 72;
                    canvas[dst + 2] = 86;
                    canvas[dst + 3] = 255;
                } else {
                    canvas[dst..dst + 4].copy_from_slice(&thumb.rgba[src..src + 4]);
                }
            }
        }
    }

    Ok(Frame {
        width,
        height,
        rgba: canvas,
    })
}

/// Save a contact sheet PNG and return its metadata.
pub fn save_contact_sheet(
    frames: &[Frame],
    path: &Path,
    relative_name: &str,
    columns: u32,
    thumb_width: u32,
) -> Result<ContactSheetInfo> {
    let sheet = build_contact_sheet(frames, columns, thumb_width, true)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let img = image::RgbaImage::from_raw(sheet.width, sheet.height, sheet.rgba.clone())
        .ok_or_else(|| anyhow!("contact sheet buffer mismatch"))?;
    img.save(path)?;
    let cols = columns.max(1);
    let rows = (frames.len() as u32 + cols - 1) / cols;
    let aspect = if frames[0].width == 0 { 9.0 / 16.0 } else { frames[0].height as f32 / frames[0].width as f32 };
    let tw = thumb_width.max(64);
    let th = ((tw as f32 * aspect).round() as u32).max(32);
    Ok(ContactSheetInfo {
        file: relative_name.to_string(),
        width: sheet.width,
        height: sheet.height,
        columns: cols,
        rows,
        thumb_width: tw,
        thumb_height: th,
        frame_count: frames.len(),
        bytes: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
    })
}
