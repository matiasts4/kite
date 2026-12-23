//! Compact inverted token index splitting camelCase, PascalCase, snake_case, and paths.

use crate::intern::{read_u32, StringInterner};
use crate::query::{FileManifestEntry, SymbolRecord};
use std::collections::{HashMap, HashSet};

/// Split an identifier or path into lowercase searchable tokens.
pub fn split_identifier_tokens(raw: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = raw.chars().collect();
    for i in 0..chars.len() {
        let ch = chars[i];
        if !ch.is_ascii_alphanumeric() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur).to_ascii_lowercase());
            }
            continue;
        }
        let is_boundary = if !cur.is_empty() && ch.is_ascii_uppercase() {
            let prev = chars[i - 1];
            let next_lower = chars.get(i + 1).is_some_and(|c| c.is_ascii_lowercase());
            prev.is_ascii_lowercase() || prev.is_ascii_digit() || (prev.is_ascii_uppercase() && next_lower)
        } else {
            false
        };
        if is_boundary {
            tokens.push(std::mem::take(&mut cur).to_ascii_lowercase());
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        tokens.push(cur.to_ascii_lowercase());
    }
    let mut seen = HashSet::new();
    tokens.retain(|t| t.len() >= 2 && seen.insert(t.clone()));
    tokens
}

/// Inverted posting index mapping interned token `StrId.0` -> sorted unique `SymId` list.
#[derive(Clone, Debug, Default)]
pub struct InvertedIndex {
    postings: HashMap<u32, Vec<u32>>,
}

