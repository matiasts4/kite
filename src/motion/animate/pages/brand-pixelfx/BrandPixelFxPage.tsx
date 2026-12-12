import type { CompareView } from '../../frame';
import { PixelFxShowcaseSection } from './PixelFxShowcaseSection';
import { KITE_PIXELFX_TOTAL_BYTES } from '../../../../lib/pixelfx/kitePixelFxManifest.generated';
import { KITE_CHARACTERS_V2_TOTAL_BYTES } from '../../../../lib/pixelfx/kiteCharactersManifest.generated';
import './brandPixelFx.css';

export function BrandPixelFxPage({ view }: { view: CompareView }) {
  const fxKb = (KITE_PIXELFX_TOTAL_BYTES / 1024).toFixed(1);
  const charsKb = (KITE_CHARACTERS_V2_TOTAL_BYTES / 1024).toFixed(1);
  const totalKb = ((KITE_PIXELFX_TOTAL_BYTES + KITE_CHARACTERS_V2_TOTAL_BYTES) / 1024).toFixed(1);

  return (
    <div className="p12-page" data-testid="p12-brand-pixelfx-page">
      <section className="p12-intro-hero">
        <span className="alab-eyebrow">12 · Pack V2 & PixelFX Studio</span>
        <h2>40×40 3/4-View Pack V2 Characters & Baked PixelFX</h2>
        <p>
          Structurally rebuilt <code>40×40</code> 3/4-perspective Pack archetypes with 8-frame pixel animation (
          <code>{charsKb} KB</code> across 36 strips) paired with 9 depth-layered 12-fps baked PixelFX (
          <code>{fxKb} KB</code>) = <code>{totalKb} KB</code> grand total running on pure CSS GPU compositor transforms
          with <code>0</code> JS <code>rAF</code> loops and <code>0</code> WebGL contexts.
        </p>
        <ul className="p12-badges-list">
          <li className="p12-badge-pill p12-badge-pill--highlight">Pack V2 40×40 3/4 ({charsKb} KB / 36 strips)</li>
          <li className="p12-badge-pill">9 Depth PixelFX ({fxKb} KB back+front)</li>
          <li className="p12-badge-pill">Balanced 12fps · Eco 6fps · Off</li>
          <li className="p12-badge-pill">0 JS rAF · 0 WebGL · Auto-Pause on Minimize</li>
        </ul>
      </section>

      <PixelFxShowcaseSection view={view} />
    </div>
  );
}
