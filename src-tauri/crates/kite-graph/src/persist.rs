//! Deterministic binary `.kgraph` snapshot codec with blake3 integrity checksum.

use crate::csr::CsrGraph;
use crate::index::InvertedIndex;
use crate::intern::{read_u32, FileId, StrId, StringInterner, SymId};
use crate::parser::{LanguageKind, SymKind};
use crate::query::{FileManifestEntry, SymbolRecord};
use crate::KGRAPH_FORMAT_VERSION;
use std::io::Write;
use std::path::{Path, PathBuf};

const KGRAPH_MAGIC: &[u8; 4] = b"KGRF";
const HEADER_LEN: usize = 4 + 2 + 8 + 32;

/// Compute the default cache path `~/.kite/ctx/graphs/<blake3_16hex>.kgraph`.
/// Respects `KITE_GRAPH_CACHE_DIR` override for isolated tests.
pub fn default_graph_cache_path(repo_root: &Path) -> PathBuf {
    let base = if let Ok(dir) = std::env::var("KITE_GRAPH_CACHE_DIR") {
        PathBuf::from(dir)
    } else if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        PathBuf::from(home).join(".kite").join("ctx").join("graphs")
    } else {
        std::env::temp_dir().join("kite-ctx-graphs")
    };
    let canonical = repo_root
        .canonicalize()
        .unwrap_or_else(|_| repo_root.to_path_buf());
    let norm = canonical.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let hash = blake3::hash(norm.as_bytes());
    let hex16: String = hash.to_hex()[..16].to_string();
    base.join(format!("{hex16}.kgraph"))
}

/// Snapshot payload borrowed for serialization.
pub struct SnapshotView<'a> {
    pub interner: &'a StringInterner,
    pub files: &'a [FileManifestEntry],
    pub symbols: &'a [SymbolRecord],
    pub csr: &'a CsrGraph,
    pub index: &'a InvertedIndex,
}

/// Owned snapshot payload decoded from disk.
pub struct DecodedSnapshot {
    pub interner: StringInterner,
    pub files: Vec<FileManifestEntry>,
    pub symbols: Vec<SymbolRecord>,
    pub csr: CsrGraph,
    pub index: InvertedIndex,
}

/// Serialize and atomically write a `.kgraph` snapshot (via `.kgraph.tmp` + rename).
pub fn write_snapshot(path: &Path, view: SnapshotView<'_>) -> Result<u64, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create graph cache dir {}: {e}", parent.display()))?;
    }

    let mut payload = Vec::with_capacity(64 * 1024);
    view.interner.write_binary(&mut payload);
    write_files(view.files, &mut payload);
    write_symbols(view.symbols, &mut payload);
    view.csr.write_binary(&mut payload);
    view.index.write_binary(&mut payload);

    let checksum = *blake3::hash(&payload).as_bytes();
    let mut file_bytes = Vec::with_capacity(HEADER_LEN + payload.len());
    file_bytes.extend_from_slice(KGRAPH_MAGIC);
    file_bytes.extend_from_slice(&KGRAPH_FORMAT_VERSION.to_le_bytes());
    file_bytes.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    file_bytes.extend_from_slice(&checksum);
    file_bytes.extend_from_slice(&payload);

    let tmp_path = path.with_extension("kgraph.tmp");
    {
        let mut f = std::fs::File::create(&tmp_path)
            .map_err(|e| format!("failed to create tmp snapshot {}: {e}", tmp_path.display()))?;
        f.write_all(&file_bytes)
            .map_err(|e| format!("failed to write tmp snapshot {}: {e}", tmp_path.display()))?;
        let _ = f.sync_all();
    }
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp_path, path)
        .map_err(|e| format!("failed to rename snapshot to {}: {e}", path.display()))?;

    Ok(file_bytes.len() as u64)
}

/// Read, verify magic/version/blake3 checksum, and decode a `.kgraph` snapshot.
pub fn read_snapshot(path: &Path) -> Result<DecodedSnapshot, String> {
    let data = std::fs::read(path)
        .map_err(|e| format!("failed to read snapshot {}: {e}", path.display()))?;
    if data.len() < HEADER_LEN {
        return Err("snapshot too short".to_string());
    }
    if &data[0..4] != KGRAPH_MAGIC {
        return Err("invalid snapshot magic".to_string());
    }
    let version = u16::from_le_bytes([data[4], data[5]]);
    if version != KGRAPH_FORMAT_VERSION {
        return Err(format!("unsupported snapshot version: {version}"));
    }
    let payload_len = u64::from_le_bytes(data[6..14].try_into().unwrap()) as usize;
    let stored_hash: [u8; 32] = data[14..46].try_into().unwrap();
    let payload = &data[HEADER_LEN..];
    if payload.len() != payload_len {
        return Err("snapshot payload length mismatch".to_string());
    }
    let actual_hash = *blake3::hash(payload).as_bytes();
    if actual_hash != stored_hash {
        return Err("snapshot blake3 checksum mismatch".to_string());
    }

    let mut pos = 0usize;
    let interner = StringInterner::read_binary(payload, &mut pos)?;
    let files = read_files(payload, &mut pos)?;
    let symbols = read_symbols(payload, &mut pos)?;
    let csr = CsrGraph::read_binary(payload, &mut pos)?;
    let index = InvertedIndex::read_binary(payload, &mut pos)?;
    if pos != payload.len() {
        return Err(format!(
            "unexpected trailing bytes in snapshot: {} remaining",
            payload.len().saturating_sub(pos)
        ));
    }

    Ok(DecodedSnapshot {
        interner,
        files,
        symbols,
        csr,
        index,
    })
}

