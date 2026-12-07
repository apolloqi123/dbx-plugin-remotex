//! VNC session support.

use super::*;

/// Framebuffer guard — deliberately tighter than upstream's 8192px/8.3MP
/// decoder limits (patch payloads stay < 64 MiB by construction).
pub(crate) const MAX_FRAMEBUFFER_WIDTH: u16 = 3840;

pub(crate) const MAX_FRAMEBUFFER_HEIGHT: u16 = 2160;

pub(crate) const BYTES_PER_PIXEL: usize = 4;

// —— 44-byte patch frame protocol (aligned with NyaTerm encode_frame_patch;
// documented in docs/architecture/PROTOCOL.zh-CN.md § VNC 帧补丁) ——

/// Wire format: `44-byte header | payload`, every field little-endian.
/// Documented in docs/architecture/PROTOCOL.zh-CN.md § VNC 帧补丁; the cross-side golden
/// vector is pinned in `tests::patch_frame_golden_vector_matches_frontend`
/// and mirrored in frontend/src/features/remote-desktop/lib/vncFrame.spec.ts (same hex).
pub(crate) const FRAME_HEADER_BYTES: usize = 44;

/// Wire values shared with the frontend decoder and NyaTerm's renderer.
pub(crate) const PIXEL_FORMAT_RGBA8888: u32 = 2;
/// Single patch whose payload is a zlib stream of `stride * height` RGBA bytes.
pub(crate) const PIXEL_FORMAT_RGBA_ZLIB: u32 = 5;

/// One framebuffer update ready for the `vnc/frame/{sessionId}` binary
/// channel. Validation mirrors NyaTerm's `encode_frame_patch` exactly.
pub(crate) struct FramePatch<'a> {
    pub sequence: u64,
    pub desktop_width: u32,
    pub desktop_height: u32,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub payload: &'a [u8],
}

/// Encodes `44-byte header | payload` with every network-supplied field
/// re-validated (the framebuffer itself is bounded, but each rect arrives
/// from the wire and must be checked again). Pure — unit-tested.
pub(crate) fn encode_frame_patch(patch: &FramePatch<'_>) -> Result<Vec<u8>, String> {
    validate_frame_rect(
        patch.desktop_width,
        patch.desktop_height,
        patch.x,
        patch.y,
        patch.width,
        patch.height,
        patch.stride,
        patch.payload,
    )?;
    let payload_len = u32::try_from(patch.payload.len())
        .map_err(|_| "VNC frame payload exceeds the wire limit".to_string())?;

    let mut frame = Vec::with_capacity(FRAME_HEADER_BYTES + patch.payload.len());
    frame.extend_from_slice(&patch.sequence.to_le_bytes());
    frame.extend_from_slice(&patch.desktop_width.to_le_bytes());
    frame.extend_from_slice(&patch.desktop_height.to_le_bytes());
    frame.extend_from_slice(&patch.x.to_le_bytes());
    frame.extend_from_slice(&patch.y.to_le_bytes());
    frame.extend_from_slice(&patch.width.to_le_bytes());
    frame.extend_from_slice(&patch.height.to_le_bytes());
    frame.extend_from_slice(&patch.stride.to_le_bytes());
    frame.extend_from_slice(&PIXEL_FORMAT_RGBA8888.to_le_bytes());
    frame.extend_from_slice(&payload_len.to_le_bytes());
    frame.extend_from_slice(patch.payload);
    Ok(frame)
}

