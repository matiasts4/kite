//! First-party feed-driven Visual Template Marketplace and lazy local pack manager.
//!
//! Pure schemas, catalogs, and storage live in workspace crate `kite-templates`.
//! Thin submodule shims below bind default-root operations to `crate::persist::roaming_app_dir()`
//! so `kite-code` tests stay isolated from real `%APPDATA%`.

pub mod character_commands;
pub mod commands;
pub mod mod_commands;
pub mod wallpaper_commands;
pub use kite_templates::{character_schema, mod_schema, schema, version, wallpaper_schema};

pub mod store {
    pub use kite_templates::store::*;
    use std::path::PathBuf;

    pub fn templates_dir() -> PathBuf {
        kite_templates::store::templates_dir_at(&crate::persist::roaming_app_dir())
    }

    pub fn list_installed_templates() -> Result<Vec<InstalledTemplateDto>, String> {
        kite_templates::store::list_installed_templates_in(&crate::persist::roaming_app_dir())
    }

    pub fn read_installed_template_manifest(
        id: &str,
    ) -> Result<InstalledTemplateManifestDto, String> {
        kite_templates::store::read_installed_template_manifest_in(
            &crate::persist::roaming_app_dir(),
            id,
        )
    }

    pub fn uninstall_template_pack(
        id: &str,
        active_template_id: &str,
    ) -> Result<UninstallTemplateResultDto, String> {
        kite_templates::store::uninstall_template_pack_in(
            &crate::persist::roaming_app_dir(),
            id,
            active_template_id,
        )
    }
}

pub mod catalog {
    pub use kite_templates::catalog::*;
    use kite_templates::store::InstalledTemplateDto;

    pub fn fetch_template_catalog(
        feed_url_override: Option<&str>,
    ) -> Result<TemplateCatalogFetchResult, String> {
        kite_templates::catalog::fetch_template_catalog_in(
            &crate::persist::roaming_app_dir(),
            feed_url_override,
        )
    }

    pub fn install_template_from_catalog(
        id: &str,
        feed_url_override: Option<&str>,
    ) -> Result<InstalledTemplateDto, String> {
        kite_templates::catalog::install_template_from_catalog_in(
            &crate::persist::roaming_app_dir(),
            id,
            feed_url_override,
        )
    }
}

pub mod preview_images {
    pub use kite_templates::preview_images::*;
    use std::path::PathBuf;

    pub fn gallery_previews_cache_dir() -> PathBuf {
        kite_templates::preview_images::gallery_previews_cache_dir_at(
            &crate::persist::roaming_app_dir(),
        )
    }

    pub fn read_gallery_preview_image_sync(
        kind: &str,
        id: &str,
        variant: Option<&str>,
        preview_url: Option<&str>,
        expected_sha256: Option<&str>,
    ) -> Result<Option<GalleryPreviewImageDto>, String> {
        kite_templates::preview_images::read_gallery_preview_image_in(
            &crate::persist::roaming_app_dir(),
            kind,
            id,
            variant,
            preview_url,
            expected_sha256,
        )
    }
}

pub mod mod_store {
    pub use kite_templates::mod_store::*;
    use std::path::PathBuf;

    pub fn mods_dir() -> PathBuf {
        kite_templates::mod_store::mods_dir_at(&crate::persist::roaming_app_dir())
    }

    pub fn list_installed_mods() -> Result<Vec<InstalledModDto>, String> {
        kite_templates::mod_store::list_installed_mods_in(&crate::persist::roaming_app_dir())
    }

    pub fn list_installed_mods_with_warnings() -> Result<InstalledModsInventoryDto, String> {
        kite_templates::mod_store::list_installed_mods_with_warnings_in(
            &crate::persist::roaming_app_dir(),
        )
    }

    pub fn sideload_local_mod_pack(folder_path: &str) -> Result<InstalledModDto, String> {
        kite_templates::mod_store::sideload_local_mod_pack_in(
            &crate::persist::roaming_app_dir(),
            folder_path,
        )
    }

    pub fn read_installed_mod_manifest(id: &str) -> Result<InstalledModManifestDto, String> {
        kite_templates::mod_store::read_installed_mod_manifest_in(
            &crate::persist::roaming_app_dir(),
            id,
        )
    }

    pub fn uninstall_mod_pack(id: &str) -> Result<UninstallModResultDto, String> {
        kite_templates::mod_store::uninstall_mod_pack_in(&crate::persist::roaming_app_dir(), id)
    }
}

pub mod mod_catalog {
    pub use kite_templates::mod_catalog::*;
    use kite_templates::mod_store::InstalledModDto;

    pub fn fetch_mod_catalog(
        feed_url_override: Option<&str>,
    ) -> Result<ModCatalogFetchResult, String> {
        kite_templates::mod_catalog::fetch_mod_catalog_in(
            &crate::persist::roaming_app_dir(),
            feed_url_override,
        )
    }

    pub fn install_mod_from_catalog(
        id: &str,
        feed_url_override: Option<&str>,
    ) -> Result<InstalledModDto, String> {
        kite_templates::mod_catalog::install_mod_from_catalog_in(
            &crate::persist::roaming_app_dir(),
            id,
            feed_url_override,
        )
    }
}

pub mod mod_state {
    pub use kite_templates::mod_state::*;
    use serde_json::{Map, Value};

    pub fn read_mod_state(mod_id: &str, workspace_id: Option<&str>) -> Result<ModStateDto, String> {
        kite_templates::mod_state::read_mod_state_in(
            &crate::persist::roaming_app_dir(),
            mod_id,
            workspace_id,
        )
    }