fn write_files(files: &[FileManifestEntry], out: &mut Vec<u8>) {
    out.extend_from_slice(&(files.len() as u32).to_le_bytes());
    for f in files {
        out.extend_from_slice(&f.file_id.0.to_le_bytes());
        out.extend_from_slice(&f.rel_path_id.0.to_le_bytes());
        out.extend_from_slice(&f.mtime_ns.to_le_bytes());
        out.extend_from_slice(&f.size_bytes.to_le_bytes());
        out.extend_from_slice(&f.content_blake3);
        out.push(f.language as u8);
        out.push(u8::from(f.is_test_file));
    }
}

fn read_files(data: &[u8], pos: &mut usize) -> Result<Vec<FileManifestEntry>, String> {
    let count = read_u32(data, pos)? as usize;
    let max_possible = data.len().saturating_sub(*pos) / 58;
    if count > max_possible {
        return Err(format!("file manifest count {count} exceeds remaining payload"));
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let file_id = FileId(read_u32(data, pos)?);
        let rel_path_id = StrId(read_u32(data, pos)?);
        let mtime_ns = read_u64(data, pos)?;
        let size_bytes = read_u64(data, pos)?;
        let content_blake3 = read_hash32(data, pos)?;
        let lang_b = read_u8(data, pos)?;
        let test_b = read_u8(data, pos)?;
        let language = LanguageKind::from_u8(lang_b)
            .ok_or_else(|| format!("invalid language tag: {lang_b}"))?;
        out.push(FileManifestEntry {
            file_id,
            rel_path_id,
            mtime_ns,
            size_bytes,
            content_blake3,
            language,
            is_test_file: test_b != 0,
        });
    }
    Ok(out)
}

fn write_symbols(symbols: &[SymbolRecord], out: &mut Vec<u8>) {
    out.extend_from_slice(&(symbols.len() as u32).to_le_bytes());
    for s in symbols {
        out.extend_from_slice(&s.sym_id.0.to_le_bytes());
        out.extend_from_slice(&s.file_id.0.to_le_bytes());
        out.extend_from_slice(&s.name_id.0.to_le_bytes());
        out.extend_from_slice(&s.fqn_id.0.to_le_bytes());
        out.push(s.kind as u8);
        out.extend_from_slice(&s.start_line.to_le_bytes());
        out.extend_from_slice(&s.end_line.to_le_bytes());
        out.extend_from_slice(&s.sig_end_line.to_le_bytes());
        out.extend_from_slice(&s.body_blake3);
        out.extend_from_slice(&s.sig_blake3);
        out.push(u8::from(s.is_exported));
        out.push(u8::from(s.is_test));
    }
}

fn read_symbols(data: &[u8], pos: &mut usize) -> Result<Vec<SymbolRecord>, String> {
    let count = read_u32(data, pos)? as usize;
    let max_possible = data.len().saturating_sub(*pos) / 95;
    if count > max_possible {
        return Err(format!("symbol count {count} exceeds remaining payload"));
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let sym_id = SymId(read_u32(data, pos)?);
        let file_id = FileId(read_u32(data, pos)?);
        let name_id = StrId(read_u32(data, pos)?);
        let fqn_id = StrId(read_u32(data, pos)?);
        let kind_b = read_u8(data, pos)?;
        let kind = SymKind::from_u8(kind_b)
            .ok_or_else(|| format!("invalid symbol kind tag: {kind_b}"))?;
        let start_line = read_u32(data, pos)?;
        let end_line = read_u32(data, pos)?;
        let sig_end_line = read_u32(data, pos)?;
        let body_blake3 = read_hash32(data, pos)?;
        let sig_blake3 = read_hash32(data, pos)?;
        let is_exported = read_u8(data, pos)? != 0;
        let is_test = read_u8(data, pos)? != 0;
        out.push(SymbolRecord {
            sym_id,
            file_id,
            name_id,
            fqn_id,
            kind,
            start_line,
            end_line,
            sig_end_line,
            body_blake3,
            sig_blake3,
            is_exported,
            is_test,
        });
    }
    Ok(out)
}

fn read_u64(data: &[u8], pos: &mut usize) -> Result<u64, String> {
    let end = pos
        .checked_add(8)
        .ok_or_else(|| "u64 offset overflow".to_string())?;
    if end > data.len() {
        return Err("unexpected EOF reading u64".to_string());
    }
    let arr: [u8; 8] = data[*pos..end].try_into().unwrap();
    *pos = end;
    Ok(u64::from_le_bytes(arr))
}

fn read_u8(data: &[u8], pos: &mut usize) -> Result<u8, String> {
    if *pos >= data.len() {
        return Err("unexpected EOF reading u8".to_string());
    }
    let b = data[*pos];
    *pos += 1;
    Ok(b)
}

fn read_hash32(data: &[u8], pos: &mut usize) -> Result<[u8; 32], String> {
    let end = pos
        .checked_add(32)
        .ok_or_else(|| "hash32 offset overflow".to_string())?;
    if end > data.len() {
        return Err("unexpected EOF reading blake3 hash".to_string());
    }
    let arr: [u8; 32] = data[*pos..end].try_into().unwrap();
    *pos = end;
    Ok(arr)
}
