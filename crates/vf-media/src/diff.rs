//! Pixel/perceptual frame comparison, deduplication and keyframe selection.

use vf_core::{Frame, KeyframeMode};

/// Average hash (8x8 grayscale) of a frame, used as a cheap perceptual signature.
pub fn average_hash(frame: &Frame) -> u64 {
    if frame.width == 0 || frame.height == 0 {
        return 0;
    }
    let mut lum = [0u32; 64];
    for gy in 0..8u32 {
        for gx in 0..8u32 {
            let x = (gx * frame.width / 8).min(frame.width - 1);
            let y = (gy * frame.height / 8).min(frame.height - 1);
            let i = ((y * frame.width + x) * 4) as usize;
            let (r, g, b) = if i + 2 < frame.rgba.len() {
                (frame.rgba[i] as u32, frame.rgba[i + 1] as u32, frame.rgba[i + 2] as u32)
            } else {
                (0, 0, 0)
            };
            // ITU-R BT.601 luma
            lum[(gy * 8 + gx) as usize] = (77 * r + 150 * g + 29 * b) >> 8;
        }
    }
    let mean: u32 = lum.iter().sum::<u32>() / 64;
    let mut hash = 0u64;
    for (i, v) in lum.iter().enumerate() {
        if *v >= mean {
            hash |= 1u64 << i;
        }
    }
    hash
}

/// Hamming distance between two 64-bit perceptual hashes (0..=64).
pub fn hash_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Mean absolute RGB difference on a sampled grid, normalized to 0.0..=1.0.
pub fn mean_pixel_difference(a: &Frame, b: &Frame) -> f64 {
    if a.width != b.width || a.height != b.height {
        return 1.0;
    }
    if a.width == 0 || a.height == 0 {
        return 0.0;
    }
    // Sample at most ~128x72 positions for speed on 4K frames.
    let step_x = (a.width / 128).max(1);
    let step_y = (a.height / 72).max(1);
    let mut total = 0u64;
    let mut count = 0u64;
    let mut y = 0;
    while y < a.height {
        let mut x = 0;
        while x < a.width {
            let i = ((y * a.width + x) * 4) as usize;
            if i + 2 < a.rgba.len() && i + 2 < b.rgba.len() {
                for c in 0..3 {
                    total += (a.rgba[i + c] as i32 - b.rgba[i + c] as i32).unsigned_abs() as u64;
                }
                count += 3;
            }
            x += step_x;
        }
        y += step_y;
    }
    if count == 0 {
        0.0
    } else {
        total as f64 / (count as f64 * 255.0)
    }
}

/// Combined perceptual difference in 0.0..=1.0 (0 = identical).
pub fn frame_difference(a: &Frame, b: &Frame) -> f64 {
    let pixel = mean_pixel_difference(a, b);
    if a.width != b.width || a.height != b.height {
        return 1.0;
    }
    let hash = hash_distance(average_hash(a), average_hash(b)) as f64 / 64.0;
    (pixel * 0.6 + hash * 0.4).clamp(0.0, 1.0)
}

/// Similarity in 0.0..=1.0 (1 = identical).
pub fn frame_similarity(a: &Frame, b: &Frame) -> f64 {
    1.0 - frame_difference(a, b)
}

/// True when two frames are perceptually near-identical, given a similarity threshold like 0.985.
pub fn is_duplicate(a: &Frame, b: &Frame, similarity_threshold: f64) -> bool {
    frame_similarity(a, b) >= similarity_threshold
}

/// Evenly spread `max_keyframes` indices across `0..count`, always including the first and last
/// frame. This guarantees keyframes (and the contact sheet built from them) cover the entire
/// recording/timeline from start to finish.
pub fn select_even_spread(count: usize, max_keyframes: usize) -> Vec<usize> {
    if count == 0 {
        return Vec::new();
    }
    let max = max_keyframes.max(1);
    if count <= max {
        return (0..count).collect();
    }
    if max == 1 {
        return vec![0];
    }
    let last = count - 1;
    let mut indices = Vec::with_capacity(max);
    for k in 0..max {
        // Rounded uniform spacing across [0, last]; k=0 -> 0, k=max-1 -> last.
        let idx = ((k as f64) * (last as f64) / ((max - 1) as f64)).round() as usize;
        let idx = idx.min(last);
        if indices.last().copied() != Some(idx) {
            indices.push(idx);
        }
    }
    indices
}

