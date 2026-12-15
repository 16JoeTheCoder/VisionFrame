//! Scroll-aware capture: detects vertical scrolling between consecutive frames, stitches the
//! stitched page from non-overlapping new strips, and slices it into non-overlapping tiles so
//! every part of the page is covered once (start to finish) without duplicate sections.

use crate::diff::frame_similarity;
use vf_core::Frame;

#[derive(Clone, Debug)]
pub struct ScrollSection {
    pub stitched: Frame,
    /// Original frame indices that contributed unique pixels to this stitched canvas.
    pub source_frames: Vec<usize>,
}

#[derive(Clone, Copy, Debug)]
pub struct ScrollTile {
    pub section: usize,
    pub y0: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Default)]
pub struct ScrollAnalysis {
    pub detected: bool,
    pub total_scroll_px: u32,
    pub overlap_px: u32,
    pub source_frames: usize,
    pub sections: Vec<ScrollSection>,
    /// Per-consecutive-frame vertical shift in pixels (positive = scrolled down / content moved up).
    pub shifts: Vec<Option<i32>>,
}

fn luma(rgba: &[u8], idx: usize) -> f32 {
    let r = rgba[idx] as f32;
    let g = rgba[idx + 1] as f32;
    let b = rgba[idx + 2] as f32;
    (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
}

/// Crop rows `[y0, y1)` from a frame.
pub fn crop_rows(frame: &Frame, y0: u32, y1: u32) -> Frame {
    let y0 = y0.min(frame.height);
    let y1 = y1.min(frame.height).max(y0);
    let h = y1 - y0;
    let row_bytes = frame.width as usize * 4;
    let start = y0 as usize * row_bytes;
    let end = start + h as usize * row_bytes;
    Frame {
        width: frame.width,
        height: h,
        rgba: frame.rgba[start..end.min(frame.rgba.len())].to_vec(),
    }
}

/// Row-average luminance profile (length = frame height, values 0..1).
fn row_profile(frame: &Frame) -> Vec<f32> {
    let step_x = (frame.width / 96).max(1);
    let w = frame.width;
    let mut profile = Vec::with_capacity(frame.height as usize);
    for y in 0..frame.height {
        let row_start = (y * w * 4) as usize;
        let mut sum = 0.0f32;
        let mut count = 0u32;
        let mut x = 0;
        while x < w {
            let i = row_start + (x * 4) as usize;
            if i + 2 < frame.rgba.len() {
                sum += luma(&frame.rgba, i);
                count += 1;
            }
            x += step_x;
        }
        profile.push(if count > 0 { sum / count as f32 } else { 0.0 });
    }
    profile
}

fn profile_score(prev: &[f32], cur: &[f32], dy: i32, top: i32, bottom: i32, min_overlap: i32) -> Option<f32> {
    let h = cur.len() as i32;
    let y0 = top.max(top - dy);
    let y1 = bottom.min(bottom - dy).min(h - dy.max(0)).min(h);
    if y1 - y0 < min_overlap {
        return None;
    }
    let step = ((y1 - y0) / 72).max(1) as usize;
    let mut sum = 0.0f32;
    let mut count = 0u32;
    let mut y = y0;
    while y < y1 {
        let py = y + dy;
        if py < 0 || py >= h {
            return None;
        }
        sum += (cur[y as usize] - prev[py as usize]).abs();
        count += 1;
        y += step as i32;
    }
    if count == 0 { None } else { Some(sum / count as f32) }
}

/// 2D-sampled validation of a candidate shift, comparing cur[y, x] with prev[y + dy, x].
fn sample_mad_2d(prev: &Frame, cur: &Frame, dy: i32, top: i32, bottom: i32) -> Option<f32> {
    if prev.width != cur.width || prev.height != cur.height {
        return None;
    }
    let h = cur.height as i32;
    let y0 = top.max(top - dy).max((-dy).max(0));
    let y1 = bottom.min(bottom - dy).min(h - dy.max(0)).min(h);
    if y1 - y0 < 16 {
        return None;
    }
    let step_y = ((y1 - y0) / 40).max(1);
    let step_x = (cur.width / 48).max(1);
    let mut sum = 0.0f64;
    let mut count = 0u64;
    let mut y = y0;
    while y < y1 {
        let py = y + dy;
        if py < 0 || py >= h {
            return None;
        }
        let row_cur = (y as u32 * cur.width * 4) as usize;
        let row_prev = (py as u32 * prev.width * 4) as usize;
        let mut x = 0u32;
        while x < cur.width {
            let ic = row_cur + (x * 4) as usize;
            let ip = row_prev + (x * 4) as usize;
            if ic + 2 < cur.rgba.len() && ip + 2 < prev.rgba.len() {
                let dc = luma(&cur.rgba, ic);
                let dp = luma(&prev.rgba, ip);
                sum += (dc - dp).abs() as f64;
                count += 1;
            }
            x += step_x;
        }
        y += step_y;
    }
    if count == 0 {
        None
    } else {
        Some((sum / count as f64) as f32)
    }
}

/// Estimate vertical scroll shift between two frames.
/// Positive result = content moved up by `dy` pixels (user scrolled down).
/// Returns `None` when the frames do not look like a vertical scroll.
pub fn estimate_scroll_shift(prev: &Frame, cur: &Frame) -> Option<i32> {
    if prev.width != cur.width || prev.height != cur.height || cur.height < 64 || cur.width < 64 {
        return None;
    }
    let h = cur.height as i32;
    let top = ((h as f32) * 0.10) as i32;
    let bottom = ((h as f32) * 0.90) as i32;
    let band = bottom - top;
    let min_overlap = (band / 4).max(16);
    let max_shift = (band - min_overlap).max(0);

    let prev_prof = row_profile(prev);
    let cur_prof = row_profile(cur);

    // Reject nearly uniform frames where correlation is meaningless.
    let mean = cur_prof.iter().sum::<f32>() / cur_prof.len().max(1) as f32;
    let variance = cur_prof.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / cur_prof.len().max(1) as f32;
    if variance < 0.0002 {
        return None;
    }

    let zero_score = profile_score(&prev_prof, &cur_prof, 0, top, bottom, min_overlap)?;
    let mut best_dy = 0i32;
    let mut best_score = f32::MAX;
    let coarse_step = 3;
    let mut dy = -max_shift;
    while dy <= max_shift {
        if let Some(score) = profile_score(&prev_prof, &cur_prof, dy, top, bottom, min_overlap) {
            if score < best_score {
                best_score = score;
                best_dy = dy;
            }
        }
        dy += coarse_step;
    }
    // Refine around the coarse best at 1px resolution.
    let coarse_best = best_dy;
    for candidate in (coarse_best - coarse_step)..=(coarse_best + coarse_step) {
        if candidate.abs() > max_shift {
            continue;
        }
        if let Some(score) = profile_score(&prev_prof, &cur_prof, candidate, top, bottom, min_overlap) {
            if score < best_score {
                best_score = score;
                best_dy = candidate;
            }
        }
    }

    if best_dy.abs() <= 2 {
        return None;
    }
    if best_score > 0.025 {
        return None;
    }
    if zero_score - best_score < 0.003 {
        return None;
    }
    let mad2d = sample_mad_2d(prev, cur, best_dy, top, bottom)?;
    if mad2d > 0.055 {
        return None;
    }
    // Compare against zero-shift 2D too so small shifts on busy pages still register.
    if let Some(zero_2d) = sample_mad_2d(prev, cur, 0, top, bottom) {
        if zero_2d - mad2d < 0.003 {
            return None;
        }
    }
    Some(best_dy)
}

fn append_rows(canvas: &mut Frame, strip: &Frame) {
    if canvas.width != strip.width || strip.height == 0 {
        return;
    }
    canvas.height += strip.height;
    canvas.rgba.extend_from_slice(&strip.rgba);
}

/// Analyze a frame sequence for scrolling. Produces stitched page section(s) with overlapping
/// rows removed, plus the per-pair shift estimates.
pub fn analyze_frames(frames: &[Frame]) -> ScrollAnalysis {
    let mut analysis = ScrollAnalysis {
        source_frames: frames.len(),
        ..Default::default()
    };
    if frames.len() < 2 {
        analysis.shifts = vec![];
        return analysis;
    }

    let mut sections: Vec<ScrollSection> = Vec::new();
    let mut current = ScrollSection {
        stitched: frames[0].clone(),
        source_frames: vec![0],
    };
    let mut total_scroll = 0u32;
    let mut overlap_total = 0u32;

    for i in 1..frames.len() {
        let prev = &frames[i - 1];
        let cur = &frames[i];
        let shift = estimate_scroll_shift(prev, cur);
        analysis.shifts.push(shift);
        match shift {
            Some(dy) if dy > 2 => {
                let h = cur.height;
                let delta = dy as u32;
                let overlap = h.saturating_sub(delta);
                if overlap >= h / 5 && current.stitched.width == cur.width && current.stitched.height >= h {
                    let strip = crop_rows(cur, h - delta, h);
                    append_rows(&mut current.stitched, &strip);
                    current.source_frames.push(i);
                    total_scroll += delta;
                    overlap_total += overlap;
                } else {
                    sections.push(std::mem::replace(
                        &mut current,
                        ScrollSection {
                            stitched: cur.clone(),
                            source_frames: vec![i],
                        },
                    ));
                }
            }
            Some(dy) if dy < -2 => {
                // Upward scroll (or scroll-back): preserve as a new section rather than duplicating.
                sections.push(std::mem::replace(
                    &mut current,
                    ScrollSection {
                        stitched: cur.clone(),
                        source_frames: vec![i],
                    },
                ));
            }
            _ => {
                // No vertical scroll: skip duplicates, otherwise start a new content section.
                let prev = &frames[i - 1];
                if frame_similarity(prev, cur) >= 0.998 {
                    continue;
                }
                sections.push(std::mem::replace(
                    &mut current,
                    ScrollSection {
                        stitched: cur.clone(),
                        source_frames: vec![i],
                    },
                ));
            }
        }
    }
    sections.push(current);

    let threshold = (frames[0].height / 20).max(16);
    let detected = total_scroll >= threshold && sections.iter().any(|s| s.stitched.height > frames[0].height);
    analysis.total_scroll_px = total_scroll;
    analysis.overlap_px = overlap_total;
    if detected {
        analysis.detected = true;
        analysis.sections = sections;
    }
    analysis
}

impl ScrollAnalysis {
    pub fn stitched_height_px(&self) -> u32 {
        self.sections.iter().map(|s| s.stitched.height).sum()
    }

    /// Plan non-overlapping tiles covering every stitched section exactly once, start to finish.
    pub fn plan_tiles(&self, max_tiles: usize) -> Vec<ScrollTile> {
        if !self.detected || self.sections.is_empty() {
            return Vec::new();
        }
        let max_tiles = max_tiles.max(1);
        let total_h = self.stitched_height_px().max(1);
        let ideal = ((total_h as f32) / max_tiles as f32).ceil().max(1.0) as u32;
        let mut tiles = Vec::new();
        for (section_idx, section) in self.sections.iter().enumerate() {
            let h = section.stitched.height;
            let n = ((h as f32) / ideal as f32).round().max(1.0) as u32;
            let tile_h = ((h as f32) / n as f32).ceil().max(1.0) as u32;
            let mut y = 0u32;
            while y < h {
                let y1 = (y + tile_h).min(h);
                tiles.push(ScrollTile {
                    section: section_idx,
                    y0: y,
                    height: y1 - y,
                });
                y = y1;
            }
        }
        tiles
    }

    /// Materialize the non-overlapping tile images.
    pub fn tiles(&self, max_tiles: usize) -> Vec<Frame> {
        self.plan_tiles(max_tiles)
            .into_iter()
            .filter_map(|tile| {
                let section = self.sections.get(tile.section)?;
                Some(crop_rows(&section.stitched, tile.y0, tile.y0 + tile.height))
            })
            .collect()
    }
}
