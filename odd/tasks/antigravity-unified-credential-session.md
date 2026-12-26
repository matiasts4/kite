# Antigravity Unified Credential Target & Session Environment Fix

Objective: Restore reliable Antigravity session detection, quota/identity enrichment, model-picker auth state, Account Vault saving/switching/rollback, IDE `state.vscdb` discovery, and inline `Save session` error/status feedback after Antigravity's migration from Windows Credential Manager target `gemini:antigravity` to `gemini:antigravity-unified`.
Branch: `feat/linux-port-and-remote-nodes`.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 quota::antigravity account_switcher::`, `npx vitest run src/components/quota/UnifiedAccountSync.test.tsx src/components/quota/GuidedLoginLaunch.test.tsx src/lib/accounts/accountVaultStore.test.ts`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Risk: item 2 (Security — reads/writes/deletes Antigravity OAuth credentials in Windows Credential Manager), item 3 (Shared Contracts — updates shared `quota::antigravity::credentials` helpers, `accountSource`, and `state_vscdb_candidates` consumed by `account_switcher`, `quota`, `chat::models`, `session`, and `terminal::spawn`).
Agent Impact: none — does not alter agent MCP tools, `agent_mind/` prompt compilation, autonomy/tool policies, routines, ESTOP/safety contracts, or core agent skills.
Does not change protected zones (`TitleBar.tsx` / 3-column shell chrome).

## Specs

- **S1 — Dual-target Antigravity credential support (`gemini:antigravity-unified` + legacy `gemini:antigravity`)**:
  - Verbatim:
    > "conecto la nueva cuenta, de anterior. La estoy usando a la perfección. Eh, no me la está permitiendo guardar automáticamente. Le vuelvo con save, save session y no, no hace nada. Verifica completamente. Inició solamente sesión en Anti-Gravity como tal, en la aplicación. No me he metido por CRI."
    > "Sí, por supuesto, tenemos que llegar a corregir y mejorar todo el entorno. Que sea con respecto a las sesiones y demás. Así que bueno, eso es, hace el fix."
  - Behavior:
    - Define `ANTIGRAVITY_UNIFIED_CRED_TARGET = "gemini:antigravity-unified"`, `ANTIGRAVITY_LEGACY_CRED_TARGET = "gemini:antigravity"`, ordered `ANTIGRAVITY_CRED_TARGETS`, and matching Win32 `user_name` constants (`"antigravity-unified"` / `"antigravity"`).
    - Reading checks `gemini:antigravity-unified` first (returning `("...", "gemini:antigravity-unified")` if non-empty, even when corrupt so stale legacy accounts never mask a corrupt active unified slot) and falls back to `gemini:antigravity` only when the unified slot is missing or blank.
    - Parsing preserves `source` truthfully (`parse_antigravity_credential_blob_with_source`), and `parse_antigravity_credential_blob` infers `"gemini:antigravity-unified"` when JSON contains `"unified": true`, else `"gemini:antigravity"` for backwards compatibility.
    - Writing resolves the target via `resolve_antigravity_write_target_with`: writes `gemini:antigravity-unified` when the unified entry exists, `~/.gemini/antigravity-unified-session` exists, or the blob declares `"unified": true`; otherwise writes `gemini:antigravity`. When writing to the unified target, ensures `"unified": true` is present in valid JSON blobs before enforcing the 2560-byte Win32 limit.
    - Deleting removes both `gemini:antigravity-unified` and `gemini:antigravity` (treating Win32 `ERROR_NOT_FOUND` `1168` as success) without removing `~/.gemini/antigravity-unified-session` so target selection survives rollback and re-login.
    - `google_identity_is_antigravity_owned` accepts `gemini:antigravity-unified`, `gemini:antigravity`, and `Antigravity IDE`.
    - `storage_helpers::probe_live_provider_identity`, `credentials::enrich_antigravity_identity`, `account_switcher::commands::{build_antigravity_auth_telemetry, detect_antigravity_cli_account, start_account_login_flow_with}`, `storage.rs` diagnostics, and `chat/provider_env.rs` report the active credential target truthfully instead of hardcoding `gemini:antigravity`.
    - Keep vault profile filename `gemini_antigravity_cred.json` unchanged so existing saved profiles remain valid with zero destructive migration.
  - Checks: Unit tests in `src-tauri/src/quota/antigravity_tests.rs` and `src-tauri/src/account_switcher/tests.rs`.

- **S2 — Discover `Antigravity IDE` `state.vscdb` paths cleanly**:
  - Behavior:
    - Add `Antigravity IDE/User/globalStorage/state.vscdb` alongside `Antigravity/User/globalStorage/state.vscdb` for Windows (`%APPDATA%`), Linux (`~/.config`), and macOS (`~/Library/Application Support`) in `state_vscdb_candidates_in(home, appdata)`.
    - Order existing candidates by modification time descending (deterministic candidate order on ties) in both `find_existing_state_vscdb()` and `read_antigravity_ide_identity()` so newer IDE installs take precedence over stale leftovers.
  - Checks: Unit tests in `src-tauri/src/quota/antigravity_tests.rs`.

- **S3 — Inline `Save session` error and success feedback in `AccountVault`**:
  - Behavior:
    - Manual saves triggered from the bottom `.qt-save` row surface failure and success feedback inline directly below the `Save session` controls using existing `.qt-banner` tokens (`data-tone="error"` / `data-tone="ok"`), avoiding silent-looking failures when the top banner is scrolled out of view.
    - Inline manual feedback clears on provider change, input edit (for error), starting another save, or when global `vault.error`/`vault.notice` clears.
    - Keep the existing top `role="alert"` banner intact without duplicating `role="alert"`.
  - Checks: Vitest test in `src/components/quota/UnifiedAccountSync.test.tsx`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 2, item 3`, route: `inline`): Add focused RED unit tests covering unified credential parsing/source detection, write-target resolution, unified JSON preparation, `google_identity_is_antigravity_owned`, `state_vscdb_candidates_in` / newest-mtime ordering, and `Save session` inline error visibility.
