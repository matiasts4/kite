//! Smart console and file byte-to-UTF-8 decoding for `kite-exec`.
//!
//! Fast path: valid UTF-8 (including zero-copy `Vec<u8>` conversion and UTF-8 BOM
//! stripping). When bytes are not valid UTF-8 and do not carry a UTF-16 BOM,
//! binary NULs are detected before optionally falling back to an active Windows
//! console/OEM/ANSI code page or an explicit `KITE_FALLBACK_ENCODING` override.

use encoding_rs::{DecoderResult, Encoding, UTF_16BE, UTF_16LE};

/// Result of smart decoding a byte slice or owned byte buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedText {
    pub text: String,
    pub invalid_sequences: usize,
    pub is_binary: bool,
}

/// Controls which legacy fallback encoding is tried when bytes are not valid UTF-8.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FallbackPreference {
    /// Detect the active Windows console/OEM/ANSI code page automatically;
    /// on non-Windows platforms, keep strict UTF-8 lossy decoding.
    Auto,
    /// Disable legacy code-page fallback and use UTF-8 lossy replacement only.
    None,
    /// Use a specific `encoding_rs` encoding as fallback.
    Encoding(&'static Encoding),
}

/// Reads `KITE_FALLBACK_ENCODING` from the environment (`<label>` or `none`).
pub fn fallback_preference_from_env() -> FallbackPreference {
    let Ok(raw) = std::env::var("KITE_FALLBACK_ENCODING") else {
        return FallbackPreference::Auto;
    };
    parse_fallback_preference(&raw)
}

/// Parses a fallback encoding preference string (`none`, `auto`, or an encoding label).
pub fn parse_fallback_preference(raw: &str) -> FallbackPreference {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        return FallbackPreference::Auto;
    }
    if trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("off")
        || trimmed.eq_ignore_ascii_case("utf-8")
        || trimmed.eq_ignore_ascii_case("utf8")
    {
        return FallbackPreference::None;
    }
    match Encoding::for_label(trimmed.as_bytes()) {
        Some(enc) if enc == encoding_rs::UTF_8 => FallbackPreference::None,
        Some(enc) => FallbackPreference::Encoding(enc),
        None => FallbackPreference::Auto,
    }
}

/// Formats a concise one-line notice when non-binary text required U+FFFD lossy replacements.
pub fn format_lossy_warning(invalid_sequences: usize) -> Option<String> {
    if invalid_sequences == 0 {
        None
    } else {
        Some(format!(
            "note: output contained {invalid_sequences} invalid byte sequence(s) replaced with U+FFFD"
        ))
    }
}

/// Trims an incomplete trailing multi-byte UTF-8 sequence when a pipe buffer was
/// truncated at an arbitrary byte cap.
pub fn trim_truncated_utf8_tail(buf: &mut Vec<u8>) {
    let len = buf.len();
    if len == 0 || buf[len - 1] < 0x80 {
        return;
    }

    let mut cont = 0usize;
    while cont < 3 && cont + 1 < len {
        let byte = buf[len - 1 - cont];
        if (byte & 0b1100_0000) == 0b1000_0000 {
            cont += 1;
        } else {
            break;
        }
    }

    if cont + 1 > len {
        return;
    }
    let lead_idx = len - 1 - cont;
    let lead = buf[lead_idx];
    let expected = match lead {
        0xC2..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF4 => 4,
        _ => return,
    };
    let actual = 1 + cont;
    if actual < expected {
        buf.truncate(lead_idx);
    }
}

/// Decodes an owned `Vec<u8>` with a zero-copy fast path for valid UTF-8.
pub fn decode_vec_smart(mut bytes: Vec<u8>, fallback: FallbackPreference) -> DecodedText {
    if let Some(decoded) = try_decode_utf16_bom(&bytes) {
        return decoded;
    }

    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        if std::str::from_utf8(&bytes[3..]).is_ok() {
            bytes.drain(..3);
            let is_binary = bytes.contains(&0);
            // SAFETY: `&bytes[3..]` was just validated as UTF-8.
            let text = unsafe { String::from_utf8_unchecked(bytes) };
            return DecodedText {
                text,
                invalid_sequences: 0,
                is_binary,
            };
        }
        return decode_non_utf8(&bytes[3..], fallback);
    }

    match String::from_utf8(bytes) {
        Ok(text) => {
            let is_binary = text.as_bytes().contains(&0);
            DecodedText {
                text,
                invalid_sequences: 0,
                is_binary,
            }
        }
        Err(err) => {
            let bytes = err.into_bytes();
            decode_non_utf8(&bytes, fallback)
        }
    }
}

