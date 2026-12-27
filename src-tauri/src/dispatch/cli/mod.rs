//! `kite dispatch` argument parsing, skill text, and loopback auth.
//! A missing app returns `runtime_offline` and does not start a server.

mod agent_tools;
mod docs;
mod execute;
mod install;
pub use kite_dispatch_core::cli::{parse_cmd, parse_peer, parse_routine, parse_run, types};

pub use agent_tools::*;
pub use docs::*;
pub use execute::*;
pub use install::*;
pub use kite_dispatch_core::cli::{
    parse_args, parse_args_detailed, parse_cmd::*, parse_run::*, types::*,
};

#[cfg(test)]
mod tests;
