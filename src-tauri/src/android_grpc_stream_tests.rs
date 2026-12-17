use super::{
    android_stream_start, android_stream_status, android_stream_stop, clamp_target_fps,
    decode_grpc_frame, decode_image_response, encode_grpc_frame, encode_image_format_request,
    encode_varint, shutdown_all_android_streams, AndroidImageFormatKind, AndroidStreamStateDto,
    FrameRateController, ImageFormatRequest,
};

fn build_mock_image_response_proto(
    format: AndroidImageFormatKind,
    width: u32,
    height: u32,
    image_bytes: &[u8],
    seq: u32,
    timestamp_us: u64,
) -> Vec<u8> {
    let format_msg = encode_image_format_request(&ImageFormatRequest {
        format,
        width,
        height,
        display: 0,
    });

    let mut out = Vec::new();
    // field 1: ImageFormat submessage (wire type 2)
    encode_varint((1 << 3) | 2, &mut out);
    encode_varint(format_msg.len() as u64, &mut out);
    out.extend_from_slice(&format_msg);

    // field 4: image bytes (wire type 2)
    encode_varint((4 << 3) | 2, &mut out);
    encode_varint(image_bytes.len() as u64, &mut out);
    out.extend_from_slice(image_bytes);

    // field 5: seq (wire type 0)
    encode_varint((5 << 3) | 0, &mut out);
    encode_varint(u64::from(seq), &mut out);

    // field 6: timestampUs (wire type 0)
    encode_varint((6 << 3) | 0, &mut out);
    encode_varint(timestamp_us, &mut out);

    out
}

#[test]
fn encodes_and_decodes_grpc_framed_emulator_image_protobuf() {
    let req = ImageFormatRequest {
        format: AndroidImageFormatKind::Rgb888,
        width: 1080,
        height: 2400,
        display: 0,
    };
    let req_bytes = encode_image_format_request(&req);
    let grpc_frame = encode_grpc_frame(&req_bytes).expect("frame encode should succeed");
    let (unwrapped, consumed) = decode_grpc_frame(&grpc_frame)
        .expect("frame decode should succeed")
        .expect("complete frame should be present");
    assert_eq!(consumed, grpc_frame.len());
    assert_eq!(unwrapped, req_bytes.as_slice());

    let fake_png = b"\x89PNG\r\n\x1a\nMOCK_FRAME";
    let resp_proto = build_mock_image_response_proto(
        AndroidImageFormatKind::Png,
        720,
        1280,
        fake_png,
        14,
        987_654,
    );
    let resp_frame = encode_grpc_frame(&resp_proto).expect("resp frame encode");
    let (resp_payload, _) = decode_grpc_frame(&resp_frame)
        .expect("resp decode")
        .expect("complete resp frame");

    let decoded = decode_image_response(resp_payload).expect("protobuf decode should succeed");
    assert_eq!(decoded.format, AndroidImageFormatKind::Png);
    assert_eq!(decoded.width, 720);
    assert_eq!(decoded.height, 1280);
    assert_eq!(decoded.image_bytes, fake_png);
    assert_eq!(decoded.seq, 14);
    assert_eq!(decoded.timestamp_us, 987_654);
}

#[test]
fn clamps_target_fps_and_drops_frames_under_backpressure() {
    assert_eq!(clamp_target_fps(None), 36);
    assert_eq!(clamp_target_fps(Some(0)), 1);
    assert_eq!(clamp_target_fps(Some(120)), 36);

    let mut ctrl = FrameRateController::new(Some(36));
    assert_eq!(ctrl.target_fps(), 36);
    assert!(ctrl.should_accept_frame(1000, 0));
    // Too soon (< 27ms interval) -> dropped
    assert!(!ctrl.should_accept_frame(1005, 0));
    // Backpressure (pending >= 2) -> dropped
    assert!(!ctrl.should_accept_frame(1100, 2));
    // Next valid frame -> accepted
    assert!(ctrl.should_accept_frame(1100, 0));
    assert_eq!(ctrl.frames_delivered(), 2);
    assert_eq!(ctrl.frames_dropped(), 2);
}

#[tokio::test]
async fn falls_back_to_adb_screencap_when_grpc_port_is_unreachable_and_cleans_up() {
    // Bind and immediately drop a TCP listener to obtain an unused ephemeral port.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral port");
    let closed_port = listener.local_addr().expect("local addr").port();
    drop(listener);

    let status = android_stream_start(
        "emulator-5554".to_string(),
        Some(closed_port),
        Some(36),
        Some(720),
        Some(1280),
    )
    .await
    .expect("fallback should return Ok status");

    assert_eq!(status.state, AndroidStreamStateDto::FallbackAdb);
    assert!(status.fallback_adb_screencap);
    assert_eq!(status.target_fps, 36);

    let queried = android_stream_status("emulator-5554".to_string())
        .await
        .expect("status query");
    assert_eq!(queried.state, AndroidStreamStateDto::FallbackAdb);

    let stopped = android_stream_stop("emulator-5554".to_string())
        .await
        .expect("stop should succeed");
    assert_eq!(stopped.state, AndroidStreamStateDto::Stopped);

    shutdown_all_android_streams();
}
