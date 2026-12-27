import React, { useMemo } from 'react';
import { Sparkles, X } from 'lucide-react';
import { setShared } from '../../../lib/extensions/extensionSharedBus';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useCharacterPackRegistryVersion } from '../../../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../../../lib/pack/studio3dCharacterPacks';
import { mapKiteArchetypeToPixel } from '../../../lib/pack/packPixelPack';
import { resolvePackCharacter } from '../../../lib/packCharacters';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../../../lib/pixelfx/pixelFxPrefs';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  type BakedCharacterPreset,
} from '../../pixelfx/PixelFxCharacterStage';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { Studio3DPackActor } from '../../ui/Studio3DPackActor';
import {
  AMBIENT_STRIP_BUS_KEY,
  ESCALATION_META,
  buildKiteVerseStudioModel,
  type AmbientCompanionActor,
} from './kiteVerseStudioModel';
import './kite-verse-mod.css';

export interface KiteVerseAmbientStripProps {
  /** Optional pre-solved actors; falls back to live ModHostContext slices when omitted. */
  actors?: readonly AmbientCompanionActor[];
  /** Optional click handler override; defaults to dispatching agent.focus / thread.focus. */
  onSelectActor?: (actor: AmbientCompanionActor) => void;
  /** Show dismiss button that sets `kite-verse.ambient-strip` to false. */
  dismissible?: boolean;
  className?: string;
}

const ICON_PROPS = { size: 14, strokeWidth: 1.5, 'aria-hidden': true as const };

function focusAmbientActor(actor: AmbientCompanionActor): void {
  if (actor.agentId) {
    dispatchModIntent(
      {
        type: 'agent.focus',
        agentId: actor.agentId,
        ...(actor.threadId ? { threadId: actor.threadId } : {}),
      },
      { explicitUserGesture: true, sourceModId: 'kite-verse' }
    );
    return;
  }
  if (actor.threadId) {
    dispatchModIntent(
      { type: 'thread.focus', threadId: actor.threadId },
      { explicitUserGesture: true, sourceModId: 'kite-verse' }
    );
  }
}

export const KiteVerseAmbientStrip: React.FC<KiteVerseAmbientStripProps> = ({
  actors: providedActors,
  onSelectActor,
  dismissible = true,
  className,
}) => {
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const liveAsks = useModHostSlice('asks');
  const [storedPreset] = usePackPixelPreset();
  useCharacterPackRegistryVersion();
  const [budget] = usePixelFxBudget();
  const budgetMode = toPixelFxSpriteBudgetMode(budget);
  const isStudio3D = isStudio3DCharacterPack(storedPreset);
  const activePreset: BakedCharacterPreset = isBakedPixelCharacterPreset(storedPreset)
    ? storedPreset
    : 'pack';

  const actors = useMemo(() => {
    if (providedActors) return providedActors;
    return buildKiteVerseStudioModel({
      agents: liveAgents,
      threads: liveThreads,
      asks: liveAsks,
    }).ambientActors;
  }, [liveAgents, liveAsks, liveThreads, providedActors]);

  const activeCount = actors.filter((a) => a.state === 'working').length;
  const alertCount = actors.filter((a) => a.state === 'urge' || a.state === 'blocked').length;

  return (
    <section
      className={['kv-ambient-strip', className].filter(Boolean).join(' ')}
      data-testid="kv-ambient-strip"
      aria-label="KiteVerse ambient companion strip"
    >
      <div className="kv-ambient-strip__rail">
        <div className="kv-ambient-strip__meta">
          <span
            className="kv-ambient-strip__badge"
            data-tone={alertCount > 0 ? 'warn' : 'ok'}
          >
            <span className="kv-ambient-strip__pulse" aria-hidden="true" />
            <span>{activeCount} live</span>
            {alertCount > 0 ? (
              <span className="kv-ambient-strip__alert">· {alertCount}!</span>
            ) : null}
          </span>
        </div>

        <div className="kv-ambient-strip__stage">
          {actors.length === 0 ? (
            <span className="kv-ambient-strip__standby" data-testid="kv-ambient-strip-empty">
              Studio quiet — companions resting on baseboard
            </span>
          ) : (
            actors.map((actor) => {
              const meta = ESCALATION_META[actor.state];
              const packMeta = resolvePackCharacter({
                name: actor.name,
                isCoordinator: actor.isCoordinator,
              });
              const archetype = mapKiteArchetypeToPixel(packMeta.id, actor.isCoordinator);

              return (
                <button
                  key={actor.id}
                  type="button"
                  className={[
                    'kv-ambient-actor',
                    `kv-ambient-actor--${actor.state}`,
                    actor.dimmed ? 'kv-seat--dimmed' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ left: `${actor.xPct}%` }}
                  data-testid={`kv-ambient-actor-${actor.id}`}
                  data-state={actor.state}
                  data-nameplate-visible={actor.showNameplate ? 'true' : 'false'}
                  title={`${actor.name} · ${meta.label}`}
                  aria-label={`${actor.name}, ${meta.label}`}
                  onClick={() => {
                    if (onSelectActor) {
                      onSelectActor(actor);
                    } else {
                      focusAmbientActor(actor);
                    }
                  }}
                >
                  {actor.speechBubble ? (
                    <span
                      className={`kv-ambient-bubble kv-ambient-bubble--${meta.tone}`}
                      data-testid={`kv-ambient-bubble-${actor.id}`}
                    >
                      {actor.speechBubble}
                    </span>
                  ) : null}

                  <span className="kv-ambient-actor__sprite" aria-hidden="true">
                    {isStudio3D ? (
                      <Studio3DPackActor
                        presetId={storedPreset}
                        archetype={archetype}
                        pixelState={meta.pixelState}
                        size={28}
                        mode="snapshot"
                      />
                    ) : (
                      <PixelCharacterV2Sprite
                        archetype={archetype}
                        state={meta.pixelState}
                        preset={activePreset}
                        size={28}
                        budgetMode={budgetMode}
                      />
                    )}
                    {actor.graduating ? (
                      <span className="kv-ambient-actor__grad" title="Graduated">
                        <Sparkles {...ICON_PROPS} />
                      </span>
                    ) : null}
                  </span>

                  {actor.showNameplate ? (
                    <span
                      className={`kv-ambient-nameplate kv-ambient-nameplate--${meta.tone}`}
                      data-testid={`kv-ambient-nameplate-${actor.id}`}
                    >
                      <span
                        className={`kv-state-dot kv-state-dot--${actor.state}`}
                        aria-hidden="true"
                      />
                      <span className="kv-ambient-nameplate__text">{actor.name}</span>
                      <span className="kv-ambient-nameplate__state">
                        · {meta.shortLabel.toLowerCase()}
                      </span>
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
          <div className="kv-ambient-strip__baseboard" aria-hidden="true" />
        </div>

        {dismissible ? (
          <button
            type="button"
            className="kv-ambient-strip__close"
            data-testid="kv-ambient-strip-close"
            title="Hide 72px ambient strip"
            aria-label="Hide ambient strip"
            onClick={() => setShared(AMBIENT_STRIP_BUS_KEY, false)}
          >
            <X {...ICON_PROPS} />
          </button>
        ) : null}
      </div>
    </section>
  );
};

export default KiteVerseAmbientStrip;