- [x] **T2** (`S1`, `S2`, Risk: `item 2, item 3`, route: `inline`): Implement dual-target Antigravity credential helpers in `src-tauri/src/quota/antigravity/credentials.rs`, update `state_vscdb_candidates` / `find_existing_state_vscdb` / `read_antigravity_ide_identity`, and propagate dynamic source labels across `storage_helpers.rs`, `storage.rs`, `commands.rs`, and `provider_env.rs`.
- [x] **T3** (`S3`, Risk: `none`, route: `inline`): Render inline manual save error/success feedback inside `.qt-save` in `src/components/views/settings/AccountVault.tsx`.
- [x] **T4** (`S1`, `S2`, `S3`, Risk: `item 2, item 3`, route: `inline`): Run scoped Rust tests, targeted Vitest tests, `tsc --noEmit`, `verify:ipc`, `verify:design`, and `audit-references.mjs --check`; update ODD log and Kite memory closeout.

## Log

- **L1 (2026-12-26)**:
  > "¿Cuál es cierto problema en toda la parte de las configuraciones y baúl de, de cuentas básicamente? Porque bueno, conecto la nueva cuenta, de anterior. La estoy usando a la perfección. Eh, no me la está permitiendo guardar automáticamente. Le vuelvo con save, save session y no, no hace nada. Verifica completamente. Inició solamente sesión en Anti-Gravity como tal, en la aplicación. No me he metido por CRI. Pero, deberías poder revisarlo."
- **L2 (2026-12-26)**:
  > "Sí, por supuesto, tenemos que llegar a corregir y mejorar todo el entorno. Que sea con respecto a las sesiones y demás. Así que bueno, eso es, hace el fix."
- **L3 (2026-12-26)**: Root cause verified live on Windows: `gemini:antigravity` is missing (`err=1168`), while `gemini:antigravity-unified` exists (`655` bytes, `user=antigravity-unified`, `unified: true`, matching `token` + `id_token_email` schema) alongside 0-byte `~/.gemini/antigravity-unified-session`. `%APPDATA%\Antigravity\User\globalStorage\state.vscdb` is absent while `%APPDATA%\Antigravity IDE\User\globalStorage\state.vscdb` exists (`270336` bytes).
- **L4 (2026-12-26)**: Verified GREEN:
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 quota::antigravity account_switcher::` -> `ok. 64 passed; 0 failed` (after observed RED compile failure for missing unified helpers).
  - `npx vitest run src/components/quota/UnifiedAccountSync.test.tsx` -> `7 passed; 0 failed` (after observed RED failure on inline `.qt-save` feedback); added `primaryResetAt: null, timeUntilResetMs: null` to the mock object afterward to satisfy `tsc --noEmit`.
  - `npx vitest run src/components/quota/GuidedLoginLaunch.test.tsx src/lib/accounts/accountVaultStore.test.ts src/components/views/settings/QuotasTab.test.tsx` -> `3 passed (25 tests)`.
  - `npx tsc --noEmit` -> exit 0.
  - `npm run verify:ipc` -> `PASS` (0 new broken IPC contracts).
  - `npm run verify:design` -> `PASS` (`Errors: 0` after compacting `commands.rs` back under its 3156-line legacy baseline).
  - `node .kite/sanitizer/audit-references.mjs --check` -> `AUDIT CLEAN` (363 files, 0 leaks).
  - Live desktop runtime verification (`kite-code` rebuild/restart + checking `ModelPickerPopover` & `Save session` against the rebuilt binary) remains pending the user rebuilding/restarting the app.
