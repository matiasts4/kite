//! `kite-graph` — Pure-Rust semantic code graph (Tree-Sitter + blake3 + u32 CSR).

pub mod csr;
pub mod index;
pub mod intern;
pub mod parser;
pub mod persist;
pub mod query;
mod resolver;

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

pub const KGRAPH_FORMAT_VERSION: u16 = 1;

pub use csr::{CsrAdjacency, CsrGraph, EdgeKind, EdgeRecord};
pub use index::{split_identifier_tokens, InvertedIndex};
pub use intern::{FileId, StrId, StringInterner, SymId};
pub use parser::{
    parse_source, LanguageKind, ParsedCall, ParsedFile, ParsedImport, ParsedSymbol, ParsedTypeRel,
    SymKind,
};
pub use persist::{default_graph_cache_path, read_snapshot, write_snapshot};
pub use query::{
    AffectedTest, CallPath, CodeGraph, ExploreResult, FileManifestEntry, GraphStats, ImpactNode,
    NeighborRef, RehydrateStats, SymbolHit, SymbolRecord,
};
pub use resolver::{collect_workspace_files, should_skip_dir};