/// Decodes a borrowed byte slice using smart UTF-8 / BOM / Windows code-page fallback.
pub fn decode_bytes_smart(bytes: &[u8], fallback: FallbackPreference) -> DecodedText {
    if let Some(decoded) = try_decode_utf16_bom(bytes) {
        return decoded;
    }

    let payload = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(text) = std::str::from_utf8(payload) {
        let is_binary = text.as_bytes().contains(&0);
        return DecodedText {
            text: text.to_owned(),
            invalid_sequences: 0,
            is_binary,
        };
    }

    decode_non_utf8(payload, fallback)
}

fn try_decode_utf16_bom(bytes: &[u8]) -> Option<DecodedText> {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, invalid_sequences) = decode_with_encoding(&bytes[2..], UTF_16LE);
        return Some(DecodedText {
            text,
            invalid_sequences,
            is_binary: false,
        });
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, invalid_sequences) = decode_with_encoding(&bytes[2..], UTF_16BE);
        return Some(DecodedText {
            text,
            invalid_sequences,
            is_binary: false,
        });
    }
    None
}

fn decode_non_utf8(bytes: &[u8], fallback: FallbackPreference) -> DecodedText {
    if bytes.contains(&0) {
        let (text, invalid_sequences) = decode_utf8_lossy_counted(bytes);
        return DecodedText {
            text,
            invalid_sequences,
            is_binary: true,
        };
    }

    if let Some(encoding) = resolve_fallback_encoding(fallback) {
        let (text, invalid_sequences) = decode_with_encoding(bytes, encoding);
        return DecodedText {
            text,
            invalid_sequences,
            is_binary: false,
        };
    }

    let (text, invalid_sequences) = decode_utf8_lossy_counted(bytes);
    DecodedText {
        text,
        invalid_sequences,
        is_binary: false,
    }
}

fn decode_utf8_lossy_counted(mut bytes: &[u8]) -> (String, usize) {
    let mut out = String::with_capacity(bytes.len());
    let mut invalid_sequences = 0usize;
    loop {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    // SAFETY: `valid_up_to` is guaranteed to be a valid UTF-8 prefix.
                    out.push_str(unsafe { std::str::from_utf8_unchecked(&bytes[..valid_up_to]) });
                }
                out.push('\u{FFFD}');
                invalid_sequences += 1;
                let skip = valid_up_to + err.error_len().unwrap_or(bytes.len() - valid_up_to);
                bytes = &bytes[skip..];
            }
        }
    }
    (out, invalid_sequences)
}

fn decode_with_encoding(bytes: &[u8], encoding: &'static Encoding) -> (String, usize) {
    let (cow, had_errors) = encoding.decode_without_bom_handling(bytes);
    if !had_errors {
        return (cow.into_owned(), 0);
    }

    let mut decoder = encoding.new_decoder_without_bom_handling();
    let mut out = String::with_capacity(bytes.len());
    let mut scratch = String::with_capacity(1024);
    let mut offset = 0usize;
    let mut invalid_sequences = 0usize;

    loop {
        scratch.clear();
        let (result, read) = decoder.decode_to_string_without_replacement(
            &bytes[offset..],
            &mut scratch,
            true,
        );
        out.push_str(&scratch);
        offset += read;
        match result {
            DecoderResult::InputEmpty => break,
            DecoderResult::OutputFull => continue,
            DecoderResult::Malformed(_, _) => {
                out.push('\u{FFFD}');
                invalid_sequences += 1;
            }
        }
    }

    (out, invalid_sequences)
}

fn resolve_fallback_encoding(fallback: FallbackPreference) -> Option<&'static Encoding> {
    match fallback {
        FallbackPreference::None => None,
        FallbackPreference::Encoding(enc) => Some(enc),
        FallbackPreference::Auto => detect_platform_fallback_encoding(),
    }
}