impl InvertedIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Index a symbol's name, FQN, and relative path tokens.
    pub fn insert_symbol(
        &mut self,
        sym_id: u32,
        interner: &mut StringInterner,
        name: &str,
        fqn: &str,
        rel_path: &str,
    ) {
        let mut token_ids = Vec::new();
        for raw in [name, fqn, rel_path] {
            for tok in split_identifier_tokens(raw) {
                let tid = interner.intern(&tok).0;
                if !token_ids.contains(&tid) {
                    token_ids.push(tid);
                }
            }
        }
        for tid in token_ids {
            let list = self.postings.entry(tid).or_default();
            if list.last().is_none_or(|&last| last < sym_id) {
                list.push(sym_id);
            } else if let Err(idx) = list.binary_search(&sym_id) {
                list.insert(idx, sym_id);
            }
        }
    }

    /// Remove `sym_id` from postings corresponding to the provided text tokens.
    pub fn remove_symbol_tokens(
        &mut self,
        sym_id: u32,
        interner: &StringInterner,
        name: &str,
        fqn: &str,
        rel_path: &str,
    ) {
        let mut seen = HashSet::new();
        for raw in [name, fqn, rel_path] {
            for tok in split_identifier_tokens(raw) {
                if !seen.insert(tok.clone()) {
                    continue;
                }
                if let Some(tid) = interner.lookup(&tok) {
                    if let Some(list) = self.postings.get_mut(&tid.0) {
                        if let Ok(idx) = list.binary_search(&sym_id) {
                            list.remove(idx);
                        }
                        if list.is_empty() {
                            self.postings.remove(&tid.0);
                        }
                    }
                }
            }
        }
    }

    /// Search and rank symbols matching `query`.
    ///
    /// Ranking hierarchy: exact name > exact FQN suffix > prefix > multi-token intersection + path affinity.
    pub fn search(
        &self,
        query: &str,
        interner: &StringInterner,
        symbols: &[SymbolRecord],
        files: &[FileManifestEntry],
        dead_syms: &HashSet<u32>,
        limit: usize,
    ) -> Vec<(u32, f32)> {
        if limit == 0 {
            return Vec::new();
        }
        let q_trim = query.trim();
        if q_trim.is_empty() {
            return Vec::new();
        }
        let q_lower = q_trim.to_ascii_lowercase();
        let tokens = split_identifier_tokens(q_trim);
        if tokens.is_empty() {
            return Vec::new();
        }

        let mut hit_counts: HashMap<u32, u32> = HashMap::new();
        for tok in &tokens {
            if let Some(tid) = interner.lookup(tok) {
                if let Some(list) = self.postings.get(&tid.0) {
                    for &sym_id in list {
                        if !dead_syms.contains(&sym_id) {
                            *hit_counts.entry(sym_id).or_insert(0) += 1;
                        }
                    }
                }
            }
        }

        let total_tokens = tokens.len() as f32;
        let mut scored: Vec<(u32, f32)> = hit_counts
            .into_iter()
            .filter_map(|(sym_id, hits)| {
                let sym = symbols.get(sym_id as usize)?;
                let name = interner.get(sym.name_id);
                let fqn = interner.get(sym.fqn_id);
                let rel_path = files
                    .get(sym.file_id.0 as usize)
                    .map(|f| interner.get(f.rel_path_id))
                    .unwrap_or("");
                let name_lower = name.to_ascii_lowercase();
                let fqn_lower = fqn.to_ascii_lowercase();
                let path_lower = rel_path.to_ascii_lowercase();

                let mut score = (hits as f32 / total_tokens) * 10.0;
                if name_lower == q_lower {
                    score += 100.0;
                } else if fqn_lower.ends_with(&q_lower) {
                    score += 75.0;
                } else if name_lower.starts_with(&q_lower) {
                    score += 45.0;
                } else if name_lower.contains(&q_lower) {
                    score += 25.0;
                }
                if path_lower.contains(&q_lower) {
                    score += 12.0;
                }
                if sym.is_exported {
                    score += 3.0;
                }
                if !sym.is_test {
                    score += 1.5;
                }
                // Favor shorter exact identifiers on ties.
                score -= (name.len() as f32 * 0.02).min(2.0);
                Some((sym_id, score))
            })
            .collect();

        scored.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
        scored.truncate(limit);
        scored
    }

    /// Number of distinct indexed tokens.
    pub fn token_count(&self) -> usize {
        self.postings.len()
    }

    /// Approximate resident RAM usage in bytes.
    pub fn approx_bytes(&self) -> usize {
        let mut total = std::mem::size_of::<Self>()
            + self.postings.capacity()
                * (std::mem::size_of::<u32>() + std::mem::size_of::<Vec<u32>>() + 8);
        for v in self.postings.values() {
            total += v.capacity() * std::mem::size_of::<u32>();
        }
        total
    }

    /// Serialize to compact little-endian bytes.
    pub fn write_binary(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&(self.postings.len() as u32).to_le_bytes());
        let mut keys: Vec<u32> = self.postings.keys().copied().collect();
        keys.sort_unstable();
        for k in keys {
            let list = &self.postings[&k];
            out.extend_from_slice(&k.to_le_bytes());
            out.extend_from_slice(&(list.len() as u32).to_le_bytes());
            for &sym_id in list {
                out.extend_from_slice(&sym_id.to_le_bytes());
            }
        }
    }

    /// Deserialize from bytes written by [`write_binary`].
    pub fn read_binary(data: &[u8], pos: &mut usize) -> Result<Self, String> {
        let key_count = read_u32(data, pos)? as usize;
        if key_count > data.len().saturating_sub(*pos) / 8 {
            return Err(format!("index key_count {key_count} exceeds remaining payload"));
        }
        let mut postings = HashMap::with_capacity(key_count);
        for _ in 0..key_count {
            let key = read_u32(data, pos)?;
            let len = read_u32(data, pos)? as usize;
            if len > data.len().saturating_sub(*pos) / 4 {
                return Err(format!("index posting len {len} exceeds remaining payload"));
            }
            let mut list = Vec::with_capacity(len);
            for _ in 0..len {
                list.push(read_u32(data, pos)?);
            }
            postings.insert(key, list);
        }
        Ok(Self { postings })
    }
}
