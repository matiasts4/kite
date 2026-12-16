//! First-party feed-driven Visual Template Marketplace, Region Mods Gallery,
//! and lazy local pack manager for Kite Code.

pub mod catalog;
pub mod character_catalog;
pub mod character_schema;
pub mod character_store;
pub mod mod_catalog;
pub mod mod_schema;
pub mod mod_schema_v3;
pub mod mod_state;
pub mod mod_store;
pub mod preview_images;
pub mod schema;
pub mod store;
pub mod surface_tree;
pub mod version;
pub mod wallpaper_catalog;
pub mod wallpaper_schema;
pub mod wallpaper_store;

#[cfg(test)]
mod character_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod wallpaper_tests;
