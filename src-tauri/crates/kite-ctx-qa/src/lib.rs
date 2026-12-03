//! `kite-ctx-qa` — Modular Browser & Android QA context-reuse crate built on `kite-ctx`.
//!
//! Isolates Android layout/AX caching and re-exports browser QA stores and recipes
//! behind a dedicated workspace crate so core CLI context operations remain cleanly decoupled.

pub mod android_cache;

pub use android_cache::{
    ingest_android_layout, is_valid_android_ref, parse_android_bounds, parse_android_center,
    parse_android_layout_json, AndroidElementRef, AndroidLayoutFilter, AndroidLayoutParseResult,
    AndroidSnapshotOutput, AndroidSnapshotRequest,
};

pub use kite_ctx::browser_cache::{
    canonicalize_route, compute_ax_hashes, extract_origin, parse_ax_snapshot_text,
    redact_sensitive_browser_text, AxNode, BrowserReadCache, BrowserReadMode, BrowserSnapshotInput,
    BrowserSnapshotOutcome, BrowserSnapshotResult,
};
pub use kite_ctx::browser_cost::{
    BrowserCostOpInput, BrowserCostRun, BrowserCostStore, BrowserCostSummary, BrowserCostTotals,
};
pub use kite_ctx::browser_recipes::{
    derive_param_slot_name, is_secret_locator, BrowserActionStep, BrowserRecipe,
    BrowserRecipeStore, BrowserRecipeSummary, LocatorSpec, RecipeLookupResult,
};
