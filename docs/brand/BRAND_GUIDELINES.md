# Kite — Brand & Logo Guidelines

## 1. The Mark (Swallowtail · Royal Cobalt)

- **Concept:** A single aerodynamic swallowtail delta wing folded along an exact 45° flight axis — capturing effortless lift, forward momentum, and autonomous orchestration in two crisp flat vector planes.
- **Format:** Pure decoupled vector SVG (`viewBox="0 0 256 256"`, zero embedded rasters, zero `<text>`, zero filters or gradients). Background-free by default so it can be placed cleanly on dark/light UI chrome, platform app-icon containers, web headers, and print.
- **Master Kit Location:** `docs/brand/kite-brand-kit/` (`svg/`, `png/`, `web/`).

| Variant | Master File | Primary Use |
| --- | --- | --- |
| Symbol (Dark UI / Default) | `svg/kite-symbol-color-dark.svg` | Desktop TitleBar, splash, dark web surfaces, favicon |
| Symbol (Light UI) | `svg/kite-symbol-color-light.svg` | Light web/print surfaces requiring deeper sapphire contrast |
| Symbol (Monochrome) | `svg/kite-symbol-black.svg` · `white.svg` · `currentColor.svg` | Print, embroidery, Android status bar, UI icons |
| Horizontal Lockup | `svg/kite-lockup-horizontal-{dark,light,black,white}.svg` | Website navbars, README headers, docs, decks |
| Stacked Lockup | `svg/kite-lockup-stacked-{dark,light}.svg` | Square social covers, event badges, splash banners |
| App Icon (Desktop Transparent) | `svg/kite-appicon-desktop-transparent.svg` · `png/kite-appicon-desktop-transparent-1024.png` | Windows & Linux taskbar/desktop (`icon.ico`, desktop PNGs — free-form 94% fill) |
| App Icon (Obsidian Tile) | `svg/kite-appicon-obsidian.svg` · `png/kite-appicon-obsidian-1024.png` | macOS Dock (`icon.icns`), Android launcher, PWA & Remotion video tile |
| App Icon (Full-Bleed Square) | `svg/kite-appicon-obsidian-square.svg` | iOS App Store & Apple Touch Icon (OS applies mask) |
| App Icon (Brand Cobalt Tile) | `svg/kite-appicon-cobalt.svg` | Secondary promotional tiles, stickers, avatars |

## 2. Clear Space & Minimum Size

- **Clear space:** Maintain a minimum clear zone equal to **25% of the symbol width** (`64` units on a `256` canvas) on all four sides — never crowd the mark against edges or text.
- **Minimum size:**

| Variant | Screen | Print |
| --- | --- | --- |
| Standalone Symbol | `16 px` (favicon) · `18 px` (TitleBar) | `6 mm` |
| Horizontal Lockup | `96 px` wide | `25 mm` wide |
| Stacked Lockup | `72 px` wide | `20 mm` wide |

## 3. Color Palette (Royal Cobalt)

| Role | Name | HEX | RGB | CMYK (approx.) | Pantone (approx.) | WCAG Contrast |
| --- | --- | --- | --- | --- | --- | --- |
| Upper Wing (Dark UI) | Royal Cobalt | `#3B82F6` | `59 130 246` | `76 47 0 4` | `2727 C` | `5.2:1` on `#0B0F14` |
| Lower Fold (Dark) / Upper (Light) | Deep Sapphire | `#1D4ED8` | `29 78 216` | `87 64 0 15` | `293 C` | `6.4:1` on `#FAFAFA` |
| Lower Fold (Light UI) | Midnight Navy | `#1E3A8A` | `30 58 138` | `78 58 0 46` | `280 C` | `10.1:1` on `#FAFAFA` |
| Primary Dark Canvas / Tile | Kite Obsidian | `#0B0F14` | `11 15 20` | `45 25 0 92` | `Black 6 C` | Canvas |
| Subtle Dark Tile Rim | Slate Hairline | `#1E293B` | `30 41 59` | `49 31 0 77` | `432 C` | Container border |
| Primary Light Canvas / Reversed | Alabaster | `#FAFAFA` | `250 250 250` | `0 0 0 2` | `Cool Gray 1 C` | Reversed mark / canvas |
| Monochrome Ink | Carbon Ink | `#111317` | `17 19 23` | `26 17 0 91` | `Black 6 C` | `17.8:1` on `#FAFAFA` |

### Approved Combinations
- **Dark surfaces (`#0B0F14`–`#161B22`):** Royal Cobalt (`#3B82F6` / `#1D4ED8`) or pure Alabaster (`#FAFAFA`).
- **Light surfaces (`#FAFAFA`–`#FFFFFF`):** Deep Sapphire (`#1D4ED8` / `#1E3A8A`), Royal Cobalt (`#3B82F6` / `#1D4ED8`), or Carbon Ink (`#111317`).
- **Brand fill (`#1D4ED8`):** Pure Alabaster (`#FAFAFA`) single-path symbol only.
- **Photography / busy backgrounds:** Place the symbol inside the Obsidian (`#0B0F14`) container tile or use solid Alabaster (`#FAFAFA`) on calm dark areas.

## 4. Typography

- **Wordmark:** Custom outlined geometric grotesque (`kite-wordmark-*.svg`) — never recreate by typing in a system font.
- **UI & Product Type:** `Geist` / `Segoe UI Variable` (UI) · `JetBrains Mono` / `Cascadia Mono` (code/terminal).

## 5. Do Not

- Do not rotate the mark away from its 45° ascending vector.
- Do not stretch, skew, or change the relative proportions inside horizontal or stacked lockups.
- Do not add drop shadows, outer glows, neon strokes, or smooth RGB gradients to the master mark.
- Do not embed a rounded-square tile inside an Android adaptive icon foreground or iOS App Store icon (use the transparent adaptive foreground or full-bleed square master).
- Do not recolor outside the approved Royal Cobalt / Obsidian / Monochrome tokens.

## 6. Legal & Clearance Note

Before formal trademark registration, run an official Nice Class **9** (downloadable software/apps) and **42** (SaaS/developer tools) image & wordmark clearance search via WIPO Global Brand Database, EUIPO/USPTO, or your local trademark office (e.g., INPI) using the flat black master `png/kite-symbol-black-1024.png`.
