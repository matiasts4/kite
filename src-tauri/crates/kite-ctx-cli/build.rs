#[cfg(windows)]
fn embed_windows_metadata() {
    use std::env;
    use std::fs;
    use std::path::PathBuf;

    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=kite-ctx.exe.manifest");

    if env::var_os("CARGO_CFG_WINDOWS").is_none() {
        return;
    }

    let major = env::var("CARGO_PKG_VERSION_MAJOR").unwrap_or_else(|_| "0".into());
    let minor = env::var("CARGO_PKG_VERSION_MINOR").unwrap_or_else(|_| "0".into());
    let patch = env::var("CARGO_PKG_VERSION_PATCH").unwrap_or_else(|_| "0".into());
    let pkg_version =
        env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| format!("{major}.{minor}.{patch}"));

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR missing"));
    let manifest_dir =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
    let manifest_src = manifest_dir.join("kite-ctx.exe.manifest");
    let manifest_dst = out_dir.join("kite-ctx.exe.manifest");
    fs::copy(&manifest_src, &manifest_dst)
        .expect("failed to copy kite-ctx.exe.manifest to OUT_DIR");

    let rc_contents = format!(
        r#"1 VERSIONINFO
FILEVERSION {major},{minor},{patch},0
PRODUCTVERSION {major},{minor},{patch},0
FILEFLAGSMASK 0x3fL
FILEFLAGS 0x0L
FILEOS 0x40004L
FILETYPE 0x1L
FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904b0"
        BEGIN
            VALUE "CompanyName", "Kite Code\0"
            VALUE "FileDescription", "kite-ctx - Zero-ML Context Optimization CLI and Compact MCP Server\0"
            VALUE "FileVersion", "{major}.{minor}.{patch}.0\0"
            VALUE "InternalName", "kite-ctx\0"
            VALUE "LegalCopyright", "Copyright (c) 2026 Kite Code Contributors (Apache-2.0)\0"
            VALUE "OriginalFilename", "kite-ctx.exe\0"
            VALUE "ProductName", "kite-ctx\0"
            VALUE "ProductVersion", "{pkg_version}\0"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x409, 1200
    END
END

1 24 "kite-ctx.exe.manifest"
"#
    );

    let rc_path = out_dir.join("kite-ctx.rc");
    fs::write(&rc_path, rc_contents).expect("failed to write kite-ctx.rc");

    embed_resource::compile(&rc_path, embed_resource::NONE)
        .manifest_required()
        .expect("failed to compile Windows VERSIONINFO resource for kite-ctx");
}

fn main() {
    #[cfg(windows)]
    embed_windows_metadata();
}