    pub fn write_mod_state(
        mod_id: &str,
        values: Map<String, Value>,
        workspace_id: Option<&str>,
    ) -> Result<ModStateDto, String> {
        kite_templates::mod_state::write_mod_state_in(
            &crate::persist::roaming_app_dir(),
            mod_id,
            values,
            workspace_id,
        )
    }

    pub fn delete_mod_state(
        mod_id: &str,
        workspace_id: Option<&str>,
    ) -> Result<DeleteModStateResultDto, String> {
        kite_templates::mod_state::delete_mod_state_in(
            &crate::persist::roaming_app_dir(),
            mod_id,
            workspace_id,
        )
    }
}

pub mod character_store {
    pub use kite_templates::character_store::*;
    use std::path::PathBuf;

    pub fn characters_dir() -> PathBuf {
        kite_templates::character_store::characters_dir_at(&crate::persist::roaming_app_dir())
    }

    pub fn list_installed_character_packs() -> Result<Vec<InstalledCharacterPackDto>, String> {
        kite_templates::character_store::list_installed_character_packs_in(
            &crate::persist::roaming_app_dir(),
        )
    }

    pub fn read_installed_character_pack(
        id: &str,
    ) -> Result<InstalledCharacterPackManifestDto, String> {
        kite_templates::character_store::read_installed_character_pack_in(
            &crate::persist::roaming_app_dir(),
            id,
        )
    }

    pub fn sideload_local_character_pack(
        folder_path: &str,
    ) -> Result<InstalledCharacterPackDto, String> {
        kite_templates::character_store::sideload_local_character_pack_in(
            &crate::persist::roaming_app_dir(),
            folder_path,
        )
    }

    pub fn uninstall_character_pack(
        id: &str,
        active_pack_id: &str,
    ) -> Result<UninstallCharacterPackResultDto, String> {
        kite_templates::character_store::uninstall_character_pack_in(
            &crate::persist::roaming_app_dir(),
            id,
            active_pack_id,
        )
    }

    pub fn resolve_character_pack_sprite_path(
        id: &str,
        rel_path: &str,
    ) -> Result<PathBuf, String> {
        kite_templates::character_store::resolve_character_pack_sprite_path_in(
            &crate::persist::roaming_app_dir(),
            id,
            rel_path,
        )
    }
}

pub mod character_catalog {
    pub use kite_templates::character_catalog::*;
    use kite_templates::character_store::InstalledCharacterPackDto;

    pub fn fetch_character_catalog(
        feed_url_override: Option<&str>,
    ) -> Result<CharacterCatalogFetchResult, String> {
        kite_templates::character_catalog::fetch_character_catalog_in(
            &crate::persist::roaming_app_dir(),
            feed_url_override,
        )
    }

    pub fn install_character_pack_from_catalog(
        id: &str,
        feed_url_override: Option<&str>,
    ) -> Result<InstalledCharacterPackDto, String> {
        kite_templates::character_catalog::install_character_pack_from_catalog_in(
            &crate::persist::roaming_app_dir(),
            id,
            feed_url_override,
        )
    }
}

pub mod wallpaper_store {
    pub use kite_templates::wallpaper_store::*;
    use std::path::PathBuf;

    pub fn wallpapers_dir() -> PathBuf {
        kite_templates::wallpaper_store::wallpapers_dir_at(&crate::persist::roaming_app_dir())
    }

    pub fn list_installed_wallpapers() -> Result<Vec<InstalledWallpaperDto>, String> {
        kite_templates::wallpaper_store::list_installed_wallpapers_in(
            &crate::persist::roaming_app_dir(),
        )
    }

    pub fn sideload_local_wallpaper_pack(
        folder_path: &str,
    ) -> Result<InstalledWallpaperDto, String> {
        kite_templates::wallpaper_store::sideload_local_wallpaper_pack_in(
            &crate::persist::roaming_app_dir(),
            folder_path,
        )
    }

    pub fn uninstall_wallpaper_pack(
        id: &str,
        active_backdrop_id: &str,
    ) -> Result<UninstallWallpaperResultDto, String> {
        kite_templates::wallpaper_store::uninstall_wallpaper_pack_in(
            &crate::persist::roaming_app_dir(),
            id,
            active_backdrop_id,
        )
    }

    pub fn resolve_wallpaper_asset_path(id: &str, rel_path: &str) -> Result<PathBuf, String> {
        kite_templates::wallpaper_store::resolve_wallpaper_asset_path_in(
            &crate::persist::roaming_app_dir(),
            id,
            rel_path,
        )
    }
}

pub mod wallpaper_catalog {
    pub use kite_templates::wallpaper_catalog::*;
    use kite_templates::wallpaper_store::InstalledWallpaperDto;

    pub fn fetch_wallpaper_catalog(
        feed_url_override: Option<&str>,
    ) -> Result<WallpaperCatalogFetchResult, String> {
        kite_templates::wallpaper_catalog::fetch_wallpaper_catalog_in(
            &crate::persist::roaming_app_dir(),
            feed_url_override,
        )
    }

    pub fn install_wallpaper_from_catalog(
        id: &str,
        feed_url_override: Option<&str>,
    ) -> Result<InstalledWallpaperDto, String> {
        kite_templates::wallpaper_catalog::install_wallpaper_from_catalog_in(
            &crate::persist::roaming_app_dir(),
            id,
            feed_url_override,
        )
    }
}

#[cfg(test)]
mod tests;
