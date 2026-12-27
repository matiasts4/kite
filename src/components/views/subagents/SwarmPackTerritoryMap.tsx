import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Sparkles, Store, X } from 'lucide-react';
import {
  CommandMatrixIcon,
  LayersIcon,
  PackCrestIcon,
  RadarScanIcon,
} from '@canto-ui/icons';
import { Icon } from '../../ui/Icon';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { PACK_CHARACTERS } from '../../../lib/packCharacters';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { SubagentRun, SwarmMember, SwarmState } from '../../../types';
import { PackCharacterAvatar, PackPoseFigure, usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { useAvailableCharacterPresets } from '../../../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../../../lib/pack/studio3dCharacterPacks';
import { openMarketplace } from '../../../lib/marketplaceNav';
import { formatCompactSwarmActivity } from './swarmBoardHelpers';
import { buildSwarmLivingModel, type SwarmLivingMember, type SwarmTerritoryCell } from './swarmPackModel';
import { buildCenterlinePath, buildSwarmSpatialLayout, isSpatialMemberVisible, packIdentityProps } from './swarmSpatialLayout';
import { SwarmSpatialCanvas } from './SwarmSpatialCanvas';
import { SwarmArchiveDrawer } from './SwarmArchiveCapsule';
import './swarm-pack-territory.css';
import './swarm-spatial-canvas.css';

export interface SwarmPackTerritoryMapProps {
  swarmState: SwarmState;
  subagentRuns?: SubagentRun[] | null;
  replaySeq?: number | null;
  hideInactive?: boolean;
  onInspectWorker?: (member: SwarmMember) => void;
}

export type TerritoryLayoutMode = 'open' | 'hex';

interface PositionedCell {
  id: string;
  isCoordinator: boolean;
  title: string;
  goal: string;
  members: SwarmLivingMember[];
  total: number;
  done: number;
  aggregateTone: SwarmTerritoryCell['aggregateTone'];
  cx: number;
  cy: number;
}

interface PlacedMemberToken {
  living: SwarmLivingMember;
  x: number;
  y: number;
  crowded: boolean;
}

const HEX_R = 114;
const HEX_STRIDE = 126;
const HEX_ANGLES = [-120, -60, 0, 60, 120, 180];
const WORLD_PAD_X = 110;
const WORLD_PAD_TOP = 116;
const WORLD_PAD_BOTTOM = 84;
const COORDINATOR_CELL_ID = '__coordinator__';
const ALPHA_RIG_SIZE = 132;
const WORKER_RIG_SIZE = 118;

const RING1_AXIAL: ReadonlyArray<[number, number]> = [[0, -1], [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0]];
const BALANCED_RING1_SLOTS: Record<number, readonly number[]> = {
  1: [0],
  2: [5, 1],
  3: [0, 2, 4],
  4: [5, 1, 4, 2],
  5: [5, 0, 1, 4, 2],
};

function axialSpiralRingCoords(index: number, totalRing1: number): [number, number] {
  if (index < 6) {
    const preset = BALANCED_RING1_SLOTS[totalRing1];
    return RING1_AXIAL[preset ? preset[index] : index] ?? [0, -1];
  }
  let remaining = index - 6;
  const dirs: ReadonlyArray<[number, number]> = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
  for (let ring = 2; ring <= 8; ring += 1) {
    if (remaining >= 6 * ring) {
      remaining -= 6 * ring;
      continue;
    }
    let q = 0;
    let r = -ring;
    let step = 0;
    for (const [dq, dr] of dirs) {
      for (let k = 0; k < ring; k += 1) {
        if (step === remaining) return [q, r];
        q += dq;
        r += dr;
        step += 1;
      }
    }
  }
  return [0, 2];
}

function buildHexPath(cx: number, cy: number, radius: number): string {
  return (
    HEX_ANGLES.map((deg, idx) => {
      const rad = (deg * Math.PI) / 180;
      return `${idx === 0 ? 'M' : 'L'} ${(cx + radius * Math.cos(rad)).toFixed(1)} ${(cy + radius * Math.sin(rad)).toFixed(1)}`;
    }).join(' ') + ' Z'
  );
}

function memberSlotOffset(idx: number, count: number): [number, number] {
  if (count <= 1) return [0, -2];
  if (count === 2) return idx === 0 ? [-58, -10] : [58, -10];
  if (count === 3) return idx === 0 ? [0, -28] : idx === 1 ? [-58, 26] : [58, 26];
  if (count === 4) return [idx % 2 === 0 ? -54 : 54, idx < 2 ? -26 : 26];
  const angle = -Math.PI / 2 + (idx * Math.PI * 2) / count;
  const radius = count <= 6 ? 54 : 62;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

function statusBadgeLabel(living: SwarmLivingMember, locale: AppLocale): string {
  if (living.status === 'waiting_on') {
    return living.waitingOn
      ? translate(subagentsCampaignsMessages, 'waitingOnTarget', { target: living.waitingOn }, locale)
      : translate(subagentsCampaignsMessages, 'statusWaiting', undefined, locale);
  }
  switch (living.status) {
    case 'working':
      return translate(subagentsCampaignsMessages, 'statusWorking', undefined, locale);
    case 'needs_you':
      return translate(subagentsCampaignsMessages, 'needsYouLabel', undefined, locale);
    case 'issue':
      return translate(subagentsCampaignsMessages, 'statusIssue', undefined, locale);
    case 'done':
      return translate(subagentsCampaignsMessages, 'statusDone', undefined, locale);
    case 'retired':
      return translate(subagentsCampaignsMessages, 'statusRetired', undefined, locale);
    default:
      return translate(subagentsCampaignsMessages, 'statusStandingBy', undefined, locale);
  }
}

function localizeTerritoryCellTitle(cellId: string, rawTitle: string, locale: AppLocale): string {
  if (cellId === '_working') return translate(subagentsCampaignsMessages, 'statusWorking', undefined, locale);
  if (cellId === '_waiting') return translate(subagentsCampaignsMessages, 'statusWaiting', undefined, locale);
  if (cellId === '_resting') return translate(subagentsCampaignsMessages, 'statusStandingBy', undefined, locale);
  if (cellId === '_done') return translate(subagentsCampaignsMessages, 'statusDone', undefined, locale);
  if (cellId === '_other') return translate(subagentsCampaignsMessages, 'territoryOtherTitle', undefined, locale);
  return rawTitle;
}

function localizeCoordNowLine(nowLine: string, locale: AppLocale): string {
  if (nowLine === 'Coordinating La Manada') return translate(subagentsCampaignsMessages, 'coordNowFallback', undefined, locale);
  if (nowLine === 'Standing by') return translate(subagentsCampaignsMessages, 'statusStandingBy', undefined, locale);
  return nowLine;
}

export const SwarmPackTerritoryMap: React.FC<SwarmPackTerritoryMapProps> = ({
  swarmState,
  subagentRuns = null,
  replaySeq = null,
  hideInactive = false,
  onInspectWorker,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const waitMarkerId = `${uid}-wait-arrow`;
  const beamId = `${uid}-latest-beam`;
  const [territoryMode, setTerritoryMode] = useState<TerritoryLayoutMode>('open');
  const [pixelPreset, setPixelPreset] = usePackPixelPreset();
  const availablePresets = useAvailableCharacterPresets({
    studio3d: 'Studio 3D',
    pack: locale === 'es' ? 'La Manada' : 'The Pack',
    prowl: locale === 'es' ? 'Manada · 4 Patas' : 'Pack · Side Prowl',
  });
  const activePresetItem = useMemo(() => availablePresets.find((item) => item.id === pixelPreset) ?? availablePresets[0] ?? null, [availablePresets, pixelPreset]);
  const presetRows = useMemo<SelectMenuRow[]>(() => {
    const studioRows = availablePresets.filter((item) => item.engine === 'studio3d');
    const pixelRows = availablePresets.filter((item) => item.engine !== 'studio3d');
    return [
      ...studioRows.map((item, idx) => ({ id: item.id, title: item.name, badge: '3D', icon: <Sparkles size={12} aria-hidden="true" />, sectionTitle: idx === 0 ? 'Studio 3D' : undefined })),
      ...pixelRows.map((item, idx) => ({ id: item.id, title: item.name, badge: 'Pixel', icon: <PackCrestIcon size={12} aria-hidden="true" />, sectionTitle: idx === 0 ? (locale === 'es' ? 'Packs Pixel' : 'Pixel Packs') : undefined, ruleBefore: idx === 0 && studioRows.length > 0 })),
      { id: '__open_marketplace__', title: locale === 'es' ? 'Explorar Marketplace…' : 'Browse Marketplace…', icon: <Store size={12} aria-hidden="true" />, ruleBefore: true },
    ];
  }, [availablePresets, locale]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origPanX: number; origPanY: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const model = useMemo(() => buildSwarmLivingModel(swarmState, subagentRuns, replaySeq), [swarmState, subagentRuns, replaySeq]);
  const prefersReducedMotion = useMemo(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  useEffect(() => {
    if (!selectedCellId && !archiveOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCellId(null);
        setArchiveOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCellId, archiveOpen]);

  const spatialOrientation =
    viewportSize.w >= 660 && (viewportSize.h === 0 || viewportSize.w >= viewportSize.h * 1.05)
      ? 'horizontal'
      : 'vertical';

  const spatialLayout = useMemo(
    () => buildSwarmSpatialLayout(model, hideInactive, spatialOrientation),
    [model, hideInactive, spatialOrientation],
  );

  const hexLayout = useMemo(() => {
    const rawCells = model.territoryCells;
    const rawCoords: Array<{ cell: SwarmTerritoryCell | null; rx: number; ry: number }> = [
      { cell: null, rx: 0, ry: 0 },
      ...rawCells.map((cell, i) => {
        const [q, r] = axialSpiralRingCoords(i, rawCells.length);
        return { cell, rx: HEX_STRIDE * 1.5 * q, ry: HEX_STRIDE * Math.sqrt(3) * (r + q / 2) };
      }),
    ];

    const xs = rawCoords.map((c) => c.rx);
    const ys = rawCoords.map((c) => c.ry);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const offsetX = -minX + WORLD_PAD_X;
    const offsetY = -minY + WORLD_PAD_TOP;
    const worldW = Math.max(460, Math.round(maxX - minX + WORLD_PAD_X * 2));
    const worldH = Math.max(320, Math.round(maxY - minY + WORLD_PAD_TOP + WORLD_PAD_BOTTOM));

    const cells: PositionedCell[] = [];
    const tokens: PlacedMemberToken[] = [];
    const posByMember = new Map<string, { x: number; y: number }>();

    for (const entry of rawCoords) {
      const cx = entry.rx + offsetX;
      const cy = entry.ry + offsetY;
      if (!entry.cell) {
        const tone = model.needsYou.length > 0 ? 'warn' : model.activeWorkers.length > 0 ? 'busy' : model.isFinished ? 'ok' : '';
        cells.push({
          id: COORDINATOR_CELL_ID,
          isCoordinator: true,
          title: t('alphaLeadTitle'),
          goal: model.headline || localizeCoordNowLine(model.coordinator.nowLine, locale),
          members: [model.coordinator],
          total: model.progress.total,
          done: model.progress.done,
          aggregateTone: tone,
          cx,
          cy,
        });
        const coordPos = { x: cx, y: cy - 2 };
        posByMember.set('coordinator', coordPos);
        tokens.push({ living: model.coordinator, x: coordPos.x, y: coordPos.y, crowded: false });
        continue;
      }

      const cellMembers = entry.cell.members
        .map((k) => model.membersByKey.get(k))
        .filter((m): m is SwarmLivingMember => Boolean(m && isSpatialMemberVisible(m, hideInactive)));
      cells.push({
        id: entry.cell.id,
        isCoordinator: false,
        title: localizeTerritoryCellTitle(entry.cell.id, entry.cell.title, locale),
        goal: entry.cell.goal,
        members: cellMembers,
        total: entry.cell.total,
        done: entry.cell.done,
        aggregateTone: entry.cell.aggregateTone,
        cx,
        cy,
      });
      cellMembers.forEach((m, idx) => {
        const [dx, dy] = memberSlotOffset(idx, cellMembers.length);
        const pos = { x: cx + dx, y: cy + dy };
        posByMember.set(m.key, pos);
        tokens.push({ living: m, x: pos.x, y: pos.y, crowded: cellMembers.length > 4 });
      });
    }

    const placedKeys = new Set(tokens.map((tok) => tok.living.key));
    const stray = Array.from(model.membersByKey.values()).filter(
      (m) => !m.isCoordinator && !m.isRoleWorker && !placedKeys.has(m.key) && isSpatialMemberVisible(m, hideInactive),
    );
    stray.forEach((m, idx) => {
      const coordCell = cells[0];
      const angle = (idx * Math.PI * 2) / Math.max(1, stray.length);
      const pos = { x: coordCell.cx + Math.cos(angle) * 44, y: coordCell.cy + Math.sin(angle) * 34 };
      posByMember.set(m.key, pos);
      tokens.push({ living: m, x: pos.x, y: pos.y, crowded: true });
    });

    return { worldW, worldH, cells, tokens, posByMember };
  }, [model, hideInactive, locale, t]);

  const alphaCell = hexLayout.cells[0] ?? null;
  const activeWorldW = territoryMode === 'open' ? spatialLayout.worldW : hexLayout.worldW;
  const activeWorldH = territoryMode === 'open' ? spatialLayout.worldH : hexLayout.worldH;

  const lod: 'full' | 'mid' | 'tiny' = zoom < 0.65 ? 'tiny' : zoom < 0.95 ? 'mid' : 'full';
  const selectedCell = useMemo(
    () => hexLayout.cells.find((c) => c.id === selectedCellId) ?? null,
    [hexLayout.cells, selectedCellId],
  );

  const waitArrows = useMemo(() => {
    if (territoryMode !== 'hex') return [];
    const arrows: Array<{ id: string; d: string }> = [];
    for (const token of hexLayout.tokens) {
      if (token.living.status !== 'waiting_on' || !token.living.waitingOn) continue;
      const targetPos = hexLayout.posByMember.get(token.living.waitingOn.toLowerCase());
      if (!targetPos || Math.hypot(targetPos.x - token.x, targetPos.y - token.y) < 12) continue;
      arrows.push({
        id: `${token.living.key}->${token.living.waitingOn}`,
        d: buildCenterlinePath(token.x, token.y, targetPos.x, targetPos.y, 0.14),
      });
    }
    return arrows;
  }, [hexLayout, territoryMode]);

  const beamCurves = useMemo(() => {
    if (territoryMode !== 'hex') return [];
    const beam = model.latestBeam;
    if (!beam) return [];
    const fromPos = hexLayout.posByMember.get(beam.from) ?? hexLayout.posByMember.get('coordinator');
    if (!fromPos) return [];
    const targets = beam.to.length > 0 ? beam.to.slice(0, 4) : ['coordinator'];
    return targets
      .map((target) => {
        const toPos = hexLayout.posByMember.get(target);
        if (!toPos || (toPos.x === fromPos.x && toPos.y === fromPos.y)) return null;
        return {
          id: `${beam.seq}-${beam.from}-${target}`,
          d: buildCenterlinePath(fromPos.x, fromPos.y, toPos.x, toPos.y, 0.18),
          fromX: fromPos.x,
          fromY: fromPos.y,
          dx: toPos.x - fromPos.x,
          dy: toPos.y - fromPos.y,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [model.latestBeam, hexLayout.posByMember, territoryMode]);

  const fitScale = useMemo(() => {
    if (viewportSize.w <= 0 || viewportSize.h <= 0) return 1;
    const availW = Math.max(240, viewportSize.w - 16);
    const availH = Math.max(220, viewportSize.h - 20);
    return Math.max(0.55, Math.min(1.06, availW / activeWorldW, availH / activeWorldH));
  }, [viewportSize.w, viewportSize.h, activeWorldW, activeWorldH]);
  const effectiveScale = Number((fitScale * zoom).toFixed(3));

  const clampZoom = (next: number) => Math.max(0.55, Math.min(1.85, Number(next.toFixed(2))));
  const handleFit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };
  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom((prev) => clampZoom(prev + (e.deltaY < 0 ? 0.12 : -0.12)));
  };
  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0 || zoom <= 1) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, origPanX: pan.x, origPanY: pan.y, moved: false };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events in tests without active pointer IDs
    }
    setIsPanning(true);
  };
  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
    setPan({ x: dragRef.current.origPanX + dx, y: dragRef.current.origPanY + dy });
  };
  const handlePointerUp: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (dragRef.current?.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events in tests
    }
    dragRef.current = null;
    setIsPanning(false);
  };
  const handleSelectCell = (cellId: string) => {
    if (!suppressClickRef.current) {
      setArchiveOpen(false);
      setSelectedCellId((prev) => (prev === cellId ? null : cellId));
    }
  };
  const handleToggleArchive = () => {
    if (!suppressClickRef.current) {
      setSelectedCellId(null);
      setArchiveOpen((prev) => !prev);
    }
  };

  const alphaSubtitle = localizeCoordNowLine(model.coordinator.nowLine, locale);
  const showArchiveDrawer = territoryMode === 'open' && archiveOpen && spatialLayout.archivedMembers.length > 0;

  return (
    <div
      className="swarm-territory"
      data-testid="swarm-territory-map"
      data-territory-mode={territoryMode}
      data-orientation={spatialOrientation}
      data-pixel-preset={pixelPreset}
    >
      <div className="swarm-territory__toolbar" data-testid="swarm-territory-toolbar">
        <div className="swarm-territory__mode-switch" role="group" aria-label={t('territoryLayoutAria')}>
          <button type="button" data-testid="swarm-territory-mode-open" aria-pressed={territoryMode === 'open'} className={`swarm-territory__mode-btn${territoryMode === 'open' ? ' swarm-territory__mode-btn--active' : ''}`} onClick={() => setTerritoryMode('open')}>
            <LayersIcon size={12} aria-hidden="true" />
            <span>{t('territoryModeOpen')}</span>
          </button>
          <button type="button" data-testid="swarm-territory-mode-hex" aria-pressed={territoryMode === 'hex'} className={`swarm-territory__mode-btn${territoryMode === 'hex' ? ' swarm-territory__mode-btn--active' : ''}`} onClick={() => { setArchiveOpen(false); setTerritoryMode('hex'); }}>
            <CommandMatrixIcon size={12} aria-hidden="true" />
            <span>{t('territoryModeHex')}</span>
          </button>
        </div>

        <div className="swarm-territory__preset-picker" data-testid="swarm-territory-preset-picker">
          <SelectMenu
            variant="toolbar"
            className="swarm-territory__preset-menu"
            label={locale === 'es' ? 'Pack de personajes del Swarm' : 'Swarm character pack'}
            value={pixelPreset}
            rows={presetRows}
            minWidth={210}
            triggerIcon={isStudio3DCharacterPack(pixelPreset) ? <Sparkles size={12} aria-hidden="true" /> : <PackCrestIcon size={12} aria-hidden="true" />}
            triggerLabel={activePresetItem?.name ?? 'Studio 3D'}
            onSelect={(nextId) => {
              if (nextId === '__open_marketplace__') {
                openMarketplace({ pillar: 'characters', subTab: 'gallery' });
                return;
              }
              setPixelPreset(nextId);
            }}
          />
        </div>

        <div className="swarm-territory__zoom" data-testid="swarm-territory-zoom">
          <button type="button" className="swarm-territory__zoom-btn" aria-label={t('zoomOutAria')} title={t('zoomOutAria')} onClick={() => setZoom((z) => clampZoom(z - 0.15))}>
            <Minus size={11} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <span className="swarm-territory__zoom-pct">{Math.round(zoom * 100)}%</span>
          <button type="button" className="swarm-territory__zoom-btn" aria-label={t('zoomInAria')} title={t('zoomInAria')} onClick={() => setZoom((z) => clampZoom(z + 0.15))}>
            <Icon icon={Plus} size={12} />
          </button>
          <button type="button" className="swarm-territory__zoom-btn swarm-territory__zoom-btn--fit" aria-label={t('fitTerritoryAria')} title={t('fitTerritoryAria')} onClick={handleFit}>
            <RadarScanIcon size={12} aria-hidden="true" />
            <span className="swarm-territory__fit-label">{t('fitLabel')}</span>
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className={`swarm-territory__viewport${territoryMode === 'open' ? ' swarm-spatial-stage' : ''}${zoom > 1 ? ' swarm-territory__viewport--pannable' : ''}${isPanning ? ' swarm-territory__viewport--panning' : ''}`}
        data-orientation={spatialOrientation}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className="swarm-territory__world"
          style={{
            width: activeWorldW,
            height: activeWorldH,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${effectiveScale})`,
          }}
        >
          {territoryMode === 'open' ? (
            <SwarmSpatialCanvas
              model={model}
              layout={spatialLayout}
              lod={lod}
              pixelPreset={pixelPreset}
              locale={locale}
              prefersReducedMotion={prefersReducedMotion}
              archiveOpen={archiveOpen}
              alphaTitle={alphaCell?.title ?? t('alphaLeadTitle')}
              alphaSubtitle={alphaSubtitle}
              ariaLabel={t('territoryOpenAria')}
              statusLabel={statusBadgeLabel}
              onSelectAlpha={() => handleSelectCell(COORDINATOR_CELL_ID)}
              onToggleArchive={handleToggleArchive}
              onInspectWorker={onInspectWorker}
            />
          ) : (
            <>
              <svg
                data-testid="swarm-territory-svg"
                className="swarm-territory__svg"
                viewBox={`0 0 ${hexLayout.worldW} ${hexLayout.worldH}`}
                width={hexLayout.worldW}
                height={hexLayout.worldH}
                aria-label={t('territoryHexAria')}
              >
                <defs>
                  <marker id={waitMarkerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-territory__wait-marker" />
                  </marker>
                </defs>

                <g className="swarm-territory__flows" aria-hidden="true">
                  {waitArrows.map((arrow) => (
                    <path key={arrow.id} d={arrow.d} fill="none" className="swarm-territory__wait-arrow" markerEnd={`url(#${waitMarkerId})`} />
                  ))}
                  {beamCurves.map((beam, idx) => (
                    <g key={beam.id}>
                      <path d={beam.d} fill="none" className="swarm-territory__beam-glow" />
                      <path id={`${beamId}-${idx}`} d={beam.d} fill="none" className="swarm-territory__beam" />
                      {!prefersReducedMotion && (
                        <circle
                          cx={beam.fromX}
                          cy={beam.fromY}
                          r={4}
                          className="swarm-territory__beam-dot"
                          style={{ '--beam-dx': `${beam.dx}px`, '--beam-dy': `${beam.dy}px` } as React.CSSProperties}
                        />
                      )}
                    </g>
                  ))}
                </g>

                <g className="swarm-territory__hex-layer">
                  {hexLayout.cells.map((cell) => {
                    const ratio = cell.total > 0 ? Math.min(1, Math.max(0, cell.done / cell.total)) : 0;
                    const cellClasses = [
                      'swarm-hex',
                      cell.isCoordinator ? 'swarm-zone--coordinator' : '',
                      cell.aggregateTone ? `swarm-zone--tone-${cell.aggregateTone}` : '',
                      selectedCellId === cell.id ? 'swarm-zone--selected' : '',
                    ].filter(Boolean).join(' ');
                    const hexD = buildHexPath(cell.cx, cell.cy, HEX_R);
                    const innerHexD = buildHexPath(cell.cx, cell.cy, HEX_R - 8);
                    const hexFlatHalfH = HEX_R * 0.866;
                    return (
                      <g
                        key={cell.id}
                        role="button"
                        tabIndex={0}
                        data-testid={`swarm-territory-cell-${cell.id}`}
                        aria-label={t('territoryCellAria', { title: cell.title, count: cell.members.length })}
                        className={cellClasses}
                        onClick={() => handleSelectCell(cell.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectCell(cell.id);
                          }
                        }}
                      >
                        <path d={hexD} className="swarm-hex__fill" />
                        <path d={innerHexD} className="swarm-hex__inner" />
                        {ratio > 0 && <path d={hexD} pathLength={1} strokeDasharray={`${ratio} ${Math.max(0.001, 1 - ratio)}`} className="swarm-hex__progress" />}
                        <text x={cell.cx} y={cell.cy - hexFlatHalfH + 16} textAnchor="middle" className="swarm-hex__label">
                          {cell.title.length > 18 ? `${cell.title.slice(0, 17)}…` : cell.title}
                        </text>
                        {cell.total > 0 && <text x={cell.cx} y={cell.cy + hexFlatHalfH - 8} textAnchor="middle" className="swarm-hex__count">{cell.done}/{cell.total}</text>}
                      </g>
                    );
                  })}
                </g>
              </svg>

              <div className="swarm-territory__members-layer">
                {hexLayout.tokens.map(({ living, x, y, crowded }) => {
                  const charMeta = PACK_CHARACTERS[living.archetype];
                  const useFigure = lod !== 'tiny' && !crowded;
                  const idProps = packIdentityProps(living);
                  const showMicroBubble =
                    lod === 'full' &&
                    !crowded &&
                    Boolean(living.nowLine) &&
                    (living.status === 'working' || model.latestBeam?.from === living.key);
                  const bubbleText = showMicroBubble ? formatCompactSwarmActivity(living.nowLine) : '';

                  return (
                    <button
                      key={living.key}
                      type="button"
                      data-testid={`swarm-territory-member-${living.key}`}
                      className={`swarm-territory__token swarm-territory__token--${living.status}${living.isCoordinator ? ' swarm-territory__token--coordinator' : ''}${lod === 'tiny' ? ' swarm-territory__token--tiny' : ''}`}
                      style={{ left: x, top: y }}
                      title={`@${living.rawName} · ${charMeta.name} (${statusBadgeLabel(living, locale)})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (living.isCoordinator) handleSelectCell(COORDINATOR_CELL_ID);
                        else onInspectWorker?.(living.member);
                      }}
                    >
                      {useFigure ? (
                        <span className="swarm-territory__wolf-wrap">
                          <PackPoseFigure
                            {...idProps}
                            variant="floating"
                            animated={
                              living.status === 'working' ||
                              living.status === 'needs_you' ||
                              living.status === 'issue'
                            }
                            pixelPreset={pixelPreset}
                            size="stage"
                            rigSize={living.isCoordinator ? ALPHA_RIG_SIZE : WORKER_RIG_SIZE}
                          />
                        </span>
                      ) : (
                        <PackCharacterAvatar {...idProps} pixelPreset={pixelPreset} size="sm" showStateDot />
                      )}
                      {lod !== 'tiny' && (
                        <span className="swarm-territory__token-name">
                          <span className={`swarm-territory__status-dot swarm-territory__status-dot--${living.status}`} aria-hidden="true" />
                          <span className="swarm-territory__token-name-text">{living.isCoordinator ? 'Alpha' : `@${living.rawName}`}</span>
                        </span>
                      )}
                      {bubbleText && (
                        <span className="swarm-territory__micro-bubble" data-testid={`swarm-territory-bubble-${living.key}`}>
                          {bubbleText}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="swarm-territory__legend" data-testid="swarm-territory-legend">
        <div className="swarm-territory__legend-dots">
          <span className="swarm-territory__legend-item">
            <span className="swarm-territory__status-dot swarm-territory__status-dot--working" aria-hidden="true" />
            <span>{t('territoryLegendActive')}</span>
          </span>
          <span className="swarm-territory__legend-item">
            <span className="swarm-territory__status-dot swarm-territory__status-dot--waiting_on" aria-hidden="true" />
            <span>{t('territoryLegendWaiting')}</span>
          </span>
          <span className="swarm-territory__legend-item">
            <span className="swarm-territory__status-dot swarm-territory__status-dot--done" aria-hidden="true" />
            <span>{t('territoryLegendDone')}</span>
          </span>
        </div>
        {model.latestBeam && (
          <span className="swarm-territory__legend-beam" title={model.latestBeam.text}>
            #{model.latestBeam.seq} @{model.latestBeam.from}: {model.latestBeam.text}
          </span>
        )}
      </div>

      {showArchiveDrawer && (
        <SwarmArchiveDrawer
          members={spatialLayout.archivedMembers}
          pixelPreset={pixelPreset}
          locale={locale}
          statusLabel={statusBadgeLabel}
          onClose={() => setArchiveOpen(false)}
          onInspectWorker={onInspectWorker}
        />
      )}

      {selectedCell && (
        <div
          className="swarm-territory__detail"
          data-testid="swarm-territory-detail-card"
          role="region"
          aria-label={t('territoryDetailsAria', { title: selectedCell.title })}
        >
          <div className="swarm-territory__detail-header">
            <div className="swarm-territory__detail-title-group">
              <span className="swarm-territory__detail-title">{selectedCell.title}</span>
              {selectedCell.total > 0 && (
                <span className="subagent-badge">
                  {t('territoryDoneRatio', { done: selectedCell.done, total: selectedCell.total })}
                </span>
              )}
              {selectedCell.goal && <span className="swarm-territory__detail-goal">{selectedCell.goal}</span>}
            </div>
            <button
              type="button"
              className="swarm-territory__zoom-btn"
              aria-label={t('closeTerritoryDetailsAria')}
              onClick={() => setSelectedCellId(null)}
            >
              <Icon icon={X} size={12} />
            </button>
          </div>
          <div className="swarm-territory__detail-list">
            {selectedCell.members.length === 0 ? (
              <span className="swarm-post-card__time">{t('territoryZoneEmpty')}</span>
            ) : (
              selectedCell.members.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  className="swarm-territory__detail-row"
                  onClick={() => {
                    if (!m.isCoordinator) onInspectWorker?.(m.member);
                  }}
                >
                  <PackCharacterAvatar {...packIdentityProps(m)} pixelPreset={pixelPreset} size="sm" showStateDot />
                  <span className="swarm-territory__detail-member-text">
                    <span className="swarm-territory__detail-member-name">{m.isCoordinator ? 'Alpha (@coordinator)' : `@${m.rawName}`}</span>
                    <span className="swarm-territory__detail-member-now">{localizeCoordNowLine(m.nowLine, locale)}</span>
                  </span>
                  <span className="subagent-badge">{statusBadgeLabel(m, locale)}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
