# Per-Agent PixelFX Character Avatar Picker (Built-In & Marketplace Packs)

Objective: Allow users to assign any PixelFX character (from built-in `The Pack` / `Side Prowl` or any downloaded/sideloaded Marketplace character pack such as `Kittens`, `Owls`, `Astrobots`, `Spirits`, `Anime Legends`, `Pocket Monsters`) directly as an individual agent's avatar inside `AgentAvatarCustomizer` (both Agent Settings and Create Agent), rendering cleanly across every `AgentAvatar` surface with live reactive states and graceful fallback when a pack is uninstalled.
Branch: feat/linux-port-and-remote-nodes. Test runner: `npx tsc --noEmit`, `npx vitest run src/components/AgentAvatar.test.tsx src/components/views/agents/AgentAvatarCustomizer.test.tsx src/components/views/agents/AgentChatShell.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents::tests::`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — pure UI/visual avatar configuration serialized in existing `agents.avatar` TEXT column; zero changes to MCP tools, prompt compilation (`agent_mind/`), autonomy/tool policies, routines, ESTOP, or core skills.
Does not change protected zones (`src/components/TitleBar.tsx`, `public/assets/kite-symbol.*`, `src-tauri/icons/*`).

## Specs

- **S1 — Backwards-Compatible `AvatarChoice` Character Schema & Reset Persistence**:
  - Verbatim:
    > "Okey, mira, hay una cosa también que me gustaría que trabajáramos ahora mismo es que, para los personajes, me gustaría que pudiéramos colocarlos como en para cada agente. También, quiero decir hay una parte como de customize, customize, de cada agente. Me gustaría que se pudiera seleccionar también los personajes que tengo descargados. Por ejemplo, los que hicimos ahora de píxel también agregarlos este como stack. Ahora mismo los que se pueden agregar en esta parte de, agents son como figuras y los puedes configurar. Pero también me gustaría tener la posibilidad de seleccionar estos personajes. Tal vez en un futuro solamente dejemos la, posibilidad de seleccionar personajes en lugar de tener estos estas formas."
  - Behavior:
    - Extend `AvatarChoice` in `src/components/agent-presence/types.ts` with optional `character?: { packId: string; archetype: AvatarCharacterArchetype }` and `kind?: 'companion' | 'character' | string`, preserving `form`/`swatch`/`eyes` as a seamless fallback.
    - Validate `packId` (strict lowercase slug) and `archetype` (one of the 7 archetypes) inside `deriveAvatarChoice`.
    - Persist character avatar JSON through existing `agents.avatar` TEXT column; fix `update_agent_profile` in `src-tauri/src/agents.rs` to check key presence (`has_avatar_key`) so passing `"avatar": null` clears the stored avatar cleanly while omitting `"avatar"` preserves it.
    - Sync `AgentSettingsTab` `customAvatar` state whenever `settingsDraft.avatar` or `agentId` changes so switching agents or clicking Revert never displays stale avatars.
  - Checks: `AgentAvatar.test.tsx`, `cargo test --bin kite-code -- agents::tests::update_agent_profile_updates_and_resets_avatar`.

- **S2 — Reactive PixelFX Character Rendering Across All `AgentAvatar` Surfaces**:
  - Behavior:
    - Update `src/components/AgentAvatar.tsx` to subscribe to `useCharacterPackRegistryVersion()` and `usePixelFxBudget()`.
    - When `avatar.kind === 'character'` and `avatar.character` references an installed or built-in pack (`pack`, `prowl`, or any dynamic pack registered in `characterPackRegistry`), render `<PixelCharacterV2Sprite>` inside a square `size × size` frame (`prowl` 64×48 centered cleanly without distortion), mapping `idle -> waiting`, `running -> working`, `needsYou -> needs_you`, `error -> issue`, and poke/greeting/excited -> `done`.
    - Keep small idle avatars (`size < 36 && state === 'idle' && !isInteractive`) static (`budgetMode="reduced"`) for zero idle animation churn; animate active/card/hero/poked avatars via user PixelFX budget and honor `prefers-reduced-motion` + minimized-window pause.
    - Render matching status indicator badge dot (`data-avatar-badge="true"`) when `variant !== 'hero' && state !== 'idle'`.
    - Fall back seamlessly to `CompanionPresenceSvg` (zero broken images or 404s) if the referenced Marketplace pack is not currently installed.
  - Checks: `AgentAvatar.test.tsx`, `AgentChatShell.test.tsx`, live WebView2 desktop verification.

