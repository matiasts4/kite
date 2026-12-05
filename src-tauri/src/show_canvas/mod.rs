//! Interactive Show Canvas backend store, strict block validation, live `.mmd`
//! blueprint hydration, explicit-approval log execution, and HTML page export.

pub mod commands;
pub mod page_export;
pub mod store;
pub mod types;
pub mod validation;

#[cfg(test)]
mod tests;