fn detect_platform_fallback_encoding() -> Option<&'static Encoding> {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetConsoleOutputCP() -> u32;
            fn GetOEMCP() -> u32;
            fn GetACP() -> u32;
        }
        unsafe {
            let console_cp = GetConsoleOutputCP();
            if let Some(enc) = code_page_to_encoding(console_cp) {
                return Some(enc);
            }
            let oem_cp = GetOEMCP();
            if let Some(enc) = code_page_to_encoding(oem_cp) {
                return Some(enc);
            }
            let acp = GetACP();
            code_page_to_encoding(acp)
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Maps a Windows console/OEM/ANSI code page identifier to an `encoding_rs::Encoding`.
pub fn code_page_to_encoding(cp: u32) -> Option<&'static Encoding> {
    match cp {
        0 | 65001 => None,
        437 | 850 | 858 | 1252 | 28591 => Some(encoding_rs::WINDOWS_1252),
        866 => Some(encoding_rs::IBM866),
        874 => Some(encoding_rs::WINDOWS_874),
        932 => Some(encoding_rs::SHIFT_JIS),
        936 => Some(encoding_rs::GBK),
        54936 => Some(encoding_rs::GB18030),
        949 => Some(encoding_rs::EUC_KR),
        950 => Some(encoding_rs::BIG5),
        1200 => Some(encoding_rs::UTF_16LE),
        1201 => Some(encoding_rs::UTF_16BE),
        1250 => Some(encoding_rs::WINDOWS_1250),
        1251 => Some(encoding_rs::WINDOWS_1251),
        1253 => Some(encoding_rs::WINDOWS_1253),
        1254 => Some(encoding_rs::WINDOWS_1254),
        1255 => Some(encoding_rs::WINDOWS_1255),
        1256 => Some(encoding_rs::WINDOWS_1256),
        1257 => Some(encoding_rs::WINDOWS_1257),
        1258 => Some(encoding_rs::WINDOWS_1258),
        20866 => Some(encoding_rs::KOI8_R),
        21866 => Some(encoding_rs::KOI8_U),
        28592 => Some(encoding_rs::ISO_8859_2),
        28593 => Some(encoding_rs::ISO_8859_3),
        28594 => Some(encoding_rs::ISO_8859_4),
        28595 => Some(encoding_rs::ISO_8859_5),
        28596 => Some(encoding_rs::ISO_8859_6),
        28597 => Some(encoding_rs::ISO_8859_7),
        28598 => Some(encoding_rs::ISO_8859_8),
        28605 => Some(encoding_rs::ISO_8859_15),
        50220..=50222 => Some(encoding_rs::ISO_2022_JP),
        51932 => Some(encoding_rs::EUC_JP),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_zero_copy_preserves_pointer_and_strips_bom() {
        let original = String::from("hello kite-exec UTF-8 ✓");
        let original_ptr = original.as_ptr();
        let bytes = original.into_bytes();
        let decoded = decode_vec_smart(bytes, FallbackPreference::Auto);
        assert_eq!(decoded.text, "hello kite-exec UTF-8 ✓");
        assert_eq!(decoded.text.as_ptr(), original_ptr);
        assert_eq!(decoded.invalid_sequences, 0);
        assert!(!decoded.is_binary);

        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice("bom-ok".as_bytes());
        let decoded_bom = decode_vec_smart(with_bom, FallbackPreference::None);
        assert_eq!(decoded_bom.text, "bom-ok");
        assert_eq!(decoded_bom.invalid_sequences, 0);
        assert!(!decoded_bom.is_binary);
    }

    #[test]
    fn utf16le_and_utf16be_bom_are_not_misclassified_as_binary() {
        let mut le_bytes = vec![0xFF, 0xFE];
        for unit in "hello\n".encode_utf16() {
            le_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let le = decode_bytes_smart(&le_bytes, FallbackPreference::None);
        assert_eq!(le.text, "hello\n");
        assert_eq!(le.invalid_sequences, 0);
        assert!(!le.is_binary);

        let mut be_bytes = vec![0xFE, 0xFF];
        for unit in "hi".encode_utf16() {
            be_bytes.extend_from_slice(&unit.to_be_bytes());
        }
        let be = decode_bytes_smart(&be_bytes, FallbackPreference::None);
        assert_eq!(be.text, "hi");
        assert_eq!(be.invalid_sequences, 0);
        assert!(!be.is_binary);
    }

    #[test]
    fn legacy_fallbacks_decode_cp1252_gbk_and_shift_jis() {
        // CP1252: "café — naïve"
        let cp1252 = b"caf\xE9 \x97 na\xEFve";
        let d_1252 = decode_bytes_smart(cp1252, FallbackPreference::Encoding(encoding_rs::WINDOWS_1252));
        assert_eq!(d_1252.text, "café — naïve");
        assert_eq!(d_1252.invalid_sequences, 0);
        assert!(!d_1252.is_binary);

        // GBK: "中文" -> D6 D0 CE C4
        let gbk = b"\xD6\xD0\xCE\xC4";
        let d_gbk = decode_bytes_smart(gbk, FallbackPreference::Encoding(encoding_rs::GBK));
        assert_eq!(d_gbk.text, "中文");
        assert_eq!(d_gbk.invalid_sequences, 0);

        // Shift_JIS: "日本語" -> 93 FA 96 7B 8C EA
        let sjis = b"\x93\xFA\x96\x7B\x8C\xEA";
        let d_sjis = decode_bytes_smart(sjis, FallbackPreference::Encoding(encoding_rs::SHIFT_JIS));
        assert_eq!(d_sjis.text, "日本語");
        assert_eq!(d_sjis.invalid_sequences, 0);
    }

    #[test]
    fn fallback_none_counts_invalid_utf8_sequences_and_formats_warning() {
        // Two separate invalid sequences separated by ASCII
        let raw = b"ok-\xFF-mid-\xFE\xFF-end";
        let decoded = decode_bytes_smart(raw, FallbackPreference::None);
        assert!(!decoded.is_binary);
        assert_eq!(decoded.invalid_sequences, 3);
        assert_eq!(decoded.text, "ok-\u{FFFD}-mid-\u{FFFD}\u{FFFD}-end");
        assert_eq!(
            format_lossy_warning(decoded.invalid_sequences).as_deref(),
            Some("note: output contained 3 invalid byte sequence(s) replaced with U+FFFD")
        );
        assert_eq!(format_lossy_warning(0), None);
    }

    #[test]
    fn binary_nul_detection_skips_legacy_fallback() {
        let bin = b"\x7FELF\x00\xFF\xFE";
        let decoded = decode_bytes_smart(bin, FallbackPreference::Encoding(encoding_rs::WINDOWS_1252));
        assert!(decoded.is_binary);
        assert_eq!(decoded.invalid_sequences, 2);
    }

    #[test]
    fn truncated_utf8_tail_trim_keeps_valid_prefix() {
        let mut buf = "hello 世界".as_bytes().to_vec();
        // Remove last byte of '界' (3-byte UTF-8) to simulate cap mid-codepoint.
        buf.pop();
        assert!(std::str::from_utf8(&buf).is_err());
        trim_truncated_utf8_tail(&mut buf);
        assert_eq!(std::str::from_utf8(&buf).unwrap(), "hello 世");

        // Legacy non-UTF-8 byte must not be stripped.
        let mut legacy = vec![b'a', 0xFF];
        trim_truncated_utf8_tail(&mut legacy);
        assert_eq!(legacy, vec![b'a', 0xFF]);
    }

    #[test]
    fn parse_fallback_preference_handles_none_and_labels() {
        assert_eq!(parse_fallback_preference("none"), FallbackPreference::None);
        assert_eq!(parse_fallback_preference("NONE"), FallbackPreference::None);
        assert_eq!(parse_fallback_preference("utf-8"), FallbackPreference::None);
        assert_eq!(
            parse_fallback_preference("gbk"),
            FallbackPreference::Encoding(encoding_rs::GBK)
        );
        assert_eq!(
            parse_fallback_preference("shift_jis"),
            FallbackPreference::Encoding(encoding_rs::SHIFT_JIS)
        );
        assert_eq!(parse_fallback_preference("auto"), FallbackPreference::Auto);
    }
}
