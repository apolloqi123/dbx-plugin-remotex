//! 批量帧（batch frame）聚合器。
//!
//! macOS Screen Sharing 一次刷新可解码出数百个小矩形；单矩形一条 binary
//! 消息时 IPC 通道成为瓶颈（真机实测 ~2300 rect/s 全部落进 webview 队列）。
//! 本模块把同一 pump tick 内收到的矩形合成一条消息再发布，消息数下降 1–2 个
//! 数量级，payload 字节完全不变。线制格式见 `frame.rs` 与
//! `docs/architecture/PROTOCOL.zh-CN.md`。

use super::*;

/// 单条消息的矩形数上限：8ms 泵周期已按时间限流，这里只防病态 damage 洪峰。
const MAX_BATCH_RECTS: usize = 4096;
/// 单条消息字节上限（插件桥硬上限 64 MiB；4 MiB 让 1080p 全屏拆成 2-3 条，
/// 仍比逐瓦片下降两个数量级，并避免旧宿主 JSON/base64 回退路径的 8 MiB 风险）。
const MAX_BATCH_BYTES: usize = 4 * 1024 * 1024;
/// Leave room for the 44-byte header plus per-rect sub-headers inside the
/// advertised 4 MiB message budget.
const BATCH_OVERHEAD_RESERVE: usize = 64 * 1024;

/// Accumulates the rects decoded during one pump tick and publishes them as a
/// single batch frame.
pub(crate) struct VncFrameBatch {
    dims: (u32, u32),
    bytes: usize,
    rects: Vec<(Rect, Vec<u8>)>,
    published: usize,
}

impl VncFrameBatch {
    pub(crate) fn new() -> Self {
        Self {
            dims: (0, 0),
            bytes: 0,
            rects: Vec::new(),
            published: 0,
        }
    }

    pub(crate) fn push(
        &mut self,
        session_id: &str,
        entry: &VncSessionEntry,
        emitter: &PluginEmitter,
        dims: (u16, u16),
        rect: Rect,
        payload: &[u8],
    ) {
        // A single rect can be nearly a full desktop (CopyRect/JPEG). Split
        // it into row bands so one binary message stays within the 4 MiB
        // budget instead of silently becoming a 30 MiB frame.
        let stride = usize::from(rect.width) * 4;
        let budget = MAX_BATCH_BYTES.saturating_sub(BATCH_OVERHEAD_RESERVE);
        let rows_per_chunk = (budget / stride.max(1)).max(1);
        let total_rows = usize::from(rect.height);
        let mut row = 0;
        while row < total_rows {
            let rows = (total_rows - row).min(rows_per_chunk);
            let start = (row * stride).min(payload.len());
            let end = (start + rows * stride).min(payload.len());
            if start == end {
                break;
            }
            self.push_one(
                session_id,
                entry,
                emitter,
                dims,
                Rect {
                    x: rect.x,
                    y: rect.y + row as u16,
                    width: rect.width,
                    height: rows as u16,
                },
                &payload[start..end.min(payload.len())],
            );
            row += rows;
        }
    }

    fn push_one(
        &mut self,
        session_id: &str,
        entry: &VncSessionEntry,
        emitter: &PluginEmitter,
        dims: (u16, u16),
        rect: Rect,
        payload: &[u8],
    ) {
        let dims = (u32::from(dims.0), u32::from(dims.1));
        // Count the per-rect sub-header and the one frame header so the whole
        // message stays inside the 4 MiB budget.
        let frame_bytes = payload.len().saturating_add(BATCH_RECT_HEADER_BYTES);
        let full = self.rects.len() >= MAX_BATCH_RECTS
            || self
                .bytes
                .saturating_add(frame_bytes)
                .saturating_add(FRAME_HEADER_BYTES)
                > MAX_BATCH_BYTES
            || self.dims != dims;
        if full && !self.rects.is_empty() {
            self.flush(session_id, entry, emitter);
        }
        self.dims = dims;
        self.bytes = self.bytes.saturating_add(frame_bytes);
        self.rects.push((rect, payload.to_vec()));
    }

