import React, { useState } from 'react';
import {
  PixelFxArgosStage,
  PixelFxPackStage,
  type ArgosPixelFxState,
  type CharacterRenderEngine,
} from '../../../../components/pixelfx/PixelFxCharacterStage';
import type { PixelFxBudgetMode } from '../../../../components/pixelfx/PixelFxSprite';
import {
  KITE_PIXELFX_MANIFEST,
  KITE_PIXELFX_TOTAL_BYTES,
  type KitePixelFxId,
} from '../../../../lib/pixelfx/kitePixelFxManifest.generated';
import { KITE_CHARACTERS_V2_TOTAL_BYTES } from '../../../../lib/pixelfx/kiteCharactersManifest.generated';
import { KITE_PROWL_V3_TOTAL_BYTES } from '../../../../lib/pixelfx/kiteProwlManifest.generated';
import {
  getCharacterPackArchetypeMeta,
  useAvailableCharacterPresets,
  useInstalledCharacterPacks,
} from '../../../../lib/pack/characterPackRegistry';
import type {
  PackPixelArchetype,
  PackPixelPreset,
} from '../../../../lib/pack/packPixelPack';
import type { PackPixelState } from '../../../../lib/packCharacters';
import { CompareScene, SceneButton, type CompareView } from '../../frame';

const ARGOS_STATES: { id: ArgosPixelFxState; label: string }[] = [
  { id: 'listening', label: 'Listening' },
  { id: 'thinking', label: 'Thinking' },
  { id: 'speaking', label: 'Speaking' },
  { id: 'connecting', label: 'Connecting' },
  { id: 'idle', label: 'Idle' },
  { id: 'error', label: 'Error' },
];

const PACK_STATES: { id: PackPixelState; label: string }[] = [
  { id: 'working', label: 'Working' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'needs_you', label: 'Needs You' },
  { id: 'done', label: 'Done' },
  { id: 'issue', label: 'Issue' },
  { id: 'retired', label: 'Retired' },
];

const PACK_ROSTER: readonly {
  archetype: PackPixelArchetype;
  name: string;
  role: string;
  defaultState: PackPixelState;
}[] = [
  { archetype: 'coordinator', name: 'Coordinator', role: 'Argos · Obsidian & Gold', defaultState: 'working' },
  { archetype: 'alpha', name: 'Alpha', role: 'Timber Wolf · Amber Gaze', defaultState: 'working' },
  { archetype: 'tracker', name: 'Tracker', role: 'Sighthound · Cyan Optics', defaultState: 'working' },
  { archetype: 'hunter', name: 'Hunter', role: 'Doberman · Violet Focus', defaultState: 'needs_you' },
  { archetype: 'sentinel', name: 'Sentinel', role: 'Belgian Shepherd · Emerald', defaultState: 'done' },
  { archetype: 'arctic', name: 'Scout', role: 'Arctic Wolf · Frost Blue', defaultState: 'issue' },
  { archetype: 'watcher', name: 'Watcher', role: 'Nocturnal Wolf · Moonlit', defaultState: 'waiting' },
];

const CORE_PACK_ROWS: readonly {
  preset: PackPixelPreset;
  label: string;
  fps: number;
  bytes: number;
}[] = [
  { preset: 'pack', label: 'chars/* (42 The Pack V4 48×48)', fps: 8, bytes: KITE_CHARACTERS_V2_TOTAL_BYTES },
  { preset: 'prowl', label: 'prowl/* (42 Side Prowl V4 64×48)', fps: 10, bytes: KITE_PROWL_V3_TOTAL_BYTES },
];

const BUDGET_MODES: { id: PixelFxBudgetMode; label: string; fpsLabel: string }[] = [
  { id: 'balanced', label: 'Balanced (12fps)', fpsLabel: '12 fps FX · 8 fps Char · 0 rAF' },
  { id: 'eco', label: 'Eco (6fps + Static Idle)', fpsLabel: '6 fps · idle frozen' },
  { id: 'reduced', label: 'Reduced / Static', fpsLabel: '0 fps · static frame' },
];