#[derive(Clone, Debug, Default)]
pub struct DedupResult {
    /// Indices into the input slice that were kept (in order).
    pub kept: Vec<usize>,
    /// Indices that were dropped as duplicates.
    pub dropped: Vec<usize>,
}

/// Drop frames that are perceptually identical to the last kept frame.
pub fn deduplicate(frames: &[Frame], similarity_threshold: f64) -> DedupResult {
    let mut result = DedupResult::default();
    let mut last_kept: Option<&Frame> = None;
    for (idx, frame) in frames.iter().enumerate() {
        match last_kept {
            Some(prev) if is_duplicate(prev, frame, similarity_threshold) => result.dropped.push(idx),
            _ => {
                result.kept.push(idx);
                last_kept = Some(frame);
            }
        }
    }
    result
}

#[derive(Clone, Debug)]
pub struct KeyframeSelection {
    /// Indices into the input slice.
    pub indices: Vec<usize>,
    /// Difference score relative to the previous frame (or previous selected frame).
    pub scores: Vec<f64>,
}

/// Select keyframes using scene-change sensitivity, fixed FPS sampling, or max-count thinning.
pub fn select_keyframes(
    frames: &[Frame],
    mode: KeyframeMode,
    scene_sensitivity: f32,
    fixed_fps: u32,
    sample_fps: f64,
    max_keyframes: usize,
) -> KeyframeSelection {
    if frames.is_empty() {
        return KeyframeSelection {
            indices: vec![],
            scores: vec![],
        };
    }
    let max = max_keyframes.max(1);
    let mut selected: Vec<usize> = Vec::new();
    let mut scores: Vec<f64> = Vec::new();

    match mode {
        KeyframeMode::Fps => {
            let step = ((sample_fps / fixed_fps.max(1) as f64).round() as usize).max(1);
            for idx in (0..frames.len()).step_by(step) {
                selected.push(idx);
                scores.push(if idx == 0 {
                    0.0
                } else {
                    frame_difference(&frames[idx - 1], &frames[idx])
                });
            }
            if selected.last().copied() != Some(frames.len() - 1) {
                let last = frames.len() - 1;
                selected.push(last);
                scores.push(if last == 0 {
                    0.0
                } else {
                    frame_difference(&frames[last - 1], &frames[last])
                });
            }
        }
        KeyframeMode::Scene => {
            selected.push(0);
            scores.push(0.0);
            let mut last_kept = 0usize;
            let threshold = (scene_sensitivity as f64).max(0.001);
            for idx in 1..frames.len() {
                let diff = frame_difference(&frames[last_kept], &frames[idx]);
                if diff >= threshold {
                    selected.push(idx);
                    scores.push(diff);
                    last_kept = idx;
                }
            }
            let last = frames.len() - 1;
            if selected.last().copied() != Some(last) {
                selected.push(last);
                scores.push(frame_difference(&frames[last_kept], &frames[last]));
            }
        }
    }

    // Cap to max_keyframes by keeping first, last and the highest-scoring interior frames.
    if selected.len() > max {
        let first = selected[0];
        let last = *selected.last().unwrap();
        let mut interior: Vec<(usize, f64)> = selected
            .iter()
            .zip(scores.iter())
            .skip(1)
            .take(selected.len().saturating_sub(2))
            .map(|(idx, score)| (*idx, *score))
            .collect();
        interior.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let take = max.saturating_sub(2);
        interior.truncate(take);
        interior.sort_by_key(|(idx, _)| *idx);
        let mut kept_indices = vec![first];
        kept_indices.extend(interior.iter().map(|(idx, _)| *idx));
        kept_indices.push(last);
        let score_map: Vec<(usize, f64)> = selected.into_iter().zip(scores.into_iter()).collect();
        let mut new_scores = Vec::new();
        let mut deduped = Vec::new();
        for idx in kept_indices {
            if deduped.last().copied() != Some(idx) {
                deduped.push(idx);
                new_scores.push(
                    score_map
                        .iter()
                        .find(|(i, _)| *i == idx)
                        .map(|(_, s)| *s)
                        .unwrap_or(0.0),
                );
            }
        }
        selected = deduped;
        scores = new_scores;
    }

    KeyframeSelection { indices: selected, scores }
}