/// Geometry-only validation shared by raw and compressed rects. Returns the
/// uncompressed payload size (`stride * height`); callers check payload length
/// themselves because a zlib stream is deliberately shorter.
fn validate_frame_geometry(
    desktop_width: u32,
    desktop_height: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    stride: u32,
) -> Result<usize, String> {
    if desktop_width == 0 || desktop_height == 0 {
        return Err("VNC framebuffer dimensions must be non-zero".to_string());
    }
    if width == 0 || height == 0 {
        return Err("VNC frame rectangle must be non-zero".to_string());
    }
    let right = x
        .checked_add(width)
        .ok_or_else(|| "VNC frame horizontal bounds overflow".to_string())?;
    let bottom = y
        .checked_add(height)
        .ok_or_else(|| "VNC frame vertical bounds overflow".to_string())?;
    if right > desktop_width || bottom > desktop_height {
        return Err("VNC frame rectangle exceeds framebuffer bounds".to_string());
    }
    let row_bytes = usize::try_from(width)
        .ok()
        .and_then(|width| width.checked_mul(BYTES_PER_PIXEL))
        .ok_or_else(|| "VNC frame row size overflows".to_string())?;
    let stride = usize::try_from(stride).map_err(|_| "VNC frame stride is invalid".to_string())?;
    if stride < row_bytes {
        return Err("VNC frame stride is too small".to_string());
    }
    usize::try_from(height)
        .ok()
        .and_then(|height| stride.checked_mul(height))
        .ok_or_else(|| "VNC frame payload size overflows".to_string())
}

fn validate_frame_rect(
    desktop_width: u32,
    desktop_height: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    stride: u32,
    payload: &[u8],
) -> Result<(), String> {
    let required_payload =
        validate_frame_geometry(desktop_width, desktop_height, x, y, width, height, stride)?;
    if payload.len() < required_payload {
        return Err("VNC frame payload is too small".to_string());
    }
    Ok(())
}

// —— 批量帧（batch frame）—————————————————————————————————————————————
// macOS Screen Sharing 一次刷新可解码出数百个小矩形；单矩形一条 binary 消息
// 时 IPC 通道成为瓶颈（真机实测 ~2300 rect/s 全部落进 webview 队列）。批量帧
// 把同一瞬间收到的矩形合成一条消息：format 槽位写入 PIXEL_FORMAT_BATCH，原
// payloadLen 槽位是 rectCount，随后每矩形 24 字节子头 + payload。桌面尺寸与
// sequence 对整批共用；消息数下降 1-2 个数量级，payload 字节不变。

/// Wire value of the batch marker stored in the old `format` field.
pub(crate) const PIXEL_FORMAT_BATCH: u32 = 3;
/// Sub-header per rect inside a batch frame: x, y, width, height, stride, len.
pub(crate) const BATCH_RECT_HEADER_BYTES: usize = 24;

/// One rect of a batch frame: pixel payload plus its placement.
pub(crate) struct BatchRect<'a> {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub payload: &'a [u8],
    /// `payload` is a zlib stream of `stride * height` RGBA bytes.
    pub compressed: bool,
}

/// High bit of a batch rect's payloadLength marks a zlib payload.
pub(crate) const BATCH_COMPRESSED_FLAG: u32 = 1 << 31;

/// zlib at the fastest level. Returns None when compression would not win
/// (tiny/solid tiles) so callers keep the raw payload.
pub(crate) fn zlib_compress(data: &[u8]) -> Option<Vec<u8>> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;
    if data.len() < 256 {
        return None;
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(data).ok()?;
    let compressed = encoder.finish().ok()?;
    (compressed.len() + 16 < data.len()).then_some(compressed)
}

