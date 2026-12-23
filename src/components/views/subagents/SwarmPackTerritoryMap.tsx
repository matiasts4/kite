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
import './swarm-pack-territory.css';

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
const OPEN_RING_RX = 198;
const OPEN_RING_RY = 248;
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

const OPEN_ANGLES: Record<number, readonly number[]> = {
  3: [-136, -44, 90],
  4: [-135, -45, 45, 135],
  5: [-90, -18, 54, 126, 198],
  6: [-90, -30, 30, 90, 150, 210],
};

function quadCurve(x1: number, y1: number, x2: number, y2: number, bend: number): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const mx = (x1 + x2) / 2 - dy * bend;
  const my = (y1 + y2) / 2 + dx * bend;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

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

function openClearingCoords(rawCells: SwarmTerritoryCell[]): Array<{ cell: SwarmTerritoryCell | null; rx: number; ry: number }> {
  const count = rawCells.length;
  if (count === 0) return [{ cell: null, rx: 0, ry: 0 }];
  if (count === 1) {
    return [
      { cell: null, rx: -116, ry: 0 },
      { cell: rawCells[0], rx: 116, ry: 0 },
    ];
  }
  if (count === 2) {
    return [
      { cell: null, rx: 0, ry: -104 },
      { cell: rawCells[0], rx: -116, ry: 104 },
      { cell: rawCells[1], rx: 116, ry: 104 },
    ];
  }

  const out: Array<{ cell: SwarmTerritoryCell | null; rx: number; ry: number }> = [{ cell: null, rx: 0, ry: 0 }];
  for (let i = 0; i < count; i += 1) {
    if (i < 6) {
      const ringCount = Math.min(6, count);
      const angles = OPEN_ANGLES[ringCount];
      const deg = angles ? angles[i] : -90 + (i * 360) / ringCount;
      const rad = (deg * Math.PI) / 180;
      out.push({
        cell: rawCells[i],
        rx: OPEN_RING_RX * Math.cos(rad),
        ry: OPEN_RING_RY * Math.sin(rad),
      });
    } else {
      const outerIdx = i - 6;
      const outerCount = count - 6;
      const deg = -90 + (outerIdx * 360) / Math.max(1, outerCount);
      const rad = (deg * Math.PI) / 180;
      out.push({
        cell: rawCells[i],
        rx: 385 * Math.cos(rad),
        ry: 335 * Math.sin(rad),
      });
    }
  }
  return out;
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

function isMemberVisible(living: SwarmLivingMember, hideInactive: boolean): boolean {
  if (living.status === 'unborn') return false;
  if (!hideInactive) return true;
  const st = (living.member.state ?? 'waiting').toLowerCase();
  return st !== 'killed' && st !== 'stopped' && living.status !== 'retired';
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
  if (nowLine === 'Coordinating La Manada') {
    return translate(subagentsCampaignsMessages, 'coordNowFallback', undefined, locale);
  }
  if (nowLine === 'Standing by') {
    return translate(subagentsCampaignsMessages, 'statusStandingBy', undefined, locale);
  }
  return nowLine;
}

function packIdentityProps(living: SwarmLivingMember) {
  let state: string = 'waiting_on';
  if (living.status === 'working') state = 'working';
  else if (living.status === 'done') state = 'done';
  else if (living.status === 'retired') state = 'killed';
  else if (living.status === 'needs_you') state = 'needs_you';
  else if (living.status === 'issue') state = 'issue';

  return {
    name: living.rawName,
    role: living.member.role,
    systemRole: living.member.systemRole,
    isCoordinator: living.isCoordinator,
    state,
    failureKind: living.member.failureKind,
    isStalled: living.status === 'issue',
  };
}

function clearingGradientId(uid: string, cell: PositionedCell): string {
  if (cell.isCoordinator) return `${uid}-aura-alpha`;
  if (cell.aggregateTone === 'bad') return `${uid}-aura-bad`;
  if (cell.aggregateTone === 'warn') return `${uid}-aura-warn`;
  if (cell.aggregateTone === 'busy') return `${uid}-aura-busy`;
  if (cell.aggregateTone === 'ok') return `${uid}-aura-ok`;
  return `${uid}-aura-neutral`;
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
  const activePresetItem = useMemo(
    () => availablePresets.find((item) => item.id === pixelPreset) ?? availablePresets[0] ?? null,
    [availablePresets, pixelPreset],
  );
  const presetRows = useMemo<SelectMenuRow[]>(() => {
    const studioRows = availablePresets.filter((item) => item.engine === 'studio3d');
    const pixelRows = availablePresets.filter((item) => item.engine !== 'studio3d');
    const rows: SelectMenuRow[] = [];
    studioRows.forEach((item, idx) => {
      rows.push({
        id: item.id,
        title: item.name,
        badge: '3D',
        icon: <Sparkles size={12} aria-hidden="true" />,
        sectionTitle: idx === 0 ? 'Studio 3D' : undefined,
      });
    });
    pixelRows.forEach((item, idx) => {
      rows.push({
        id: item.id,
        title: item.name,
        badge: 'Pixel',
        icon: <PackCrestIcon size={12} aria-hidden="true" />,
        sectionTitle: idx === 0 ? (locale === 'es' ? 'Packs Pixel' : 'Pixel Packs') : undefined,
        ruleBefore: idx === 0 && studioRows.length > 0,
      });
    });
    rows.push({
      id: '__open_marketplace__',
      title: locale === 'es' ? 'Explorar Marketplace…' : 'Browse Marketplace…',
      icon: <Store size={12} aria-hidden="true" />,
      ruleBefore: true,
    });
    return rows;
  }, [availablePresets, locale]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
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
    if (!selectedCellId) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedCellId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCellId]);

  const layout = useMemo(() => {
    const rawCells = model.territoryCells;
    const rawCoords: Array<{ cell: SwarmTerritoryCell | null; rx: number; ry: number }> =
      territoryMode === 'open'
        ? openClearingCoords(rawCells)
        : [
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
        .filter((m): m is SwarmLivingMember => Boolean(m && isMemberVisible(m, hideInactive)));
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

    const placedKeys = new Set(tokens.map((t) => t.living.key));
    const stray = Array.from(model.membersByKey.values()).filter(
      (m) => !m.isCoordinator && !m.isRoleWorker && !placedKeys.has(m.key) && isMemberVisible(m, hideInactive),
    );
    stray.forEach((m, idx) => {
      const coordCell = cells[0];
      const angle = (idx * Math.PI * 2) / Math.max(1, stray.length);
      const pos = { x: coordCell.cx + Math.cos(angle) * 44, y: coordCell.cy + Math.sin(angle) * 34 };
      posByMember.set(m.key, pos);
      tokens.push({ living: m, x: pos.x, y: pos.y, crowded: true });
    });

    return { worldW, worldH, cells, tokens, posByMember };
  }, [model, hideInactive, territoryMode, locale, t]);

  const lod: 'full' | 'mid' | 'tiny' = zoom < 0.65 ? 'tiny' : zoom < 0.95 ? 'mid' : 'full';
  const selectedCell = useMemo(() => layout.cells.find((c) => c.id === selectedCellId) ?? null, [layout.cells, selectedCellId]);
  const hasActivePackPulse = model.activeWorkers.length > 0 || Boolean(model.latestBeam);
  const labelPillWidth = (text: string) => Math.max(58, Math.min(144, text.length * 6.2 + 16));

  const waitArrows = useMemo(() => {
    const arrows: Array<{ id: string; d: string }> = [];
    for (const token of layout.tokens) {
      if (token.living.status !== 'waiting_on' || !token.living.waitingOn) continue;
      const targetPos = layout.posByMember.get(token.living.waitingOn.toLowerCase());
      if (!targetPos || Math.hypot(targetPos.x - token.x, targetPos.y - token.y) < 12) continue;
      arrows.push({
        id: `${token.living.key}->${token.living.waitingOn}`,
        d: quadCurve(token.x, token.y, targetPos.x, targetPos.y, 0.14),
      });
    }
    return arrows;
  }, [layout]);

  const beamCurves = useMemo(() => {
    const beam = model.latestBeam;
    if (!beam) return [];
    const fromPos = layout.posByMember.get(beam.from) ?? layout.posByMember.get('coordinator');
    if (!fromPos) return [];
    const targets = beam.to.length > 0 ? beam.to.slice(0, 4) : ['coordinator'];
    return targets
      .map((t) => {
        const toPos = layout.posByMember.get(t);
        if (!toPos || (toPos.x === fromPos.x && toPos.y === fromPos.y)) return null;
        return {
          id: `${beam.seq}-${beam.from}-${t}`,
          d: quadCurve(fromPos.x, fromPos.y, toPos.x, toPos.y, 0.18),
          fromX: fromPos.x,
          fromY: fromPos.y,
          dx: toPos.x - fromPos.x,
          dy: toPos.y - fromPos.y,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [model.latestBeam, layout.posByMember]);

  const fitScale = useMemo(() => {
    if (viewportSize.w <= 0 || viewportSize.h <= 0) return 1;
    const availW = Math.max(240, viewportSize.w - 14);
    const availH = Math.max(240, viewportSize.h - 24);
    return Math.max(0.55, Math.min(1, availW / layout.worldW, availH / layout.worldH));
  }, [viewportSize.w, viewportSize.h, layout.worldW, layout.worldH]);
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
    setIsPanning(true);
  };
  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
    setPan({ x: dragRef.current.origPanX + dx, y: dragRef.current.origPanY + dy });
  };
  const handlePointerUp = () => {
    if (dragRef.current?.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
    dragRef.current = null;
    setIsPanning(false);
  };
  const handleSelectCell = (cellId: string) => {
    if (!suppressClickRef.current) setSelectedCellId((prev) => (prev === cellId ? null : cellId));
  };

  return (
    <div
      className="swarm-territory"
      data-testid="swarm-territory-map"
      data-territory-mode={territoryMode}
      data-pixel-preset={pixelPreset}
    >
      <div className="swarm-territory__toolbar" data-testid="swarm-territory-toolbar">
        <div className="swarm-territory__mode-switch" role="group" aria-label={t('territoryLayoutAria')}>
          <button
            type="button"
            data-testid="swarm-territory-mode-open"
            aria-pressed={territoryMode === 'open'}
            className={`swarm-territory__mode-btn${territoryMode === 'open' ? ' swarm-territory__mode-btn--active' : ''}`}
            onClick={() => setTerritoryMode('open')}
          >
            <LayersIcon size={12} aria-hidden="true" />
            <span>{t('territoryModeOpen')}</span>
          </button>
          <button
            type="button"
            data-testid="swarm-territory-mode-hex"
            aria-pressed={territoryMode === 'hex'}
            className={`swarm-territory__mode-btn${territoryMode === 'hex' ? ' swarm-territory__mode-btn--active' : ''}`}
            onClick={() => setTerritoryMode('hex')}
          >
            <CommandMatrixIcon size={12} aria-hidden="true" />
            <span>{t('territoryModeHex')}</span>
          </button>
        </div>

        <div
          className="swarm-territory__preset-picker"
          data-testid="swarm-territory-preset-picker"
        >
          <SelectMenu
            variant="toolbar"
            className="swarm-territory__preset-menu"
            label={locale === 'es' ? 'Pack de personajes del Swarm' : 'Swarm character pack'}
            value={pixelPreset}
            rows={presetRows}
            minWidth={210}
            triggerIcon={
              isStudio3DCharacterPack(pixelPreset) ? (
                <Sparkles size={12} aria-hidden="true" />
              ) : (
                <PackCrestIcon size={12} aria-hidden="true" />
              )
            }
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
          <button
            type="button"
            className="swarm-territory__zoom-btn"
            aria-label={t('zoomOutAria')}
            title={t('zoomOutAria')}
            onClick={() => setZoom((z) => clampZoom(z - 0.15))}
          >
            <Minus size={11} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <span className="swarm-territory__zoom-pct">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="swarm-territory__zoom-btn"
            aria-label={t('zoomInAria')}
            title={t('zoomInAria')}
            onClick={() => setZoom((z) => clampZoom(z + 0.15))}
          >
            <Icon icon={Plus} size={12} />
          </button>
          <button
            type="button"
            className="swarm-territory__zoom-btn swarm-territory__zoom-btn--fit"
            aria-label={t('fitTerritoryAria')}
            title={t('fitTerritoryAria')}
            onClick={handleFit}
          >
            <RadarScanIcon size={12} aria-hidden="true" />
            <span className="swarm-territory__fit-label">{t('fitLabel')}</span>
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className={`swarm-territory__viewport${zoom > 1 ? ' swarm-territory__viewport--pannable' : ''}${isPanning ? ' swarm-territory__viewport--panning' : ''}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >

        <div
          className="swarm-territory__world"
          style={{ width: layout.worldW, height: layout.worldH, transform: `translate(${pan.x}px, ${pan.y}px) scale(${effectiveScale})` }}
        >
          <svg
            data-testid="swarm-territory-svg"
            className="swarm-territory__svg"
            viewBox={`0 0 ${layout.worldW} ${layout.worldH}`}
            width={layout.worldW}
            height={layout.worldH}
            aria-label={territoryMode === 'open' ? t('territoryOpenAria') : t('territoryHexAria')}
          >
            <defs>
              <marker id={waitMarkerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-territory__wait-marker" />
              </marker>
              <radialGradient id={`${uid}-aura-alpha`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-alpha" stopOpacity="0.24" />
                <stop offset="68%" className="swarm-clearing__stop-alpha" stopOpacity="0.08" />
                <stop offset="100%" className="swarm-clearing__stop-alpha" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-aura-busy`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-busy" stopOpacity="0.22" />
                <stop offset="68%" className="swarm-clearing__stop-busy" stopOpacity="0.07" />
                <stop offset="100%" className="swarm-clearing__stop-busy" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-aura-warn`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-warn" stopOpacity="0.22" />
                <stop offset="68%" className="swarm-clearing__stop-warn" stopOpacity="0.07" />
                <stop offset="100%" className="swarm-clearing__stop-warn" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-aura-bad`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-bad" stopOpacity="0.24" />
                <stop offset="68%" className="swarm-clearing__stop-bad" stopOpacity="0.07" />
                <stop offset="100%" className="swarm-clearing__stop-bad" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-aura-ok`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-ok" stopOpacity="0.18" />
                <stop offset="68%" className="swarm-clearing__stop-ok" stopOpacity="0.05" />
                <stop offset="100%" className="swarm-clearing__stop-ok" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-aura-neutral`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" className="swarm-clearing__stop-neutral" stopOpacity="0.16" />
                <stop offset="68%" className="swarm-clearing__stop-neutral" stopOpacity="0.05" />
                <stop offset="100%" className="swarm-clearing__stop-neutral" stopOpacity="0" />
              </radialGradient>
            </defs>

            <g className="swarm-territory__terrain" aria-hidden="true">
              <path
                d={`M 0 ${(layout.worldH * 0.34).toFixed(1)} Q ${(layout.worldW * 0.28).toFixed(1)} ${(layout.worldH * 0.24).toFixed(1)}, ${(layout.worldW * 0.54).toFixed(1)} ${(layout.worldH * 0.33).toFixed(1)} T ${layout.worldW} ${(layout.worldH * 0.28).toFixed(1)}`}
                className="swarm-territory__ridge"
              />
              <path
                d={`M 0 ${(layout.worldH * 0.64).toFixed(1)} Q ${(layout.worldW * 0.32).toFixed(1)} ${(layout.worldH * 0.56).toFixed(1)}, ${(layout.worldW * 0.62).toFixed(1)} ${(layout.worldH * 0.66).toFixed(1)} T ${layout.worldW} ${(layout.worldH * 0.60).toFixed(1)}`}
                className="swarm-territory__ridge swarm-territory__ridge--mid"
              />
              <path
                d={`M 0 ${(layout.worldH * 0.86).toFixed(1)} Q ${(layout.worldW * 0.36).toFixed(1)} ${(layout.worldH * 0.79).toFixed(1)}, ${(layout.worldW * 0.68).toFixed(1)} ${(layout.worldH * 0.88).toFixed(1)} T ${layout.worldW} ${(layout.worldH * 0.82).toFixed(1)}`}
                className="swarm-territory__ridge swarm-territory__ridge--near"
              />
            </g>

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
                      style={{
                        '--beam-dx': `${beam.dx}px`,
                        '--beam-dy': `${beam.dy}px`,
                      } as React.CSSProperties}
                    />
                  )}
                </g>
              ))}
            </g>

            <g className="swarm-territory__hex-layer">
              {layout.cells.map((cell) => {
                const ratio = cell.total > 0 ? Math.min(1, Math.max(0, cell.done / cell.total)) : 0;
                const cellClasses = [
                  territoryMode === 'open' ? 'swarm-clearing' : 'swarm-hex',
                  cell.isCoordinator ? 'swarm-zone--coordinator' : '',
                  cell.aggregateTone ? `swarm-zone--tone-${cell.aggregateTone}` : '',
                  selectedCellId === cell.id ? 'swarm-zone--selected' : '',
                ].filter(Boolean).join(' ');

                if (territoryMode === 'open') {
                  const spreadX = cell.members.length >= 2 ? 32 : 0;
                  const groundRx = (cell.isCoordinator ? 84 : 76) + spreadX;
                  const groundRy = cell.isCoordinator ? 22 : 19;
                  const groundCy = cell.cy + (cell.isCoordinator ? 46 : cell.members.length >= 2 ? 52 : 42);
                  const rawLabel = cell.title.length > 18 ? `${cell.title.slice(0, 17)}…` : cell.title;
                  const shortTitle = cell.total > 0 ? `${rawLabel} · ${cell.done}/${cell.total}` : rawLabel;
                  const pillW = Math.max(76, labelPillWidth(shortTitle) + 8);
                  const pillH = cell.total > 0 ? 22 : 19;
                  const pillY = cell.cy - (cell.isCoordinator ? 84 : cell.members.length >= 2 ? 86 : 84);
                  const barW = pillW - 18;
                  const hitW = Math.max(pillW + 24, groundRx * 2);
                  const hitH = groundCy + groundRy - pillY + 12;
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
                      <rect
                        x={cell.cx - hitW / 2}
                        y={pillY - 4}
                        width={hitW}
                        height={hitH}
                        rx={12}
                        className="swarm-clearing__hit"
                      />
                      <ellipse
                        cx={cell.cx}
                        cy={groundCy}
                        rx={groundRx}
                        ry={groundRy}
                        fill={`url(#${clearingGradientId(uid, cell)})`}
                        className={`swarm-clearing__ground${cell.isCoordinator && hasActivePackPulse && !prefersReducedMotion ? ' swarm-clearing__ground--active' : ''}`}
                      />
                      <path
                        d={`M ${(cell.cx - groundRx * 0.56).toFixed(1)} ${(groundCy + 1).toFixed(1)} Q ${cell.cx.toFixed(1)} ${(groundCy + 7).toFixed(1)} ${(cell.cx + groundRx * 0.56).toFixed(1)} ${(groundCy + 1).toFixed(1)}`}
                        className="swarm-clearing__footing"
                      />
                      <rect
                        x={cell.cx - pillW / 2}
                        y={pillY}
                        width={pillW}
                        height={pillH}
                        rx={8}
                        className="swarm-clearing__label-bg"
                      />
                      <text x={cell.cx} y={pillY + 13} textAnchor="middle" className="swarm-clearing__label">
                        {shortTitle}
                      </text>
                      {cell.total > 0 && (
                        <>
                          <rect
                            x={cell.cx - barW / 2}
                            y={pillY + 17.5}
                            width={barW}
                            height={2}
                            rx={1}
                            className="swarm-clearing__progress-track"
                          />
                          {ratio > 0 && (
                            <rect
                              x={cell.cx - barW / 2}
                              y={pillY + 17.5}
                              width={Math.max(4, barW * ratio)}
                              height={2}
                              rx={1}
                              className="swarm-clearing__progress-fill"
                            />
                          )}
                        </>
                      )}
                    </g>
                  );
                }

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
            {layout.tokens.map(({ living, x, y, crowded }) => {
              const charMeta = PACK_CHARACTERS[living.archetype];
              const useFigure = lod !== 'tiny' && !crowded;
              const idProps = packIdentityProps(living);
              const showMicroBubble =
                lod === 'full' &&
                !crowded &&
                Boolean(living.nowLine) &&
                (living.status === 'working' || (model.latestBeam?.from === living.key));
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
