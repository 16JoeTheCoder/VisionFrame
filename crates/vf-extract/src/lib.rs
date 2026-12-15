//! Extraction layer: lazy pure-Rust OCR (`ocrs` + `rten`) and OS accessibility UI trees.

pub mod ocr;
pub mod ui_tree;

pub use ocr::{
    ensure_models, ensure_models_in, extract_ocr, extract_ocr_with, model_paths_in,
    models_dir, models_downloaded, models_downloaded_in, LazyOcr,
};
pub use ui_tree::{capture_ui_tree, capture_ui_tree_or_fallback, platform_source};
