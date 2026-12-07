//! First-party feed-driven Visual Template Marketplace and lazy local pack manager.

pub mod catalog;
pub mod commands;
pub mod mod_catalog;
pub mod mod_commands;
pub mod mod_schema;
pub mod mod_state;
pub mod mod_store;
pub mod preview_images;
pub mod schema;
pub mod store;

#[cfg(test)]
mod tests;
