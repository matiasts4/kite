//! Pure zero-Tauri dispatch primitives, port traits, and CLI argument parser.

pub mod address;
pub mod audit;
pub mod cli;
pub mod envelope;
pub mod files;
pub mod keys;
pub mod osc;
pub mod port;
pub mod presence;
pub mod programs;
pub mod types;

pub use port::{FakePort, Port, StartRequest, StartThreadRequest, Started, SubmitMeta, WriteRecord};
pub use presence::{Authority, BlockKind, Presence, PresenceState};
pub use types::{
    Caller, ChildrenMode, DispatchError, Family, PaneVisibility, Receipt, ReceiptStatus,
};
