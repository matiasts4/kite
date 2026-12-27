//! ITU-T H.264 Annex-B SPS RBSP parser extracting live cropped picture dimensions.
//!
//! `scrcpy-server` emits codec metadata once at handshake; after device rotations,
//! updated dimensions arrive inside the next SPS config NAL unit.

const NAL_TYPE_SPS: u8 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct H264PictureSize {
    pub width: u32,
    pub height: u32,
}

fn is_high_profile_idc(profile_idc: u32) -> bool {
    matches!(
        profile_idc,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    )
}

struct BitReader<'a> {
    bytes: &'a [u8],
    bit_offset: usize,
}

impl<'a> BitReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            bit_offset: 0,
        }
    }

    fn read_bit(&mut self) -> Option<u32> {
        let byte_idx = self.bit_offset >> 3;
        let byte = *self.bytes.get(byte_idx)?;
        let shift = 7 - (self.bit_offset & 7);
        self.bit_offset += 1;
        Some(u32::from((byte >> shift) & 1))
    }

    fn read_bits(&mut self, count: usize) -> Option<u32> {
        if count > 32 {
            return None;
        }
        let mut val = 0u32;
        for _ in 0..count {
            val = (val << 1) | self.read_bit()?;
        }
        Some(val)
    }

    fn read_ue(&mut self) -> Option<u32> {
        let mut leading_zeros = 0usize;
        while self.read_bit()? == 0 {
            leading_zeros += 1;
            if leading_zeros > 31 {
                return None;
            }
        }
        if leading_zeros == 0 {
            return Some(0);
        }
        let suffix = self.read_bits(leading_zeros)?;
        let base = (1u64 << leading_zeros) - 1;
        u32::try_from(base + u64::from(suffix)).ok()
    }

    fn read_se(&mut self) -> Option<i32> {
        let code_num = self.read_ue()?;
        if code_num % 2 == 1 {
            i32::try_from((u64::from(code_num) + 1) / 2).ok()
        } else {
            i32::try_from(code_num / 2).ok().map(|v| -v)
        }
    }
}

fn find_sps_rbsp(annex_b: &[u8]) -> Option<Vec<u8>> {
    let mut i = 0usize;
    while i + 3 < annex_b.len() {
        if annex_b[i] == 0 && annex_b[i + 1] == 0 && annex_b[i + 2] == 1 {
            let nal_header = i + 3;
            if (annex_b[nal_header] & 0x1f) == NAL_TYPE_SPS {
                let mut rbsp = Vec::with_capacity(annex_b.len().saturating_sub(nal_header));
                let mut zeros = 0usize;
                for &byte in &annex_b[(nal_header + 1)..] {
                    if zeros >= 2 && byte == 1 {
                        // Trim trailing 0x00 bytes belonging to the next start code.
                        while rbsp.last() == Some(&0) && zeros > 0 {
                            rbsp.pop();
                            zeros -= 1;
                        }
                        break;
                    }
                    if zeros >= 2 && byte == 3 {
                        zeros = 0;
                        continue;
                    }
                    rbsp.push(byte);
                    zeros = if byte == 0 { zeros + 1 } else { 0 };
                }
                return Some(rbsp);
            }
        }
        i += 1;
    }
    None
}

fn skip_scaling_lists(reader: &mut BitReader<'_>, count: usize) -> Option<()> {
    for list in 0..count {
        if reader.read_bit()? == 0 {
            continue;
        }
        let size = if list < 6 { 16 } else { 64 };
        let mut last_scale = 8i32;
        let mut next_scale = 8i32;
        for _ in 0..size {
            if next_scale != 0 {
                let delta = reader.read_se()?;
                next_scale = (last_scale + delta).rem_euclid(256);
            }
            if next_scale != 0 {
                last_scale = next_scale;
            }
        }
    }
    Some(())
}

fn parse_sps_rbsp_dimensions(rbsp: &[u8]) -> Option<H264PictureSize> {
    let mut r = BitReader::new(rbsp);
    let profile_idc = r.read_bits(8)?;
    r.read_bits(16)?; // constraint flags + level_idc
    r.read_ue()?; // seq_parameter_set_id

    let mut chroma_format_idc = 1u32;
    let mut separate_colour_plane = 0u32;
    if is_high_profile_idc(profile_idc) {
        chroma_format_idc = r.read_ue()?;
        if chroma_format_idc == 3 {
            separate_colour_plane = r.read_bit()?;
        }
        r.read_ue()?; // bit_depth_luma_minus8
        r.read_ue()?; // bit_depth_chroma_minus8
        r.read_bit()?; // qpprime_y_zero_transform_bypass_flag
        if r.read_bit()? == 1 {
            skip_scaling_lists(&mut r, if chroma_format_idc == 3 { 12 } else { 8 })?;
        }
    }

    r.read_ue()?; // log2_max_frame_num_minus4
    let pic_order_cnt_type = r.read_ue()?;
    if pic_order_cnt_type == 0 {
        r.read_ue()?; // log2_max_pic_order_cnt_lsb_minus4
    } else if pic_order_cnt_type == 1 {
        r.read_bit()?;
        r.read_se()?;
        r.read_se()?;
        let cycle_len = r.read_ue()? as usize;
        for _ in 0..cycle_len {
            r.read_se()?;
        }
    }

    r.read_ue()?; // max_num_ref_frames
    r.read_bit()?; // gaps_in_frame_num_value_allowed_flag
    let width_in_mbs = r.read_ue()?.checked_add(1)?;
    let height_in_map_units = r.read_ue()?.checked_add(1)?;
    let frame_mbs_only = r.read_bit()?;
    if frame_mbs_only == 0 {
        r.read_bit()?; // mb_adaptive_frame_field_flag
    }
    r.read_bit()?; // direct_8x8_inference_flag

    let mut crop_x = 0u32;
    let mut crop_y = 0u32;
    if r.read_bit()? == 1 {
        let crop_left = r.read_ue()?;
        let crop_right = r.read_ue()?;
        let crop_top = r.read_ue()?;
        let crop_bottom = r.read_ue()?;
        let chroma_array_type = if separate_colour_plane != 0 {
            0
        } else {
            chroma_format_idc
        };
        let crop_unit_x = if chroma_array_type == 1 || chroma_array_type == 2 {
            2
        } else {
            1
        };
        let crop_unit_y =
            (if chroma_array_type == 1 { 2 } else { 1 }) * (2 - frame_mbs_only);
        crop_x = crop_left.checked_add(crop_right)?.checked_mul(crop_unit_x)?;
        crop_y = crop_top.checked_add(crop_bottom)?.checked_mul(crop_unit_y)?;
    }

    let raw_w = width_in_mbs.checked_mul(16)?;
    let raw_h = height_in_map_units
        .checked_mul(2 - frame_mbs_only)?
        .checked_mul(16)?;
    let width = raw_w.checked_sub(crop_x)?;
    let height = raw_h.checked_sub(crop_y)?;
    if width > 0 && height > 0 {
        Some(H264PictureSize { width, height })
    } else {
        None
    }
}

