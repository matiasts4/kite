//! First-party feed-driven Visual Template Marketplace and lazy local pack manager.
//!
//! Pure schemas, catalogs, and storage live in workspace crate `kite-templates`.
//! Thin submodule shims below bind default-root operations to `crate::persist::roaming_app_dir()`
//! so `kite-code` tests stay isolated from real `%APPDATA%`.

pub mod commands;
pub mod mod_commands;
pub use kite_templates::{mod_schema, schema, version};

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

#[cfg(test)]
mod tests;
