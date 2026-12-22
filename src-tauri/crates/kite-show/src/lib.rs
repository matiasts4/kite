//! Interactive Show Canvas backend store, strict block validation, live `.mmd`
//! blueprint hydration, explicit-approval log execution, and HTML page export.

pub(crate) mod history;
pub mod page_export;
pub mod store;
pub mod surface;
pub mod types;
pub mod validation;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod surface_tests;