export const PixelFxShowcaseSection: React.FC<{ view: CompareView }> = ({ view }) => {
  const [argosState, setArgosState] = useState<ArgosPixelFxState>('listening');
  const [characterEngine, setCharacterEngine] = useState<CharacterRenderEngine>('v2-sculpted');
  const [pixelPreset, setPixelPreset] = useState<PackPixelPreset>('pack');
  const [budgetMode, setBudgetMode] = useState<PixelFxBudgetMode>('balanced');
  const [voiceLevel, setVoiceLevel] = useState(0.55);
  const [argosBurstKey, setArgosBurstKey] = useState(0);

  const [packStateMode, setPackStateMode] = useState<'mixed' | PackPixelState>('mixed');
  const [packOverrideFx, setPackOverrideFx] = useState<KitePixelFxId | null>(null);
  const [packReplayKey, setPackReplayKey] = useState(0);

  const [stressCount, setStressCount] = useState<1 | 6 | 12>(6);
  const availablePresets = useAvailableCharacterPresets({
    pack: 'The Pack',
    prowl: 'Side Prowl',
  });
  const installedPacks = useInstalledCharacterPacks();
  const bakedPackRows = [
    ...CORE_PACK_ROWS,
    ...installedPacks.map((item) => ({
      preset: item.dto.id,
      label: `${item.dto.id}/* (42 ${item.dto.name} ${item.dto.frameWidth}×${item.dto.frameHeight})`,
      fps: item.dto.fps,
      bytes: item.dto.diskSizeBytes,
    })),
  ];

  const fxKb = (KITE_PIXELFX_TOTAL_BYTES / 1024).toFixed(1);
  const coreCharsBytes = CORE_PACK_ROWS.reduce((sum, row) => sum + row.bytes, 0);
  const allCharsKb = (coreCharsBytes / 1024).toFixed(1);
  const grandTotalKb = ((KITE_PIXELFX_TOTAL_BYTES + coreCharsBytes) / 1024).toFixed(1);
  const manifestList = Object.values(KITE_PIXELFX_MANIFEST);

  return (
    <>
      {/* 12.1 Argos Assistant Structural Overhaul + PixelFX */}
      <CompareScene
        index="12.1"
        title="Argos Assistant — Legacy 24px Box vs 40×40 3/4 Animated Alpha + PixelFX"
        target="src/components/ArgosEmblemOrb.tsx & src/components/pixelfx/PixelFxCharacterStage.tsx"
        note="Upgrades BOTH the character construction (40x40 3/4 view, flowing cape, floating crown, natural blink, hue-shifted shading) AND the surrounding PixelFX (holographic pedestal, scan reticle, 7-bar pixel equalizer, glitch arcs)."
        view={view}
        labels={{
          kite: 'Legacy 24px (flat box)',
          animate: 'Pack V2 (40px 3/4) + PixelFX',
        }}
        meta={{
          kite: '24x24 front box · smooth circles',
          animate: '40x40 3/4 animated · 0 JS rAF',
        }}
      >
        {(mode) =>
          mode === 'kite' ? (
            <div className="p12-box">
              <div className="p12-argos-stage-wrap">
                <PixelFxArgosStage
                  state={argosState}
                  characterEngine="legacy-24px"
                  preset="pack"
                  size={112}
                  budgetMode="reduced"
                />
                <span className="p12-note">
                  Previous Argos rendered a flat 24×24 front-facing square sprite inside smooth vector rings.
                </span>
              </div>
            </div>
          ) : (
            <div className="p12-box" data-testid="p12-argos-pixelfx">
              <div className="p12-controls-bar">
                <span className="p12-label">State</span>
                <div className="p12-seg-group" role="group" aria-label="Argos state">
                  {ARGOS_STATES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`p12-seg-btn${argosState === s.id ? ' p12-seg-btn--active' : ''}`}
                      onClick={() => setArgosState(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p12-controls-bar">
                <span className="p12-label">Engine</span>
                <div className="p12-seg-group" role="group" aria-label="Character engine">
                  <button
                    type="button"
                    className={`p12-seg-btn${characterEngine === 'v2-sculpted' ? ' p12-seg-btn--active' : ''}`}
                    onClick={() => setCharacterEngine('v2-sculpted')}
                  >
                    PixelFX V3 (8 Packs ★)
                  </button>
                  <button
                    type="button"
                    className={`p12-seg-btn${characterEngine === 'legacy-24px' ? ' p12-seg-btn--active' : ''}`}
                    onClick={() => setCharacterEngine('legacy-24px')}
                  >
                    Legacy 24px SVG
                  </button>
                </div>

                <SceneButton
                  mode="animate"
                  variant="primary"
                  onClick={() => setArgosBurstKey((k) => k + 1)}
                >
                  Trigger Pixel Burst
                </SceneButton>
              </div>

              <div className="p12-controls-bar">
                <span className="p12-label">Pack</span>
                <div className="p12-seg-group" role="group" aria-label="Character pack preset">
                  {availablePresets.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`p12-preset-${item.id}`}
                      className={`p12-seg-btn${pixelPreset === item.id ? ' p12-seg-btn--active' : ''}`}
                      onClick={() => setPixelPreset(item.id)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p12-argos-stage-wrap">
                <PixelFxArgosStage
                  state={argosState}
                  characterEngine={characterEngine}
                  preset={pixelPreset}
                  size={136}
                  budgetMode={budgetMode}
                  voiceLevel={voiceLevel}
                  burstKey={argosBurstKey}
                  onClick={() => setArgosBurstKey((k) => k + 1)}
                />
                <label className="p12-note">
                  Voice reactivity ({Math.round(voiceLevel * 100)}%):{' '}
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={voiceLevel}
                    className="p12-slider"
                    onChange={(e) => setVoiceLevel(Number(e.target.value))}
                  />
                </label>
              </div>
            </div>
          )
        }
      </CompareScene>

      {/* 12.2 La Manada Structural Overhaul — 6 Distinct 40x40 3/4 Silhouettes + PixelFX */}
      <CompareScene
        index="12.2"
        title="La Manada — Structural Character Redesign (40×40 3/4 View + Unique Gear + PixelFX)"
        target="scripts/pixelfx/bake-kite-characters.mjs & public/assets/pixelfx/chars/*"
        note="Every archetype is rebuilt structurally in 40×40 3/4 perspective with distinct anatomy, stance, hue-shifted shading, and 8-frame pixel-by-pixel cloth/tail/prop/eye animation — paired with back/front PixelFX."
        view={view}
        labels={{
          kite: 'Legacy 24px (flat front)',
          animate: 'Pack V2 (40px 3/4) + PixelFX',
        }}
        meta={{
          kite: 'flat 24x24 symmetric boxes',
          animate: `8 packs · 336 strips · ${allCharsKb} KB`,
        }}
      >
        {(mode) =>
          mode === 'kite' ? (
            <div className="p12-pack-grid">
              {PACK_ROSTER.map((member) => {
                const state = packStateMode === 'mixed' ? member.defaultState : packStateMode;
                return (
                  <div key={`legacy-${member.archetype}`} className="p12-pack-cell">
                    <PixelFxPackStage
                      archetype={member.archetype}
                      state={state}
                      characterEngine="legacy-24px"
                      preset={pixelPreset}
                      size={76}
                      budgetMode="reduced"
                      overrideFxId={null}
                    />
                    <span className="p12-pack-cell__name">{member.name}</span>
                    <span className="p12-pack-cell__state">{state}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p12-box" data-testid="p12-pack-pixelfx">
              <div className="p12-controls-bar">
                <span className="p12-label">State</span>
                <div className="p12-seg-group" role="group" aria-label="Pack state filter">
                  <button
                    type="button"
                    className={`p12-seg-btn${packStateMode === 'mixed' ? ' p12-seg-btn--active' : ''}`}
                    onClick={() => {
                      setPackOverrideFx(null);
                      setPackStateMode('mixed');
                    }}
                  >
                    Live Swarm Mix
                  </button>
                  {PACK_STATES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`p12-seg-btn${packStateMode === s.id ? ' p12-seg-btn--active' : ''}`}
                      onClick={() => {
                        setPackOverrideFx(null);
                        setPackStateMode(s.id);
                        setPackReplayKey((k) => k + 1);
                      }}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                <SceneButton
                  mode="animate"
                  variant="default"
                  onClick={() => {
                    setPackOverrideFx('pack-warp');
                    setPackReplayKey((k) => k + 1);
                  }}
                >
                  Replay Warp-In
                </SceneButton>
                <SceneButton
                  mode="animate"
                  variant="ghost"
                  onClick={() => {
                    setPackOverrideFx('pack-complete');
                    setPackReplayKey((k) => k + 1);
                  }}
                >
                  Replay Done Burst
                </SceneButton>
              </div>

              <div className="p12-pack-grid">
                {PACK_ROSTER.map((member) => {
                  const state = packStateMode === 'mixed' ? member.defaultState : packStateMode;
                  const meta = getCharacterPackArchetypeMeta(pixelPreset, member.archetype);
                  return (
                    <div key={`pxfx-${member.archetype}`} className="p12-pack-cell">
                      <PixelFxPackStage
                        archetype={member.archetype}
                        state={state}
                        characterEngine={characterEngine}
                        preset={pixelPreset}
                        size={112}
                        budgetMode={budgetMode}
                        overrideFxId={packOverrideFx}
                        replayKey={packReplayKey}
                        label={`${meta.label} — ${state}`}
                      />
                      <span className="p12-pack-cell__name">{meta.label}</span>
                      <span className="p12-pack-cell__state">
                        {meta.subtitle} · {packOverrideFx ? packOverrideFx : state}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )
        }
      </CompareScene>

      {/* 12.3 Consumption & Performance Equilibrium */}
      <CompareScene
        index="12.3"
        title={`Consumption & Performance Equilibrium — 8 Packs (${allCharsKb} KB) + PixelFX (${fxKb} KB)`}
        target="scripts/pixelfx/bake-kite-*.mjs"
        note="Verify combined CPU/RAM budget across all 336 animated character strips (8 packs x 7 breeds x 6 states) + all 9 depth-layered PixelFX under 1, 6, or 12 simultaneous Swarm characters."
        view={view}
        labels={{
          kite: 'Naive Live JS Canvas Sim',
          animate: 'Kite Baked Compositor Suite',
        }}
        meta={{
          kite: 'N rAF loops · putImageData/frame',
          animate: `${grandTotalKb} KB total · 0 rAF · 0 WebGL`,
        }}
      >
        {(mode) =>
          mode === 'kite' ? (
            <div className="p12-box">
              <div className="p12-metric-grid">
                <div className="p12-metric-card">
                  <strong>{stressCount} loops</strong>
                  <span>Active JS rAF ticks @ 60Hz</span>
                </div>
                <div className="p12-metric-card">
                  <strong>{stressCount * 60}/s</strong>
                  <span>Canvas putImageData uploads</span>
                </div>
                <div className="p12-metric-card">
                  <strong>~500 KB ea</strong>
                  <span>Raw 30fps default sheets</span>
                </div>
              </div>
              <p className="p12-note">
                Running live JS particle physics + software pixel compositing per Swarm member wakes the
                main thread 60 times/sec per character, spiking CPU and laptop battery drain.
              </p>
            </div>
          ) : (
            <div className="p12-box" data-testid="p12-consumption-equilibrium">
              <div className="p12-controls-bar">
                <span className="p12-label">Budget</span>
                <div className="p12-seg-group" role="group" aria-label="PixelFX budget mode">
                  {BUDGET_MODES.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={`p12-seg-btn${budgetMode === b.id ? ' p12-seg-btn--active' : ''}`}
                      onClick={() => setBudgetMode(b.id)}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>

                <span className="p12-label">Swarm Density</span>
                <div className="p12-seg-group" role="group" aria-label="Swarm character count">
                  {([1, 6, 12] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      className={`p12-seg-btn${stressCount === cnt ? ' p12-seg-btn--active' : ''}`}
                      onClick={() => setStressCount(cnt)}
                    >
                      {cnt}x
                    </button>
                  ))}
                </div>
              </div>

              <div className="p12-metric-grid">
                <div className="p12-metric-card">
                  <strong>0 rAF / 0 WebGL</strong>
                  <span>Pure GPU transform steps()</span>
                </div>
                <div className="p12-metric-card">
                  <strong>{allCharsKb} + {fxKb} KB</strong>
                  <span>336 Strips (8 Packs) + 9 FX</span>
                </div>
                <div className="p12-metric-card">
                  <strong>{BUDGET_MODES.find((b) => b.id === budgetMode)?.fpsLabel}</strong>
                  <span>Auto-pauses on minimize</span>
                </div>
              </div>

              <div className="p12-stress-grid" data-testid="p12-stress-grid">
                {Array.from({ length: stressCount }, (_, idx) => {
                  const member = PACK_ROSTER[idx % PACK_ROSTER.length];
                  return (
                    <PixelFxPackStage
                      key={`stress-${idx}`}
                      archetype={member.archetype}
                      state={member.defaultState}
                      characterEngine={characterEngine}
                      preset={pixelPreset}
                      size={76}
                      budgetMode={budgetMode}
                    />
                  );
                })}
              </div>

              <table className="p12-table">
                <thead>
                  <tr>
                    <th>Baked Strip</th>
                    <th>Frames</th>
                    <th>FPS</th>
                    <th>Mode</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {bakedPackRows.map((row) => (
                    <tr key={row.preset}>
                      <td>{row.label}</td>
                      <td>8f ea</td>
                      <td>{row.fps} fps</td>
                      <td>loop</td>
                      <td>{(row.bytes / 1024).toFixed(1)} KB</td>
                    </tr>
                  ))}
                  {manifestList.map((entry) => (
                    <tr key={entry.id}>
                      <td>{entry.id}</td>
                      <td>{entry.frames}f</td>
                      <td>{entry.fps} fps</td>
                      <td>{entry.loop ? 'loop' : 'one-shot'}</td>
                      <td>{(entry.bytes / 1024).toFixed(1)} KB</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </CompareScene>
    </>
  );
};
