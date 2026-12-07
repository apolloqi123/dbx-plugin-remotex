//! 压缩帧（format=5）回归：头部字段保持，payload 可被 zlib 还原成原始字节。
use crate::sessions::rdp::frame::compress_frame;
use crate::sessions::vnc::{FRAME_HEADER_BYTES, PIXEL_FORMAT_RGBA_ZLIB};
use flate2::read::ZlibDecoder;
use std::io::Read;

fn le32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

#[test]
fn compress_frame_marks_format_five_and_roundtrips_payload() {
    let payload: Vec<u8> = (0..1024u32).map(|value| value as u8).collect();
    let mut frame = vec![7u8; FRAME_HEADER_BYTES];
    frame[36..40].copy_from_slice(&2_u32.to_le_bytes());
    frame[40..44].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    frame.extend_from_slice(&payload);

    let out = compress_frame(frame);
    assert_eq!(le32(&out, 36), PIXEL_FORMAT_RGBA_ZLIB);
    assert_eq!(le32(&out, 40) as usize, out.len() - FRAME_HEADER_BYTES);
    // Everything before the format/length slots stays byte-identical.
    assert_eq!(&out[..36], &[7u8; 36]);

    let mut decoded = Vec::new();
    ZlibDecoder::new(&out[FRAME_HEADER_BYTES..])
        .read_to_end(&mut decoded)
        .expect("payload should inflate");
    assert_eq!(decoded, payload);
}

#[test]
fn compress_frame_leaves_header_only_frames_untouched() {
    let frame = vec![1u8; FRAME_HEADER_BYTES];
    assert_eq!(compress_frame(frame.clone()), frame);
}
