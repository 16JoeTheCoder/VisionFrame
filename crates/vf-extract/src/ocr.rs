//! Lazy pure-Rust OCR using `ocrs` + `rten`.
//! Model weights are downloaded on first use into `dirs::data_local_dir()/visionframe/models`.

use anyhow::{anyhow, Context, Result};
use ocrs::{ImageSource, OcrEngine, OcrEngineParams, TextItem};
use std::path::{Path, PathBuf};
use std::time::Duration;
use vf_core::{Frame, OcrBlock, OcrFrame, OcrLine};

pub const DETECTION_MODEL: &str = "text-detection.onnx";
pub const RECOGNITION_MODEL: &str = "text-recognition.onnx";
pub const DETECTION_URL: &str =
    "https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx";
pub const RECOGNITION_URL: &str =
    "https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx";

/// `<data_local_dir>/visionframe/models` (e.g. `%LOCALAPPDATA%\visionframe\models` on Windows,
/// `~/.local/share/visionframe/models` on Linux).
pub fn models_dir() -> PathBuf {
    dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("visionframe")
        .join("models")
}

pub fn model_paths_in(dir: &Path) -> (PathBuf, PathBuf) {
    (dir.join(DETECTION_MODEL), dir.join(RECOGNITION_MODEL))
}

/// True when both lazy model files are already present on disk.
pub fn models_downloaded() -> bool {
    models_downloaded_in(&models_dir())
}

pub fn models_downloaded_in(dir: &Path) -> bool {
    let (det, rec) = model_paths_in(dir);
    det.is_file()
        && rec.is_file()
        && std::fs::metadata(&det).map(|m| m.len() > 1024).unwrap_or(false)
        && std::fs::metadata(&rec).map(|m| m.len() > 1024).unwrap_or(false)
}

fn download_if_missing(dir: &Path, name: &str, url: &str) -> Result<PathBuf> {
    let path = dir.join(name);
    if path.is_file() && std::fs::metadata(&path).map(|m| m.len() > 1024).unwrap_or(false) {
        return Ok(path);
    }
    let tmp = dir.join(format!("{name}.part"));
    let _ = std::fs::remove_file(&tmp);
    let mut response = ureq::get(url)
        .config()
        .timeout_global(Some(Duration::from_secs(600)))
        .build()
        .call()
        .with_context(|| format!("failed to download OCR model {url}"))?;
    let bytes = response
        .body_mut()
        .read_to_vec()
        .with_context(|| format!("failed to read OCR model body from {url}"))?;
    if bytes.len() < 10_000 {
        return Err(anyhow!(
            "OCR model download from {url} returned suspiciously small body ({} bytes)",
            bytes.len()
        ));
    }
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Lazily ensure both OCR model weights exist in `dir`, downloading only missing files.
pub fn ensure_models_in(dir: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(dir).with_context(|| format!("failed to create {}", dir.display()))?;
    download_if_missing(dir, DETECTION_MODEL, DETECTION_URL)?;
    download_if_missing(dir, RECOGNITION_MODEL, RECOGNITION_URL)?;
    Ok(dir.to_path_buf())
}

/// Lazily ensure both OCR model weights exist in the default models directory.
pub fn ensure_models() -> Result<PathBuf> {
    let dir = models_dir();
    ensure_models_in(&dir)
}

/// Lazy OCR engine: construction is cheap, models are downloaded and loaded on first recognition.
pub struct LazyOcr {
    model_dir: PathBuf,
    engine: Option<OcrEngine>,
}

impl Default for LazyOcr {
    fn default() -> Self {
        Self::new()
    }
}

impl LazyOcr {
    pub fn new() -> Self {
        Self::with_model_dir(models_dir())
    }

    pub fn with_model_dir(model_dir: PathBuf) -> Self {
        Self {
            model_dir,
            engine: None,
        }
    }

    pub fn is_loaded(&self) -> bool {
        self.engine.is_some()
    }

    pub fn model_dir(&self) -> &Path {
        &self.model_dir
    }

    pub fn ensure_engine(&mut self) -> Result<&OcrEngine> {
        if self.engine.is_none() {
            let dir = ensure_models_in(&self.model_dir)?;
            let (det_path, rec_path) = model_paths_in(&dir);
            let detection_model = rten::Model::load_file(&det_path)
                .with_context(|| format!("failed to load OCR detection model {}", det_path.display()))?;
            let recognition_model = rten::Model::load_file(&rec_path)
                .with_context(|| format!("failed to load OCR recognition model {}", rec_path.display()))?;
            let engine = OcrEngine::new(OcrEngineParams {
                detection_model: Some(detection_model),
                recognition_model: Some(recognition_model),
                ..Default::default()
            })
            .map_err(|e| anyhow!("failed to initialize ocrs engine: {e}"))?;
            self.engine = Some(engine);
        }
        Ok(self.engine.as_ref().expect("engine initialized"))
    }

    /// Recognize text lines in a single RGBA frame.
    pub fn recognize(&mut self, frame: &Frame, frame_name: &str) -> Result<OcrFrame> {
        let engine = self.ensure_engine()?;
        if frame.width == 0 || frame.height == 0 {
            return Err(anyhow!("cannot OCR empty frame"));
        }
        let mut rgb = Vec::with_capacity((frame.width * frame.height * 3) as usize);
        for px in frame.rgba.chunks_exact(4) {
            rgb.extend_from_slice(&px[..3]);
        }
        let source = ImageSource::from_bytes(&rgb, (frame.width, frame.height))
            .map_err(|e| anyhow!("invalid OCR input image: {e}"))?;
        let input = engine
            .prepare_input(source)
            .map_err(|e| anyhow!("OCR prepare_input failed: {e}"))?;
        let words = engine
            .detect_words(&input)
            .map_err(|e| anyhow!("OCR detect_words failed: {e}"))?;
        let lines = engine.find_text_lines(&input, &words);
        let recognized = engine
            .recognize_text(&input, &lines)
            .map_err(|e| anyhow!("OCR recognize_text failed: {e}"))?;

        let mut out_lines = Vec::new();
        for line in recognized.into_iter().flatten() {
            let text = line.to_string();
            if text.trim().is_empty() {
                continue;
            }
            let rect = line.bounding_rect();
            let bbox = [
                rect.left(),
                rect.top(),
                rect.right() - rect.left(),
                rect.bottom() - rect.top(),
            ];
            out_lines.push(OcrLine {
                text,
                confidence: 1.0,
                bbox,
            });
        }
        let text = out_lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(OcrFrame {
            frame: frame_name.to_string(),
            width: frame.width,
            height: frame.height,
            text,
            lines: out_lines,
            source: "ocrs+rten".into(),
        })
    }
}

/// Run lazy OCR over a list of named frames and produce the manifest OCR block.
pub fn extract_ocr(frames: &[(String, Frame)]) -> Result<OcrBlock> {
    let mut engine = LazyOcr::new();
    extract_ocr_with(&mut engine, frames)
}

pub fn extract_ocr_with(engine: &mut LazyOcr, frames: &[(String, Frame)]) -> Result<OcrBlock> {
    // Initialize first so model download/load errors surface before per-frame work.
    engine.ensure_engine()?;
    let mut out = Vec::new();
    for (name, frame) in frames {
        out.push(engine.recognize(frame, name)?);
    }
    Ok(OcrBlock {
        engine: "ocrs 0.14 + rten 0.28".into(),
        generated_at: chrono::Local::now().to_rfc3339(),
        model_dir: engine.model_dir().to_string_lossy().to_string(),
        frames: out,
    })
}
