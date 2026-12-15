//! Pure-Rust visual processing: frame diffing, keyframe selection, animated WebP bursts,
//! contact sheets and pack orchestration.

pub mod diff;
pub mod pack;
pub mod scroll;
pub mod sheet;
pub mod webp;

pub use diff::{
    average_hash, deduplicate, frame_difference, frame_similarity, hash_distance, is_duplicate,
    mean_pixel_difference, select_even_spread, select_keyframes, DedupResult, KeyframeSelection,
};
pub use scroll::{
    analyze_frames, crop_rows, estimate_scroll_shift, ScrollAnalysis, ScrollSection, ScrollTile,
};
pub use pack::{pack_frames, visual_delta, MarkerInput, PackOptions, PackResult};
pub use sheet::{build_contact_sheet, save_contact_sheet, ContactSheetInfo};
pub use webp::{
    encode_animated_webp, encode_webp_static, write_animated_webp, WebpBurstInfo,
};
