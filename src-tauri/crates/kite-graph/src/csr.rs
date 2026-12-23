//! Compact Compressed Sparse Row (CSR) adjacency graph with forward and reverse slices.

use crate::intern::read_u32;
use serde::{Deserialize, Serialize};

/// Semantic edge kind between two symbol nodes.
#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum EdgeKind {
    Imports = 0,
    Calls = 1,
    Implements = 2,
    Inherits = 3,
    TypeRef = 4,
    Tests = 5,
}

impl EdgeKind {
    /// Decode from raw `u8` tag.
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Imports),
            1 => Some(Self::Calls),
            2 => Some(Self::Implements),
            3 => Some(Self::Inherits),
            4 => Some(Self::TypeRef),
            5 => Some(Self::Tests),
            _ => None,
        }
    }

    /// Stable lowercase label.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Imports => "imports",
            Self::Calls => "calls",
            Self::Implements => "implements",
            Self::Inherits => "inherits",
            Self::TypeRef => "type_ref",
            Self::Tests => "tests",
        }
    }
}

/// Directed typed edge between symbol indices.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub struct EdgeRecord {
    pub src: u32,
    pub dst: u32,
    pub kind: EdgeKind,
}

/// Single-direction CSR adjacency matrix (`offsets.len() == node_count + 1`).
#[derive(Clone, Debug, Default)]
pub struct CsrAdjacency {
    pub offsets: Vec<u32>,
    pub targets: Vec<u32>,
    pub kinds: Vec<u8>,
}

impl CsrAdjacency {
    /// Empty adjacency with `node_count` isolated nodes.
    pub fn empty(node_count: usize) -> Self {
        Self {
            offsets: vec![0; node_count + 1],
            targets: Vec::new(),
            kinds: Vec::new(),
        }
    }

    /// Build a deduplicated, deterministic CSR adjacency from `(src, dst, kind_u8)` triples.
    pub fn build(node_count: usize, edges: &[(u32, u32, u8)]) -> Self {
        let mut filtered: Vec<(u32, u32, u8)> = edges
            .iter()
            .copied()
            .filter(|&(s, d, _)| (s as usize) < node_count && (d as usize) < node_count)
            .collect();
        filtered.sort_unstable_by_key(|&(s, d, k)| (s, k, d));
        filtered.dedup();

        let mut offsets = vec![0u32; node_count + 1];
        for &(s, _, _) in &filtered {
            offsets[s as usize + 1] += 1;
        }
        for i in 1..=node_count {
            offsets[i] += offsets[i - 1];
        }

        let mut targets = Vec::with_capacity(filtered.len());
        let mut kinds = Vec::with_capacity(filtered.len());
        for (_, d, k) in filtered {
            targets.push(d);
            kinds.push(k);
        }
        Self {
            offsets,
            targets,
            kinds,
        }
    }

    /// Number of nodes indexed by this CSR slice.
    pub fn node_count(&self) -> usize {
        self.offsets.len().saturating_sub(1)
    }

    /// Total directed edges stored.
    pub fn edge_count(&self) -> usize {
        self.targets.len()
    }

    /// O(1) degree lookup for `node`.
    pub fn degree(&self, node: u32) -> usize {
        let idx = node as usize;
        if idx + 1 >= self.offsets.len() {
            return 0;
        }
        (self.offsets[idx + 1] - self.offsets[idx]) as usize
    }

