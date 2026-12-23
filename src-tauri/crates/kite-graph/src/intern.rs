//! Compact `u32`-indexed identifier types and string interner.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Interned UTF-8 string identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct StrId(pub u32);

/// Interned workspace file identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct FileId(pub u32);

/// Interned symbol identifier.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct SymId(pub u32);

/// Append-only string interner backed by a dense `Vec<String>` and lookup map.
#[derive(Clone, Debug, Default)]
pub struct StringInterner {
    strings: Vec<String>,
    map: HashMap<String, u32>,
}

impl StringInterner {
    /// Create an empty interner.
    pub fn new() -> Self {
        Self::default()
    }

    /// Create an interner with pre-allocated capacity.
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            strings: Vec::with_capacity(cap),
            map: HashMap::with_capacity(cap),
        }
    }

    /// Intern `s`, returning its stable `StrId`. Avoids allocating on hits.
    pub fn intern(&mut self, s: &str) -> StrId {
        if let Some(&id) = self.map.get(s) {
            return StrId(id);
        }
        let id = self.strings.len() as u32;
        let owned = s.to_owned();
        self.strings.push(owned.clone());
        self.map.insert(owned, id);
        StrId(id)
    }

    /// Look up `s` without inserting it.
    pub fn lookup(&self, s: &str) -> Option<StrId> {
        self.map.get(s).copied().map(StrId)
    }

    /// Retrieve the string slice for `id`. Returns `""` if out of bounds.
    pub fn get(&self, id: StrId) -> &str {
        self.strings
            .get(id.0 as usize)
            .map(String::as_str)
            .unwrap_or("")
    }

    /// Number of interned strings.
    pub fn len(&self) -> usize {
        self.strings.len()
    }

    /// True if no strings are interned.
    pub fn is_empty(&self) -> bool {
        self.strings.is_empty()
    }

    /// Approximate resident RAM usage in bytes.
    pub fn approx_bytes(&self) -> usize {
        let mut total = std::mem::size_of::<Self>()
            + self.strings.capacity() * std::mem::size_of::<String>()
            + self.map.capacity() * (std::mem::size_of::<String>() + std::mem::size_of::<u32>() + 8);
        for s in &self.strings {
            // Count the string payload once per Vec + once per map key clone.
            total += s.capacity() * 2;
        }
        total
    }

    /// Serialize to a compact little-endian byte buffer.
    pub fn write_binary(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&(self.strings.len() as u32).to_le_bytes());
        for s in &self.strings {
            let bytes = s.as_bytes();
            out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(bytes);
        }
    }

    /// Deserialize from a little-endian byte buffer produced by [`write_binary`].
    pub fn read_binary(data: &[u8], pos: &mut usize) -> Result<Self, String> {
        let count = read_u32(data, pos)? as usize;
        let mut strings = Vec::with_capacity(count);
        let mut map = HashMap::with_capacity(count);
        for i in 0..count {
            let len = read_u32(data, pos)? as usize;
            let end = pos
                .checked_add(len)
                .ok_or_else(|| "string length overflow".to_string())?;
            if end > data.len() {
                return Err("truncated interner string payload".to_string());
            }
            let s = std::str::from_utf8(&data[*pos..end])
                .map_err(|e| format!("invalid utf-8 in interner: {e}"))?
                .to_owned();
            *pos = end;
            map.insert(s.clone(), i as u32);
            strings.push(s);
        }
        Ok(Self { strings, map })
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
