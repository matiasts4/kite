//! Dispatch policy, presence, and receipts.
//! The wiring file outside this module is the only place that touches a live terminal or chat.

pub use kite_dispatch_core::address;
pub use kite_dispatch_core::audit;
pub mod cli;
#[path = "cli_wire.rs"]
pub mod cli_wire;
pub use kite_dispatch_core::envelope;
pub mod execution_host;
pub use kite_dispatch_core::files;
pub use kite_dispatch_core::keys;
pub mod mcp_hub;
pub mod mcp_http;
pub(crate) mod mcp_npx_resolve;
pub mod mcp_proxy_stdio;
pub use kite_dispatch_core::osc;
pub mod policy;
pub use kite_dispatch_core::port;
pub use kite_dispatch_core::presence;
pub use kite_dispatch_core::programs;
pub mod role;
pub mod trace;
pub use kite_dispatch_core::types;

pub use cli_wire::{hook, mcp};

pub use policy::{ChildrenMode, RunInput, SendInput, Service, WaitInput};
pub use port::{FakePort, Port, StartRequest, StartThreadRequest, SubmitMeta};
pub use presence::{BlockKind, PresenceState};
pub use types::{Caller, DispatchError, Family, Receipt, ReceiptStatus};
