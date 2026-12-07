//! VNC framing helpers split out of `worker.rs` for the source line budget.

use super::*;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;

/// Decodes a Tight JPEG rect to tightly packed RGBA. The JPEG dimensions are
/// read from the header and must match the rect before any full decode, so a
/// tiny malicious JPEG cannot force a huge allocation; decode limits repeat
/// the bound as a second line of defence.
pub(crate) fn decode_jpeg_rect(rect: Rect, jpeg: &[u8]) -> Result<Vec<u8>, String> {
    if rect.width == 0
        || rect.height == 0
        || rect.width > MAX_FRAMEBUFFER_WIDTH
        || rect.height > MAX_FRAMEBUFFER_HEIGHT
    {
        return Err("VNC Tight JPEG rect is outside the supported bounds".to_string());
    }
    let expected_width = u32::from(rect.width);
    let expected_height = u32::from(rect.height);
    let dimensions =
        image::ImageReader::with_format(std::io::Cursor::new(jpeg), image::ImageFormat::Jpeg)
            .into_dimensions()
            .map_err(|error| format!("VNC Tight JPEG header is invalid: {error}"))?;
    if dimensions != (expected_width, expected_height) {
        return Err(format!(
            "VNC Tight JPEG dimensions {}x{} do not match rect {}x{}",
            dimensions.0, dimensions.1, rect.width, rect.height
        ));
    }
    let mut reader =
        image::ImageReader::with_format(std::io::Cursor::new(jpeg), image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(expected_width);
    limits.max_image_height = Some(expected_height);
    limits.max_alloc = Some(u64::from(expected_width) * u64::from(expected_height) * 8);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|error| format!("VNC Tight JPEG decode failed: {error}"))?;
    Ok(image.to_rgba8().into_raw())
}

/// Cursor pseudo-encoding → same `vnc/pointer` shape as RDP so the frontend
/// can reuse one CSS-cursor path. 0×0 means the server asked for no cursor
/// (RFC 6143 7.8.1) → `hidden`; oversized/malformed payloads fall back to the
/// default cursor instead of tearing the session down (visual-only data).
pub(crate) fn cursor_event_payload(session_id: &str, rect: Rect, pixels: &[u8]) -> Value {
    if rect.width == 0 || rect.height == 0 {
        return json!({ "sessionId": session_id, "type": "hidden" });
    }
    let expected = usize::from(rect.width) * usize::from(rect.height) * BYTES_PER_PIXEL;
    if rect.width > 256 || rect.height > 256 || expected == 0 || pixels.len() != expected {
        return json!({ "sessionId": session_id, "type": "default" });
    }
    json!({
        "sessionId": session_id,
        "type": "bitmap",
        "width": rect.width,
        "height": rect.height,
        "hotspotX": rect.x,
        "hotspotY": rect.y,
        "rgbaBase64": BASE64_STANDARD.encode(pixels),
    })
}

pub(crate) fn publish_frame(session_id: &str, frame: &[u8], emitter: &PluginEmitter) {
    if let Err(error) = emitter.binary(&format!("vnc/frame/{session_id}"), frame) {
        // Frame loss is visual-only; the engine's own I/O errors tear the
        // session down, so a failing emit only needs a log line.
        eprintln!(
            "[dbx-plugin-sshx] vnc frame publish failed: {}",
            error.message
        );
    }
}
