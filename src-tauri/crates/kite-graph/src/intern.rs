//! Compact `u32`-indexed identifier types and flat-arena string interner.

use serde::{Deserialize, Serialize};

/// Interned UTF-8 string identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct StrId(pub u32);

/// Interned workspace file identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct FileId(pub u32);

/// Interned symbol identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct SymId(pub u32);

const EMPTY_SLOT: u32 = u32::MAX;

#[inline]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Append-only string interner backed by a single contiguous UTF-8 arena (`buf`),
/// `u32` byte offsets (`offsets`, length `N + 1`), and an open-addressed `Vec<u32>`
/// hash table (`u32::MAX` = empty slot). Avoids per-string heap allocations and
/// cuts resident RAM by ~4-5x compared to dual `Vec<String>` + `HashMap<String, u32>`.
#[derive(Clone, Debug)]
pub struct StringInterner {
    buf: String,
    offsets: Vec<u32>,
    table: Vec<u32>,
}

impl Default for StringInterner {
    fn default() -> Self {
        Self::new()
    }
}

impl StringInterner {
    /// Create an empty interner.
    pub fn new() -> Self {
        Self {
            buf: String::new(),
            offsets: vec![0],
            table: Vec::new(),
        }
    }

    /// Create an interner with pre-allocated capacity for `cap` strings.
    pub fn with_capacity(cap: usize) -> Self {
        let mut offsets = Vec::with_capacity(cap.saturating_add(1));
        offsets.push(0);
        let table_len = if cap == 0 {
            0
        } else {
            (cap.saturating_mul(2)).next_power_of_two().max(16)
        };
        Self {
            buf: String::with_capacity(cap.saturating_mul(16)),
            offsets,
            table: vec![EMPTY_SLOT; table_len],
        }
    }

    #[inline]
    fn slice_at(&self, id: u32) -> &str {
        let idx = id as usize;
        if idx + 1 >= self.offsets.len() {
            return "";
        }
        let start = self.offsets[idx] as usize;
        let end = self.offsets[idx + 1] as usize;
        &self.buf[start..end]
    }

    fn grow_table(&mut self, min_entries: usize) {
        let needed = min_entries.saturating_mul(2).next_power_of_two().max(16);
        if self.table.len() >= needed {
            return;
        }
        let mut new_table = vec![EMPTY_SLOT; needed];
        let mask = needed - 1;
        let count = self.len();
        for id in 0..count {
            let s = self.slice_at(id as u32);
            let mut slot = (fnv1a_64(s.as_bytes()) as usize) & mask;
            while new_table[slot] != EMPTY_SLOT {
                slot = (slot + 1) & mask;
            }
            new_table[slot] = id as u32;
        }
        self.table = new_table;
    }

    /// Intern `s`, returning its stable `StrId`. Avoids allocating on hits.
    pub fn intern(&mut self, s: &str) -> StrId {
        if !self.table.is_empty() {
            let mask = self.table.len() - 1;
            let mut slot = (fnv1a_64(s.as_bytes()) as usize) & mask;
            loop {
                let existing = self.table[slot];
                if existing == EMPTY_SLOT {
                    break;
                }
                if self.slice_at(existing) == s {
                    return StrId(existing);
                }
                slot = (slot + 1) & mask;
            }
        }

        let next_count = self.len() + 1;
        // Maintain <= 65% load factor so probe chains stay ~1-2 hops.
        if self.table.is_empty() || next_count * 10 >= self.table.len() * 6 {
            self.grow_table(next_count);
        }

        let id = self.len() as u32;
        self.buf.push_str(s);
        self.offsets.push(self.buf.len() as u32);

        let mask = self.table.len() - 1;
        let mut slot = (fnv1a_64(s.as_bytes()) as usize) & mask;
        while self.table[slot] != EMPTY_SLOT {
            slot = (slot + 1) & mask;
        }
        self.table[slot] = id;
        StrId(id)
    }

    /// Look up `s` without inserting it.
    pub fn lookup(&self, s: &str) -> Option<StrId> {
        if self.table.is_empty() {
            return None;
        }
        let mask = self.table.len() - 1;
        let mut slot = (fnv1a_64(s.as_bytes()) as usize) & mask;
        loop {
            let existing = self.table[slot];
            if existing == EMPTY_SLOT {
                return None;
            }
            if self.slice_at(existing) == s {
                return Some(StrId(existing));
            }
            slot = (slot + 1) & mask;
        }
    }

    /// Retrieve the string slice for `id`. Returns `""` if out of bounds.
    pub fn get(&self, id: StrId) -> &str {
        self.slice_at(id.0)
    }

    /// Number of interned strings.
    pub fn len(&self) -> usize {
        self.offsets.len().saturating_sub(1)
    }

    /// True if no strings are interned.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Approximate resident RAM usage in bytes.
    pub fn approx_bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.buf.capacity()
            + self.offsets.capacity() * std::mem::size_of::<u32>()
            + self.table.capacity() * std::mem::size_of::<u32>()
    }

    /// Serialize to a compact little-endian byte buffer.
    pub fn write_binary(&self, out: &mut Vec<u8>) {
        let count = self.len();
        out.extend_from_slice(&(count as u32).to_le_bytes());
        for i in 0..count {
            let bytes = self.slice_at(i as u32).as_bytes();
            out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(bytes);
        }
    }

    /// Deserialize from a little-endian byte buffer produced by [`write_binary`].
    pub fn read_binary(data: &[u8], pos: &mut usize) -> Result<Self, String> {
        let count = read_u32(data, pos)? as usize;
        if count > data.len().saturating_sub(*pos) / 4 {
            return Err(format!("interner count {count} exceeds remaining payload"));
        }
        let mut offsets = Vec::with_capacity(count.saturating_add(1));
        offsets.push(0u32);
        let mut buf = String::with_capacity(count.saturating_mul(16).min(data.len()));
        for _ in 0..count {
            let len = read_u32(data, pos)? as usize;
            let end = pos
                .checked_add(len)
                .ok_or_else(|| "string length overflow".to_string())?;
            if end > data.len() {
                return Err("truncated interner string payload".to_string());
            }
            let s = std::str::from_utf8(&data[*pos..end])
                .map_err(|e| format!("invalid utf-8 in interner: {e}"))?;
            *pos = end;
            buf.push_str(s);
            let next_off = u32::try_from(buf.len())
                .map_err(|_| "interner arena exceeded 4 GiB".to_string())?;
            offsets.push(next_off);
        }
        let table_len = if count == 0 {
            0
        } else {
            count.saturating_mul(2).next_power_of_two().max(16)
        };
        let mut table = vec![EMPTY_SLOT; table_len];
        if table_len > 0 {
            let mask = table_len - 1;
            for id in 0..count {
                let start = offsets[id] as usize;
                let end = offsets[id + 1] as usize;
                let mut slot = (fnv1a_64(buf[start..end].as_bytes()) as usize) & mask;
                while table[slot] != EMPTY_SLOT {
                    slot = (slot + 1) & mask;
                }
                table[slot] = id as u32;
            }
        }
        Ok(Self {
            buf,
            offsets,
            table,
        })
    }
}

pub(crate) fn read_u32(data: &[u8], pos: &mut usize) -> Result<u32, String> {
    let end = pos
        .checked_add(4)
        .ok_or_else(|| "u32 offset overflow".to_string())?;
    if end > data.len() {
        return Err("unexpected EOF reading u32".to_string());
    }
    let arr: [u8; 4] = data[*pos..end].try_into().unwrap();
    *pos = end;
    Ok(u32::from_le_bytes(arr))
}