/// Encodes one batch frame: `44-byte header | per-rect 24-byte sub-headers |
/// payloads`. Every rect is re-validated against the desktop bounds.
pub(crate) fn encode_frame_batch(
    sequence: u64,
    desktop_width: u32,
    desktop_height: u32,
    rects: &[BatchRect<'_>],
) -> Result<Vec<u8>, String> {
    if rects.is_empty() {
        return Err("VNC batch frame must contain at least one rect".to_string());
    }
    let total_payload: usize = rects
        .iter()
        .map(|rect| rect.payload.len())
        .try_fold(0usize, usize::checked_add)
        .ok_or_else(|| "VNC batch frame payload size overflows".to_string())?;
    let mut frame = Vec::with_capacity(
        FRAME_HEADER_BYTES + rects.len() * BATCH_RECT_HEADER_BYTES + total_payload,
    );
    frame.extend_from_slice(&sequence.to_le_bytes());
    frame.extend_from_slice(&desktop_width.to_le_bytes());
    frame.extend_from_slice(&desktop_height.to_le_bytes());
    frame.extend_from_slice(&0u32.to_le_bytes()); // x: batch has no single origin
    frame.extend_from_slice(&0u32.to_le_bytes()); // y
    frame.extend_from_slice(&desktop_width.to_le_bytes()); // bounding box = desktop
    frame.extend_from_slice(&desktop_height.to_le_bytes());
    frame.extend_from_slice(&0u32.to_le_bytes()); // stride: per rect
    frame.extend_from_slice(&PIXEL_FORMAT_BATCH.to_le_bytes());
    let rect_count = u32::try_from(rects.len())
        .map_err(|_| "VNC batch frame rect count exceeds the wire limit".to_string())?;
    frame.extend_from_slice(&rect_count.to_le_bytes());
    for rect in rects {
        if rect.compressed {
            // Compressed bytes are shorter than stride * height by design, but
            // the placement geometry still has to stay inside the framebuffer.
            validate_frame_geometry(
                desktop_width,
                desktop_height,
                rect.x,
                rect.y,
                rect.width,
                rect.height,
                rect.stride,
            )?;
            if rect.payload.is_empty() {
                return Err("VNC batch frame compressed rect is empty".to_string());
            }
        } else {
            validate_frame_rect(
                desktop_width,
                desktop_height,
                rect.x,
                rect.y,
                rect.width,
                rect.height,
                rect.stride,
                rect.payload,
            )?;
        }
        frame.extend_from_slice(&rect.x.to_le_bytes());
        frame.extend_from_slice(&rect.y.to_le_bytes());
        frame.extend_from_slice(&rect.width.to_le_bytes());
        frame.extend_from_slice(&rect.height.to_le_bytes());
        frame.extend_from_slice(&rect.stride.to_le_bytes());
        let payload_len = u32::try_from(rect.payload.len())
            .map_err(|_| "VNC batch frame rect payload exceeds the wire limit".to_string())?;
        let payload_len = if rect.compressed {
            payload_len | BATCH_COMPRESSED_FLAG
        } else {
            payload_len
        };
        frame.extend_from_slice(&payload_len.to_le_bytes());
        frame.extend_from_slice(rect.payload);
    }
    Ok(frame)
}

/// Server-side copy of the desktop, used to (a) composite incoming rects and
/// (b) repaint reconnecting viewers with one full-frame patch.
pub(crate) struct VncFramebuffer {
    width: u16,
    height: u16,
    rgba: Vec<u8>,
}

impl VncFramebuffer {
    pub(crate) fn matches_size(&self, width: u16, height: u16) -> bool {
        self.width == width && self.height == height
    }

    pub(crate) fn size(&self) -> (u16, u16) {
        (self.width, self.height)
    }

    pub(crate) fn rgba(&self) -> &[u8] {
        &self.rgba
    }

    pub(crate) fn new(width: u16, height: u16) -> Result<Self, String> {
        if width == 0
            || height == 0
            || width > MAX_FRAMEBUFFER_WIDTH
            || height > MAX_FRAMEBUFFER_HEIGHT
        {
            return Err(format!(
                "VNC framebuffer {width}x{height} is outside the supported range (max {MAX_FRAMEBUFFER_WIDTH}x{MAX_FRAMEBUFFER_HEIGHT})"
            ));
        }
        let len = usize::from(width)
            .checked_mul(usize::from(height))
            .and_then(|pixels| pixels.checked_mul(BYTES_PER_PIXEL))
            .ok_or_else(|| "VNC framebuffer size overflows".to_string())?;
        Ok(Self {
            width,
            height,
            rgba: vec![0; len],
        })
    }

    /// Composites one RGBA rect into the framebuffer. `pixels` must be
    /// exactly `width*4*height` bytes (tight packing, stride == width*4).
    pub(crate) fn apply_rgba(&mut self, rect: Rect, pixels: &[u8]) -> Result<(), String> {
        let right = u32::from(rect.x) + u32::from(rect.width);
        let bottom = u32::from(rect.y) + u32::from(rect.height);
        if rect.width == 0
            || rect.height == 0
            || right > u32::from(self.width)
            || bottom > u32::from(self.height)
        {
            return Err("VNC rectangle exceeds framebuffer bounds".to_string());
        }
        let row_bytes = usize::from(rect.width)
            .checked_mul(BYTES_PER_PIXEL)
            .ok_or_else(|| "VNC rectangle row size overflows".to_string())?;
        let required = row_bytes
            .checked_mul(usize::from(rect.height))
            .ok_or_else(|| "VNC rectangle payload size overflows".to_string())?;
        if pixels.len() != required {
            return Err("VNC rectangle payload length is invalid".to_string());
        }
        let framebuffer_stride = usize::from(self.width) * BYTES_PER_PIXEL;
        for row in 0..usize::from(rect.height) {
            let src_start = row * row_bytes;
            let dst_start = (usize::from(rect.y) + row) * framebuffer_stride
                + usize::from(rect.x) * BYTES_PER_PIXEL;
            self.rgba[dst_start..dst_start + row_bytes]
                .copy_from_slice(&pixels[src_start..src_start + row_bytes]);
        }
        Ok(())
    }

    /// CopyRect: copy the source rect into the destination rect and return the
    /// destination RGBA payload for the incremental patch. Overlap is handled
    /// through a temporary buffer, and both rects are re-validated against the
    /// framebuffer (server-supplied coordinates).
    pub(crate) fn copy_rect(&mut self, dst: Rect, src: Rect) -> Result<Vec<u8>, String> {
        if dst.width != src.width || dst.height != src.height {
            return Err("VNC CopyRect source and destination sizes differ".to_string());
        }
        for rect in [dst, src] {
            let right = u32::from(rect.x) + u32::from(rect.width);
            let bottom = u32::from(rect.y) + u32::from(rect.height);
            if rect.width == 0
                || rect.height == 0
                || right > u32::from(self.width)
                || bottom > u32::from(self.height)
            {
                return Err("VNC CopyRect exceeds framebuffer bounds".to_string());
            }
        }
        let row_bytes = usize::from(dst.width) * BYTES_PER_PIXEL;
        let framebuffer_stride = usize::from(self.width) * BYTES_PER_PIXEL;
        let height = usize::from(dst.height);
        let mut temp = vec![0u8; row_bytes * height];
        for row in 0..height {
            let start = (usize::from(src.y) + row) * framebuffer_stride
                + usize::from(src.x) * BYTES_PER_PIXEL;
            temp[row * row_bytes..(row + 1) * row_bytes]
                .copy_from_slice(&self.rgba[start..start + row_bytes]);
        }
        for row in 0..height {
            let start = (usize::from(dst.y) + row) * framebuffer_stride
                + usize::from(dst.x) * BYTES_PER_PIXEL;
            self.rgba[start..start + row_bytes]
                .copy_from_slice(&temp[row * row_bytes..(row + 1) * row_bytes]);
        }
        Ok(temp)
    }

    pub(crate) fn patch_bytes(
        &self,
        sequence: u64,
        rect: Rect,
        pixels: &[u8],
    ) -> Result<Vec<u8>, String> {
        encode_frame_patch(&FramePatch {
            sequence,
            desktop_width: u32::from(self.width),
            desktop_height: u32::from(self.height),
            x: u32::from(rect.x),
            y: u32::from(rect.y),
            width: u32::from(rect.width),
            height: u32::from(rect.height),
            stride: u32::from(rect.width) * 4,
            payload: pixels,
        })
    }

    pub(crate) fn full_frame_bytes(&self, sequence: u64) -> Result<Vec<u8>, String> {
        self.patch_bytes(
            sequence,
            Rect {
                x: 0,
                y: 0,
                width: self.width,
                height: self.height,
            },
            &self.rgba,
        )
    }
}