/// Extracts cropped `(width, height)` from an Annex-B H.264 config packet containing an SPS NAL.
pub fn parse_h264_sps_picture_size(annex_b: &[u8]) -> Option<H264PictureSize> {
    let rbsp = find_sps_rbsp(annex_b)?;
    parse_sps_rbsp_dimensions(&rbsp)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct BitWriter {
        bytes: Vec<u8>,
        cur: u8,
        used: u8,
    }

    impl BitWriter {
        fn new() -> Self {
            Self {
                bytes: Vec::new(),
                cur: 0,
                used: 0,
            }
        }
        fn push_bit(&mut self, bit: u32) {
            self.cur = (self.cur << 1) | ((bit & 1) as u8);
            self.used += 1;
            if self.used == 8 {
                self.bytes.push(self.cur);
                self.cur = 0;
                self.used = 0;
            }
        }
        fn push_bits(&mut self, val: u32, count: usize) {
            for shift in (0..count).rev() {
                self.push_bit((val >> shift) & 1);
            }
        }
        fn push_ue(&mut self, val: u32) {
            let code_num = val + 1;
            let bits = 32 - code_num.leading_zeros() as usize;
            for _ in 0..(bits - 1) {
                self.push_bit(0);
            }
            self.push_bits(code_num, bits);
        }
        fn finish(mut self) -> Vec<u8> {
            if self.used > 0 {
                self.cur <<= 8 - self.used;
                self.bytes.push(self.cur);
            }
            self.bytes
        }
    }

    fn build_test_sps(profile_idc: u32, width: u32, height: u32) -> Vec<u8> {
        let mb_w = (width + 15) / 16;
        let mb_h = (height + 15) / 16;
        let crop_r = (mb_w * 16 - width) / 2;
        let crop_b = (mb_h * 16 - height) / 2;
        let mut w = BitWriter::new();
        w.push_bits(profile_idc, 8);
        w.push_bits(0x0028, 16); // constraints + level 4.0
        w.push_ue(0); // sps_id
        if is_high_profile_idc(profile_idc) {
            w.push_ue(1); // chroma_format_idc = 4:2:0
            w.push_ue(0); // bit_depth_luma_minus8
            w.push_ue(0); // bit_depth_chroma_minus8
            w.push_bit(0); // qpprime_y_zero_transform_bypass
            w.push_bit(0); // seq_scaling_matrix_present
        }
        w.push_ue(0); // log2_max_frame_num_minus4
        w.push_ue(0); // pic_order_cnt_type = 0
        w.push_ue(0); // log2_max_pic_order_cnt_lsb_minus4
        w.push_ue(1); // max_num_ref_frames
        w.push_bit(0); // gaps_in_frame_num
        w.push_ue(mb_w - 1);
        w.push_ue(mb_h - 1);
        w.push_bit(1); // frame_mbs_only = 1
        w.push_bit(1); // direct_8x8_inference
        if crop_r > 0 || crop_b > 0 {
            w.push_bit(1);
            w.push_ue(0);
            w.push_ue(crop_r);
            w.push_ue(0);
            w.push_ue(crop_b);
        } else {
            w.push_bit(0);
        }
        let mut out = vec![0x00, 0x00, 0x00, 0x01, 0x67];
        out.extend(w.finish());
        // Append dummy PPS NAL
        out.extend([0x00, 0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80]);
        out
    }

    #[test]
    fn parses_baseline_portrait_and_high_profile_landscape_with_crop() {
        let portrait = build_test_sps(66, 576, 1280);
        assert_eq!(
            parse_h264_sps_picture_size(&portrait),
            Some(H264PictureSize {
                width: 576,
                height: 1280
            })
        );

        let landscape_cropped = build_test_sps(100, 1280, 580);
        assert_eq!(
            parse_h264_sps_picture_size(&landscape_cropped),
            Some(H264PictureSize {
                width: 1280,
                height: 580
            })
        );
    }

    #[test]
    fn returns_none_for_non_sps_or_truncated_input() {
        assert_eq!(parse_h264_sps_picture_size(&[0x00, 0x00, 0x01, 0x68, 0x01]), None);
        assert_eq!(parse_h264_sps_picture_size(&[0x00, 0x00, 0x01, 0x67]), None);
    }
}
