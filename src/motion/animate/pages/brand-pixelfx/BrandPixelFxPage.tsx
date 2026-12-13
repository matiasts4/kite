import type { CompareView } from '../../frame';
import { PixelFxShowcaseSection } from './PixelFxShowcaseSection';
import { KITE_PIXELFX_TOTAL_BYTES } from '../../../../lib/pixelfx/kitePixelFxManifest.generated';
import { KITE_CHARACTERS_V2_TOTAL_BYTES } from '../../../../lib/pixelfx/kiteCharactersManifest.generated';
import { KITE_PROWL_V3_TOTAL_BYTES } from '../../../../lib/pixelfx/kiteProwlManifest.generated';
import { useInstalledCharacterPacks } from '../../../../lib/pack/characterPackRegistry';
import './brandPixelFx.css';

export function BrandPixelFxPage({ view }: { view: CompareView }) {
  const installedPacks = useInstalledCharacterPacks();
  const fxKb = (KITE_PIXELFX_TOTAL_BYTES / 1024).toFixed(1);
  const packKb = (KITE_CHARACTERS_V2_TOTAL_BYTES / 1024).toFixed(1);
  const prowlKb = (KITE_PROWL_V3_TOTAL_BYTES / 1024).toFixed(1);
  const coreTotalKb = (
    (KITE_PIXELFX_TOTAL_BYTES + KITE_CHARACTERS_V2_TOTAL_BYTES + KITE_PROWL_V3_TOTAL_BYTES) /
    1024
  ).toFixed(1);

  return (
    <div className="p12-page" data-testid="p12-brand-pixelfx-page">
      <section className="p12-intro-hero">
        <span className="alab-eyebrow">12 · Pack V4 & PixelFX Studio</span>
        <h2>High-Res Built-In Core (48×48 · 64×48) + Downloadable Character Marketplace</h2>
        <p>
          Lean core bundle with <code>The Pack</code> (<code>48×48</code> 3/4, <code>{packKb} KB</code> / 42
          strips) and <code>Pack · Side Prowl</code> (<code>64×48</code> quadruped stride,{' '}
          <code>{prowlKb} KB</code> / 42 strips) paired with 9 depth-layered 12-fps baked PixelFX (
          <code>{fxKb} KB</code>) = <code>{coreTotalKb} KB</code> base footprint — plus{' '}
          <code>{installedPacks.length}</code> installed Marketplace character pack(s) loaded lazily on demand
          with <code>0</code> JS <code>rAF</code> loops and <code>0</code> WebGL contexts.
        </p>
        <ul className="p12-badges-list">
          <li className="p12-badge-pill p12-badge-pill--highlight">The Pack 48×48 ({packKb} KB / 42 strips)</li>
          <li className="p12-badge-pill p12-badge-pill--highlight">Side Prowl 64×48 ({prowlKb} KB / 42 strips)</li>
          <li className="p12-badge-pill">+{installedPacks.length} Installed Marketplace Packs</li>
          <li className="p12-badge-pill">9 Depth PixelFX ({fxKb} KB) · 0 JS rAF · 0 WebGL</li>
        </ul>
      </section>

      <PixelFxShowcaseSection view={view} />
    </div>
  );
}