    pub(crate) fn flush(
        &mut self,
        session_id: &str,
        entry: &VncSessionEntry,
        emitter: &PluginEmitter,
    ) -> usize {
        if self.rects.is_empty() {
            return 0;
        }
        let mut published = 0usize;
        if !entry.batch_frames.load(Ordering::Acquire) {
            // Old webview (pre format=3): publish the same rects as single
            // patches so an upgrade with a cached frontend still paints.
            for (rect, payload) in &self.rects {
                let sequence = entry.frame_sequence.fetch_add(1, Ordering::AcqRel);
                let frame = encode_frame_patch(&FramePatch {
                    sequence,
                    desktop_width: self.dims.0,
                    desktop_height: self.dims.1,
                    x: u32::from(rect.x),
                    y: u32::from(rect.y),
                    width: u32::from(rect.width),
                    height: u32::from(rect.height),
                    stride: u32::from(rect.width) * 4,
                    payload,
                });
                match frame {
                    Ok(frame) => {
                        publish_frame(session_id, &frame, emitter);
                        published += 1;
                    }
                    Err(error) => {
                        eprintln!("[dbx-plugin-sshx] vnc single-frame encode failed: {error}")
                    }
                }
            }
            self.rects.clear();
            self.bytes = 0;
            self.published += published;
            return published;
        }
        let compressed: Vec<Option<Vec<u8>>> = self
            .rects
            .iter()
            .map(|(_, payload)| zlib_compress(payload))
            .collect();
        let rects: Vec<BatchRect<'_>> = self
            .rects
            .iter()
            .zip(compressed.iter())
            .map(|((rect, payload), saved)| {
                let (payload, compressed) = match saved {
                    Some(saved) => (saved.as_slice(), true),
                    None => (payload.as_slice(), false),
                };
                BatchRect {
                    x: u32::from(rect.x),
                    y: u32::from(rect.y),
                    width: u32::from(rect.width),
                    height: u32::from(rect.height),
                    stride: u32::from(rect.width) * 4,
                    payload,
                    compressed,
                }
            })
            .collect();
        let sequence = entry.frame_sequence.fetch_add(1, Ordering::AcqRel);
        match encode_frame_batch(sequence, self.dims.0, self.dims.1, &rects) {
            Ok(frame) => {
                publish_frame(session_id, &frame, emitter);
                published = 1;
            }
            // Visual-only: drop a batch that fails validation instead of
            // tearing down a live desktop.
            Err(error) => eprintln!("[dbx-plugin-sshx] vnc batch encode failed: {error}"),
        }
        self.rects.clear();
        self.bytes = 0;
        self.published += published;
        published
    }

    /// Messages published by this aggregator, including flushes triggered
    /// internally by `push` (replay uses it for an accurate frameCount).
    pub(crate) fn published(&self) -> usize {
        self.published
    }
}

/// Full-desktop repaint (reconnect / replay). Uses the batch path when the
/// frontend understands it — that path also compresses, so a 4K repaint is not
/// one raw 33 MiB message. Returns how many messages were published.
pub(crate) fn repaint_desktop(
    session_id: &str,
    entry: &VncSessionEntry,
    emitter: &PluginEmitter,
    desktop: &VncFramebuffer,
) -> usize {
    let (width, height) = desktop.size();
    if entry.batch_frames.load(Ordering::Acquire) {
        let mut batch = VncFrameBatch::new();
        batch.push(
            session_id,
            entry,
            emitter,
            (width, height),
            Rect {
                x: 0,
                y: 0,
                width,
                height,
            },
            desktop.rgba(),
        );
        let _ = batch.flush(session_id, entry, emitter);
        return batch.published();
    }
    let sequence = entry.frame_sequence.fetch_add(1, Ordering::AcqRel);
    match desktop.full_frame_bytes(sequence) {
        Ok(frame) => {
            publish_frame(session_id, &frame, emitter);
            1
        }
        Err(error) => {
            eprintln!("[dbx-plugin-sshx] vnc full-frame repaint failed: {error}");
            0
        }
    }
}