    /// O(1) slice iterator over neighbors `(target_id, EdgeKind)` of `node`.
    pub fn neighbors(&self, node: u32) -> impl Iterator<Item = (u32, EdgeKind)> + '_ {
        let idx = node as usize;
        let (start, end) = if idx + 1 < self.offsets.len() {
            (self.offsets[idx] as usize, self.offsets[idx + 1] as usize)
        } else {
            (0, 0)
        };
        let end = end.min(self.targets.len()).min(self.kinds.len());
        let start = start.min(end);
        self.targets[start..end]
            .iter()
            .copied()
            .zip(self.kinds[start..end].iter().copied())
            .filter_map(|(t, k)| EdgeKind::from_u8(k).map(|ek| (t, ek)))
    }

    /// Approximate resident RAM usage in bytes.
    pub fn approx_bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.offsets.capacity() * std::mem::size_of::<u32>()
            + self.targets.capacity() * std::mem::size_of::<u32>()
            + self.kinds.capacity()
    }

    /// Serialize to compact little-endian bytes.
    pub fn write_binary(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&(self.offsets.len() as u32).to_le_bytes());
        for &o in &self.offsets {
            out.extend_from_slice(&o.to_le_bytes());
        }
        out.extend_from_slice(&(self.targets.len() as u32).to_le_bytes());
        for &t in &self.targets {
            out.extend_from_slice(&t.to_le_bytes());
        }
        out.extend_from_slice(&(self.kinds.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.kinds);
    }

    /// Deserialize from bytes written by [`write_binary`].
    pub fn read_binary(data: &[u8], pos: &mut usize) -> Result<Self, String> {
        let off_len = read_u32(data, pos)? as usize;
        if off_len > data.len().saturating_sub(*pos) / 4 {
            return Err(format!("csr offsets count {off_len} exceeds remaining payload"));
        }
        let mut offsets = Vec::with_capacity(off_len);
        for _ in 0..off_len {
            offsets.push(read_u32(data, pos)?);
        }
        let tgt_len = read_u32(data, pos)? as usize;
        if tgt_len > data.len().saturating_sub(*pos) / 4 {
            return Err(format!("csr targets count {tgt_len} exceeds remaining payload"));
        }
        let mut targets = Vec::with_capacity(tgt_len);
        for _ in 0..tgt_len {
            targets.push(read_u32(data, pos)?);
        }
        let kind_len = read_u32(data, pos)? as usize;
        let end = pos
            .checked_add(kind_len)
            .ok_or_else(|| "csr kind length overflow".to_string())?;
        if end > data.len() {
            return Err("truncated csr kinds payload".to_string());
        }
        let kinds = data[*pos..end].to_vec();
        *pos = end;
        if tgt_len != kind_len {
            return Err("csr targets/kinds length mismatch".to_string());
        }
        Ok(Self {
            offsets,
            targets,
            kinds,
        })
    }
}

/// Dual-direction CSR graph storing both outgoing and incoming edges.
#[derive(Clone, Debug, Default)]
pub struct CsrGraph {
    pub forward: CsrAdjacency,
    pub reverse: CsrAdjacency,
}

impl CsrGraph {
    /// Empty graph with `node_count` nodes.
    pub fn empty(node_count: usize) -> Self {
        Self {
            forward: CsrAdjacency::empty(node_count),
            reverse: CsrAdjacency::empty(node_count),
        }
    }

    /// Build forward and reverse CSR slices from a slice of [`EdgeRecord`]s.
    pub fn build(node_count: usize, edges: &[EdgeRecord]) -> Self {
        let mut fwd = Vec::with_capacity(edges.len());
        let mut rev = Vec::with_capacity(edges.len());
        for e in edges {
            let k = e.kind as u8;
            fwd.push((e.src, e.dst, k));
            rev.push((e.dst, e.src, k));
        }
        Self {
            forward: CsrAdjacency::build(node_count, &fwd),
            reverse: CsrAdjacency::build(node_count, &rev),
        }
    }

    /// Outgoing edges from `node`.
    pub fn out_edges(&self, node: u32) -> impl Iterator<Item = (u32, EdgeKind)> + '_ {
        self.forward.neighbors(node)
    }

    /// Incoming edges into `node`.
    pub fn in_edges(&self, node: u32) -> impl Iterator<Item = (u32, EdgeKind)> + '_ {
        self.reverse.neighbors(node)
    }

    /// Number of unique directed edges stored.
    pub fn edge_count(&self) -> usize {
        self.forward.edge_count()
    }

    /// Number of nodes indexed.
    pub fn node_count(&self) -> usize {
        self.forward.node_count()
    }

    /// Approximate resident RAM usage in bytes.
    pub fn approx_bytes(&self) -> usize {
        self.forward.approx_bytes() + self.reverse.approx_bytes()
    }

    /// Serialize both directions to compact little-endian bytes.
    pub fn write_binary(&self, out: &mut Vec<u8>) {
        self.forward.write_binary(out);
        self.reverse.write_binary(out);
    }

    /// Deserialize both directions from bytes produced by [`write_binary`].
    pub fn read_binary(data: &[u8], pos: &mut usize) -> Result<Self, String> {
        let forward = CsrAdjacency::read_binary(data, pos)?;
        let reverse = CsrAdjacency::read_binary(data, pos)?;
        Ok(Self { forward, reverse })
    }
}
