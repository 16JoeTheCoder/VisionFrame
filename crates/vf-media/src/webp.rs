//! Pure-Rust animated WebP bursts built with `image-webp` VP8 frame encoding.

use anyhow::{anyhow, Context, Result};
use std::io::Write;
use std::path::Path;
use vf_core::Frame;

use image_webp::{ColorType, EncoderParams, WebPEncoder};

fn encoder_params(quality: u8) -> EncoderParams {
    let mut params = EncoderParams::default();
    if quality >= 100 {
        params.use_lossy = false;
    } else {
        params.use_lossy = true;
        params.lossy_quality = quality.clamp(1, 99);
    }
    params
}

/// Convert an RGBA frame to opaque RGB bytes for animation frame encoding.
fn rgba_to_rgb(frame: &Frame) -> Vec<u8> {
    let mut rgb = Vec::with_capacity((frame.width * frame.height * 3) as usize);
    for px in frame.rgba.chunks_exact(4) {
        rgb.extend_from_slice(&px[..3]);
    }
    rgb
}

/// Encode a single static WebP image (lossy VP8 or lossless VP8L).
pub fn encode_webp_static(frame: &Frame, quality: u8) -> Result<Vec<u8>> {
    if frame.width == 0 || frame.height == 0 {
        return Err(anyhow!("cannot encode empty frame"));
    }
    let rgb = rgba_to_rgb(frame);
    let mut out = Vec::new();
    let mut encoder = WebPEncoder::new(&mut out);
    encoder.set_params(encoder_params(quality));
    encoder
        .encode(&rgb, frame.width, frame.height, ColorType::Rgb8)
        .map_err(|e| anyhow!("webp encode failed: {e}"))?;
    Ok(out)
}

fn write_u24(out: &mut Vec<u8>, value: u32) {
    let bytes = value.to_le_bytes();
    out.extend_from_slice(&bytes[..3]);
}

fn write_chunk(out: &mut Vec<u8>, fourcc: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(fourcc);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

/// Extract the image bitstream chunk(s) from a static WebP produced by `image-webp`.
fn strip_riff_header(webp: &[u8]) -> Result<&[u8]> {
    if webp.len() < 12 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
        return Err(anyhow!("invalid static webp container"));
    }
    Ok(&webp[12..])
}

/// Build an animated WebP (RIFF/WEBP + VP8X + ANIM + ANMF frames) in memory.
/// Each frame is encoded with `image-webp` and wrapped in an ANMF chunk.
pub fn encode_animated_webp(
    frames: &[Frame],
    frame_duration_ms: u32,
    loop_count: u16,
    quality: u8,
) -> Result<Vec<u8>> {
    if frames.is_empty() {
        return Err(anyhow!("animated webp requires at least one frame"));
    }
    let width = frames[0].width;
    let height = frames[0].height;
    if width == 0 || height == 0 || width > 16384 || height > 16384 {
        return Err(anyhow!("invalid animation canvas {width}x{height}"));
    }
    let duration = frame_duration_ms.clamp(1, 0xFFFFFF);

    let mut body: Vec<u8> = Vec::new();
    body.extend_from_slice(b"WEBP");

    // VP8X chunk: animation flag (bit 1).
    let mut vp8x = Vec::with_capacity(10);
    vp8x.push(0x02u8); // animation
    vp8x.extend_from_slice(&[0, 0, 0]);
    write_u24(&mut vp8x, width - 1);
    write_u24(&mut vp8x, height - 1);
    write_chunk(&mut body, b"VP8X", &vp8x);

    // ANIM chunk: transparent background, loop count (0 = infinite).
    let mut anim = Vec::with_capacity(6);
    anim.extend_from_slice(&0u32.to_le_bytes());
    anim.extend_from_slice(&loop_count.to_le_bytes());
    write_chunk(&mut body, b"ANIM", &anim);

    for frame in frames {
        if frame.width != width || frame.height != height {
            return Err(anyhow!(
                "burst frame dimensions {}x{} do not match canvas {}x{}",
                frame.width,
                frame.height,
                width,
                height
            ));
        }
        let rgb = rgba_to_rgb(frame);
        let mut static_webp = Vec::new();
        let mut encoder = WebPEncoder::new(&mut static_webp);
        encoder.set_params(encoder_params(quality));
        // Force simple container (single VP8 chunk) for opaque RGB frames.
        encoder
            .encode(&rgb, width, height, ColorType::Rgb8)
            .with_context(|| "failed to encode burst frame")?;
        let bitstream = strip_riff_header(&static_webp)?;

        let mut anmf = Vec::with_capacity(16 + bitstream.len());
        write_u24(&mut anmf, 0); // frame x / 2
        write_u24(&mut anmf, 0); // frame y / 2
        write_u24(&mut anmf, width - 1);
        write_u24(&mut anmf, height - 1);
        write_u24(&mut anmf, duration);
        anmf.push(0x02); // do not blend (full-canvas opaque frame)
        anmf.extend_from_slice(bitstream);
        write_chunk(&mut body, b"ANMF", &anmf);
    }

    let mut out = Vec::with_capacity(body.len() + 8);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

#[derive(Clone, Debug)]
pub struct WebpBurstInfo {
    pub bytes: u64,
    pub frame_count: usize,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u32,
}

/// Encode an animated WebP burst to disk and validate the container can be parsed back.
pub fn write_animated_webp(
    path: &Path,
    frames: &[Frame],
    frame_duration_ms: u32,
    loop_count: u16,
    quality: u8,
) -> Result<WebpBurstInfo> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let data = encode_animated_webp(frames, frame_duration_ms, loop_count, quality)?;
    // Validate with image-webp's decoder.
    let decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&data))
        .map_err(|e| anyhow!("produced WebP failed validation: {e}"))?;
    if !decoder.is_animated() || decoder.num_frames() as usize != frames.len() {
        return Err(anyhow!(
            "animated WebP validation mismatch: animated={}, frames={} (expected {})",
            decoder.is_animated(),
            decoder.num_frames(),
            frames.len()
        ));
    }
    let mut file = std::fs::File::create(path)?;
    file.write_all(&data)?;
    Ok(WebpBurstInfo {
        bytes: data.len() as u64,
        frame_count: frames.len(),
        width: frames[0].width,
        height: frames[0].height,
        duration_ms: frames.len() as u32 * frame_duration_ms,
    })
}