- **S3 — Agent Avatar Studio (`Characters` | `Shapes`) with Live Downloaded Pack Picker & Marketplace Link**:
  - Behavior:
    - Add a clean mode switcher (`Characters` | `Shapes` / `Personajes` | `Formas`) inside `AgentAvatarCustomizer.tsx`, opening directly on `Characters` when the agent already uses a character avatar and on `Shapes` otherwise.
    - Under **Characters**, display a live pack selector strip listing built-in `The Pack` and `Side Prowl` plus every downloaded/sideloaded Marketplace character pack (reactive via `useAvailableCharacterPresets`), paired with a `+ Marketplace` deep-link button (`openMarketplace({ pillar: 'characters', subTab: 'gallery' })`).
    - Render a 7-character grid for the active pack with live PixelFX sprites and pack-specific character names/subtitles (e.g. `Goku`, `Naruto`, `Pikachu`, `Argos Lead`), live 84px preview well supporting `Idle` / `Working` / `Alert` / `Poke`, `Shuffle` across available characters, summary title `"{Character} · {Pack}"`, and an uninstalled-pack fallback hint when applicable.
    - Selecting any geometric shape/eye/accessory/aura/colour under **Shapes** switches cleanly back to `kind: 'companion'` (clearing `character`).
    - Provide full EN + neutral ES i18n copy in `src/lib/i18n/messages/agentConfigSkills.ts` and semantic-token CSS in `src/components/agent-presence/agent-presence.css` (zero hardcoded hex colors, zero arbitrary px radii).
  - Checks: `AgentAvatarCustomizer.test.tsx`, `npx tsc --noEmit`, `npm run verify:design`, live WebView2 verification (Dark `1366×840` + Light `960×680`) + Independent Sentinel audit.

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (persisted agents.avatar JSON schema & null reset)`, route: `inline`): Extend `AvatarChoice` & `deriveAvatarChoice` in `types.ts`, fix `has_avatar_key` null reset in `src-tauri/src/agents.rs`, and sync `customAvatar` on draft/agent switches in `AgentSettingsTab.tsx`.
- [x] **T2** (`S2`, Risk: `item 3 (shared AgentAvatar rendered across sidebar, roster, chat, groups, usage, plugins)`, route: `inline`): Implement reactive PixelFX character rendering, status badge, poke animation, reduced-motion safety, and uninstalled-pack fallback in `AgentAvatar.tsx` and `agent-presence.css`.
- [x] **T3** (`S3`, Risk: `item 3 (AgentAvatarCustomizer studio UI + Marketplace deep-link + i18n)`, route: `inline`): Add `Characters` | `Shapes` mode switcher, built-in + installed pack selector, 7-character live grid, Marketplace deep-link, character shuffle, and EN/ES i18n in `AgentAvatarCustomizer.tsx`, `agent-presence.css`, and `agentConfigSkills.ts`.
- [x] **T4** (`S1..S3`, Risk: `none`, route: `inline`): Add Vitest coverage (`AgentAvatar.test.tsx`, `AgentAvatarCustomizer.test.tsx`) and Rust unit test in `src-tauri/src/agents.rs`.
- [x] **T5** (`S1..S3`, Risk: `item 3 (Tier 3 quality gate & live desktop visual verification)`, route: `inline` + `delegated verifier`): Run `tsc --noEmit`, Vitest, scoped Cargo test, `verify:ipc`, `verify:design`, `audit-references`, `build:vite`, live WebView2 capture (Dark `1366×840` + Light `960×680`), and Independent Sentinel audit.

## Log

- **L1 (2026-12-13)**:
  > "Okey, mira, hay una cosa también que me gustaría que trabajáramos ahora mismo es que, para los personajes, me gustaría que pudiéramos colocarlos como en para cada agente. También, quiero decir hay una parte como de customize, customize, de cada agente. Me gustaría que se pudiera seleccionar también los personajes que tengo descargados. Por ejemplo, los que hicimos ahora de píxel también agregarlos este como stack. Ahora mismo los que se pueden agregar en esta parte de, agents son como figuras y los puedes configurar. Pero también me gustaría tener la posibilidad de seleccionar estos personajes. Tal vez en un futuro solamente dejemos la, posibilidad de seleccionar personajes en lugar de tener estos estas formas."
  - Audited `AgentAvatar`, `AgentAvatarCustomizer`, `AgentSettingsTab`, `AgentCreatePane`, `characterPackRegistry`, and `src-tauri/src/agents.rs`. Confirmed `agents.avatar` already stores arbitrary JSON text cleanly; also identified two subtle pre-existing gaps (`update_agent_profile` skipping `avatar: null` reset and `AgentSettingsTab` not re-syncing `customAvatar` across agent switches) to fix cleanly alongside the feature.
- **L2 (2026-12-13)**:
  - Completed `T1..T5`: extended `AvatarChoice` (`kind: 'character'`, `character: { packId, archetype }`) with strict slug/archetype validation and geometric companion fallback; wired reactive `PixelCharacterV2Sprite` rendering across `AgentAvatar.tsx` (status badge, poke celebration, `prowl` 64×48 aspect fit, static small-idle budget, reduced-motion safety, graceful fallback when uninstalled); added `Characters` | `Shapes` mode switcher, built-in + installed Marketplace pack selector, `+ Marketplace` deep-link, 7-character live grid, and character shuffle to `AgentAvatarCustomizer.tsx`; fixed `AgentSettingsTab.tsx` avatar re-sync across agent switches/reverts, `characterPackRegistry.ts` unhandled rejection guard for partial mocks, and `src-tauri/src/agents.rs` `has_avatar_key` null reset.
  - Verification: `npx tsc --noEmit` (0 errors), Vitest (`AgentAvatar.test.tsx`, `AgentAvatarCustomizer.test.tsx`, `AgentChatShell.test.tsx` = 39/39; `AgentSettingsTab.test.tsx` = 20/20), `cargo test --bin kite-code -- agents::tests::update_agent_profile_persists_character_avatar_and_resets_on_null` (1/1), `cargo build --bin kite-code` (pass), `npm run build:vite` (pass, 55.66s), `verify:ipc` (pass), `verify:design` (0 errors, 0 warnings in `agent-presence.css`), `audit-references --check` (0 leaks), live WebView2 E2E (`+ Marketplace` deep-link -> `Anime Legends` ZIP install -> `Goku · Anime Legends` in Working state -> Save -> 4/4 live Goku avatars across sidebar/header/summary/studio, 0 errors), and Independent Tier 3 Sentinel (`gemini-4-neon`) verdict **`APPROVE`** across all 4 captures (Dark `1366×840` + Light `960×680`) and code/persistence audit.
