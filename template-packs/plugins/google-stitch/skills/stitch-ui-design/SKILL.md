---
name: stitch-ui-design
description: "Trigger: stitch, ui design, prototype, design variants, DESIGN.md, screen mockup. Design->Approve->Translate UI workflow using Google Stitch MCP and RightDock Show."
license: Apache-2.0
metadata:
  author: "Kite Code"
  version: "1.0"
---

## Activation Contract

Load when designing, redesigning, or prototyping UI screens with the installed `google-stitch` MCP plugin and RightDock `Show`.

## Hard Rules

- **Never fetch raw Stitch `downloadUrl` via `curl` or unauthenticated HTTP**: always use `node "${PLUGIN_ROOT}/scripts/stitch-assets.mjs" fetch-screen`, which calls Stitch MCP `download_file` through Kite's local MCP Hub loopback proxy.
- **Never leak secrets**: never read or echo `STITCH_API_KEY` or `.config.json`.
- **Never copy-paste raw Stitch output into production**: generated HTML/Tailwind CDN is for sandboxed preview only; translate the approved design into modular React/TSX using the target workspace's semantic CSS tokens and radius/height rules.
- **Human approval gate**: render previews in RightDock `Show` and wait for the user's explicit selection or feedback before writing application code.

## Decision Gates

| Need | Action |
|---|---|
| First screen or new feature in workspace | Export `.stitch/DESIGN.md` with `stitch-assets.mjs export-design-md`, then call `create_design_system_from_design_md` + `apply_design_system`. |
| Generating initial concepts | Produce 2–3 distinct variants via `generate_screen_from_text` / `generate_screen_variants`. |
| Redesigning an existing screen | Include a `compare` block in `kite_show` alongside the `prototype` blocks. |
| Prototype uses Tailwind CDN or Google Fonts | Set `allowExternalAssets: true` on the `prototype` block. |

## Execution Steps

1. **Sync Workspace Tokens**:
   Run `node "${PLUGIN_ROOT}/scripts/stitch-assets.mjs" export-design-md --workspace "<cwd>"` and apply `.stitch/DESIGN.md` to Stitch (`create_design_system_from_design_md` / `apply_design_system`).
2. **Generate & Download Variants**:
   Generate 2–3 screen variants via Stitch MCP (`generate_screen_from_text` / `generate_screen_variants`). For each screen, run:
   `node "${PLUGIN_ROOT}/scripts/stitch-assets.mjs" fetch-screen --screen "<screen_name>" --thread "<thread_slug>" --plugin-data "${PLUGIN_DATA}" --variant-label "<label>"`
   Each call writes `index.html`, `preview.png`, and `meta.json` and prints a ready-to-use `prototypeBlock`.
3. **Render in RightDock Show & Wait for Approval**:
   Call `kite_show` with the `prototype` blocks (plus `compare` if redesigning) and a `choice` block for 1-click selection. Stop and wait for the user's `show_submit_answer` response (`implement` or `feedback`).
4. **Translate Approved Design**:
   Decompose the approved variant into clean, modular React/TSX components consuming the workspace's semantic tokens (zero hardcoded hex, zero arbitrary radii), then verify visually.

## Output Contract

- During Design/Preview: concise summary of synced tokens, generated variants, and the RightDock `Show` preview prompt.
- After Approval: implemented component paths, token parity confirmation, and verification results.

## References

- `scripts/stitch-assets.mjs` — Loopback MCP Hub downloader (`fetch-screen`, `export-design-md`, `list-cached`).
- `plugin.json` — `STITCH_API_KEY` and `STITCH_ENDPOINT` configuration schema.
