import React, { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  FolderPlus,
  MessageSquarePlus,
  Pencil,
  SlidersHorizontal,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  SURFACE_COLORS,
  type DiagramEdge,
  type DiagramEdgeStyle,
  type DiagramGroup,
  type DiagramNode,
  type DiagramNodeKind,
  type DiagramNodeStatus,
  type SurfaceColor,
} from '../../lib/surfaces/types';
import {
  getDiagramNodeDefaultColor,
  getDiagramNodeDefaultIcon,
  resolveSurfaceIcon,
  resolveTintClass,
} from './surfaceIconMap';

const NODE_KINDS: DiagramNodeKind[] = [
  'service',
  'database',
  'queue',
  'cache',
  'client',
  'external',
  'storage',
  'function',
  'note',
];

const NODE_STATUSES: Array<DiagramNodeStatus | ''> = ['', 'existing', 'planned', 'risk', 'deprecated'];
const EDGE_STYLES: DiagramEdgeStyle[] = ['sync', 'async', 'data', 'dependency'];

export interface DiagramInspectorProps {
  threadId: string;
  surfaceTitle: string;
  workspaceId?: string | null;
  locked: boolean;
  initialEditing?: boolean;
  selectedNodes: DiagramNode[];
  selectedEdge: DiagramEdge | null;
  selectedGroup: DiagramGroup | null;
  groups: DiagramGroup[];
  onClose: () => void;
  onUpdateNode: (id: string, patch: Partial<DiagramNode>) => void;
  onUpdateEdge: (id: string, patch: Partial<DiagramEdge>) => void;
  onUpdateGroup: (id: string, patch: Partial<DiagramGroup>) => void;
  onStartRename: (target: { type: 'node' | 'edge' | 'group'; id: string }) => void;
  onGroupSelected: () => void;
  onUngroup: (groupId: string) => void;
  onDeleteSelected: () => void;
}

export const DiagramInspector: React.FC<DiagramInspectorProps> = ({
  threadId,
  surfaceTitle,
  workspaceId,
  locked,
  initialEditing = false,
  selectedNodes,
  selectedEdge,
  selectedGroup,
  groups,
  onClose,
  onUpdateNode,
  onUpdateEdge,
  onUpdateGroup,
  onStartRename,
  onGroupSelected,
  onUngroup,
  onDeleteSelected,
}) => {
  const { t } = useMessages(surfacesMessages);
  const singleNode = selectedNodes.length === 1 ? selectedNodes[0]! : null;
  const selectionKey = singleNode
    ? `node:${singleNode.id}`
    : selectedEdge
      ? `edge:${selectedEdge.id}`
      : selectedGroup
        ? `group:${selectedGroup.id}`
        : `multi:${selectedNodes.map((n) => n.id).join(',')}`;

  const [editing, setEditing] = useState(initialEditing);
  useEffect(() => {
    setEditing(initialEditing && !locked);
  }, [initialEditing, locked, selectionKey]);

  if (selectedNodes.length === 0 && !selectedEdge && !selectedGroup) {
    return null;
  }

  const handleAsk = () => {
    let targetDesc = surfaceTitle;
    if (singleNode) {
      targetDesc = `node "${singleNode.label}" (${singleNode.kind}) in "${surfaceTitle}"`;
    } else if (selectedNodes.length > 1) {
      const names = selectedNodes.map((n) => n.label).join(', ');
      targetDesc = `nodes [${names}] in "${surfaceTitle}"`;
    } else if (selectedEdge) {
      targetDesc = `edge ${selectedEdge.from} -> ${selectedEdge.to}${selectedEdge.label ? ` ("${selectedEdge.label}")` : ''} in "${surfaceTitle}"`;
    } else if (selectedGroup) {
      targetDesc = `group "${selectedGroup.label}" in "${surfaceTitle}"`;
    }
    requestInsertComposerText({
      threadId,
      text: `Regarding ${targetDesc}: `,
    });
  };

  const renderColorSwatches = (active: SurfaceColor | undefined, onPick: (c: SurfaceColor) => void) => (
    <div className="ksc-field">
      <span className="ksc-field__label">{t('inspectorColor')}</span>
      <div className="ksc-swatches" role="radiogroup" aria-label={t('inspectorColor')}>
        {SURFACE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            disabled={locked}
            className={`ksc-swatch ${resolveTintClass(c)}${active === c ? ' ksc-swatch--active' : ''}`}
            title={c}
            aria-label={c}
            aria-checked={active === c}
            role="radio"
            data-testid={`inspector-color-${c}`}
            onClick={() => onPick(c)}
          />
        ))}
      </div>
    </div>
  );

  const nodeGroup = singleNode?.group ? groups.find((g) => g.id === singleNode.group) ?? null : null;
  const nodeTint = singleNode ? singleNode.color ?? getDiagramNodeDefaultColor(singleNode.kind) : 'blue';
  const NodeIcon = singleNode
    ? singleNode.icon
      ? resolveSurfaceIcon(singleNode.icon, getDiagramNodeDefaultIcon(singleNode.kind))
      : getDiagramNodeDefaultIcon(singleNode.kind)
    : null;

  const canToggleEdit = !locked && Boolean(singleNode || selectedEdge || selectedGroup);

  return (
    <aside
      className="ksc-inspector"
      data-testid="diagram-inspector"
      data-inspector-mode={editing ? 'edit' : 'inspect'}
      onMouseDown={(ev) => ev.stopPropagation()}
    >
      <div className="ksc-inspector__head">
        <div className="ksc-inspector__head-main">
          {singleNode && NodeIcon ? (
            <span className={`ksc-node__icon ${resolveTintClass(nodeTint)}`}>
              <NodeIcon size={13} aria-hidden="true" />
            </span>
          ) : null}
          <h5 className="ksc-inspector__title">
            {singleNode
              ? singleNode.label
              : selectedNodes.length > 1
                ? t('inspectorMultipleSelected', { count: selectedNodes.length })
                : selectedEdge
                  ? selectedEdge.label || `${selectedEdge.from} → ${selectedEdge.to}`
                  : selectedGroup
                    ? selectedGroup.label
                    : t('inspectorDetails')}
          </h5>
        </div>

        <div className="ksc-inspector__head-actions">
          {canToggleEdit ? (
            <button
              type="button"
              className={`ks-icon-btn${editing ? ' ks-icon-btn--active' : ''}`}
              title={editing ? t('inspectorDone') : t('inspectorEdit')}
              aria-label={editing ? t('inspectorDone') : t('inspectorEdit')}
              data-testid="inspector-edit-toggle"
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? <Check size={13} aria-hidden="true" /> : <SlidersHorizontal size={13} aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            className="ks-icon-btn"
            aria-label="Close inspector"
            data-testid="inspector-close"
            onClick={onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="ksc-inspector__body">
        {/* READ-FIRST INSPECT VIEW */}
        {!editing && singleNode ? (
          <>
            <div className="ksc-inspector__badges">
              <span className={`ksc-inspector__badge ksc-inspector__badge--tinted ${resolveTintClass(nodeTint)}`}>
                {singleNode.kind.toUpperCase()}
              </span>
              {singleNode.status ? (
                <span className="ksc-inspector__badge">
                  <span className={`ksc-status-dot ksc-status-dot--${singleNode.status}`} />
                  <span>{singleNode.status}</span>
                </span>
              ) : null}
              {singleNode.tech ? <span className="ksc-inspector__badge">{singleNode.tech}</span> : null}
              {nodeGroup ? (
                <span className={`ksc-inspector__badge ksc-inspector__badge--tinted ${resolveTintClass(nodeGroup.color, 'blue')}`}>
                  {nodeGroup.label}
                </span>
              ) : null}
            </div>

            {singleNode.description ? (
              <p className="ksc-inspector__desc" data-testid="inspector-node-desc-text">
                {singleNode.description}
              </p>
            ) : (
              <p className="ksc-inspector__desc ksc-inspector__desc--empty">
                {t('inspectorNoDescription')}
              </p>
            )}

            {singleNode.ref ? (
              <button
                type="button"
                className="ks-code-ref ksc-inspector__ref-btn"
                data-testid="inspector-open-ref"
                title={t('openCodeRef', { ref: formatCodeRef(singleNode.ref) })}
                onClick={() =>
                  openFileInRightDock({
                    candidate: singleNode.ref!.path,
                    workspaceId,
                    line: singleNode.ref!.line,
                  })
                }
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span>{formatCodeRef(singleNode.ref)}</span>
              </button>
            ) : null}
          </>
        ) : null}

        {!editing && selectedEdge ? (
          <div className="ksc-inspector__badges">
            <span className="ksc-inspector__badge">{`${selectedEdge.from} → ${selectedEdge.to}`}</span>
            <span className="ksc-inspector__badge">{selectedEdge.style}</span>
          </div>
        ) : null}

        {!editing && selectedGroup ? (
          <div className="ksc-inspector__badges">
            <span className={`ksc-inspector__badge ksc-inspector__badge--tinted ${resolveTintClass(selectedGroup.color, 'blue')}`}>
              {t('inspectorGroup')}
            </span>
          </div>
        ) : null}

        {/* EDIT MODE FORM */}
        {editing && singleNode ? (
          <>
            <label className="ksc-field">
              <span className="ksc-field__label">{t('inspectorLabel')}</span>
              <input
                type="text"
                className="ksc-field__input"
                disabled={locked}
                value={singleNode.label}
                data-testid="inspector-node-label"
                onChange={(ev) => onUpdateNode(singleNode.id, { label: ev.target.value })}
              />
            </label>

            <div className="ksc-field-grid">
              <label className="ksc-field">
                <span className="ksc-field__label">{t('inspectorKind')}</span>
                <select
                  className="ksc-field__select"
                  disabled={locked}
                  value={singleNode.kind}
                  data-testid="inspector-node-kind"
                  onChange={(ev) =>
                    onUpdateNode(singleNode.id, { kind: ev.target.value as DiagramNodeKind })
                  }
                >
                  {NODE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ksc-field">
                <span className="ksc-field__label">{t('inspectorStatus')}</span>
                <select
                  className="ksc-field__select"
                  disabled={locked}
                  value={singleNode.status ?? ''}
                  data-testid="inspector-node-status"
                  onChange={(ev) =>
                    onUpdateNode(singleNode.id, {
                      status: (ev.target.value || undefined) as DiagramNodeStatus | undefined,
                    })
                  }
                >
                  {NODE_STATUSES.map((st) => (
                    <option key={st || 'none'} value={st}>
                      {st || t('inspectorNone')}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="ksc-field-grid">
              <label className="ksc-field">
                <span className="ksc-field__label">{t('inspectorGroup')}</span>
                <select
                  className="ksc-field__select"
                  disabled={locked}
                  value={singleNode.group ?? ''}
                  data-testid="inspector-node-group"
                  onChange={(ev) =>
                    onUpdateNode(singleNode.id, { group: ev.target.value || undefined })
                  }
                >
                  <option value="">{t('inspectorNone')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ksc-field">
                <span className="ksc-field__label">{t('inspectorTech')}</span>
                <input
                  type="text"
                  className="ksc-field__input"
                  disabled={locked}
                  value={singleNode.tech ?? ''}
                  data-testid="inspector-node-tech"
                  onChange={(ev) =>
                    onUpdateNode(singleNode.id, { tech: ev.target.value || undefined })
                  }
                />
              </label>
            </div>

            {renderColorSwatches(singleNode.color, (color) =>
              onUpdateNode(singleNode.id, { color })
            )}

            <label className="ksc-field">
              <span className="ksc-field__label">{t('inspectorDescription')}</span>
              <textarea
                className="ksc-field__textarea"
                disabled={locked}
                value={singleNode.description ?? ''}
                data-testid="inspector-node-description"
                onChange={(ev) =>
                  onUpdateNode(singleNode.id, { description: ev.target.value || undefined })
                }
              />
            </label>
          </>
        ) : null}

        {editing && selectedEdge ? (
          <>
            <label className="ksc-field">
              <span className="ksc-field__label">{t('inspectorLabel')}</span>
              <input
                type="text"
                className="ksc-field__input"
                disabled={locked}
                value={selectedEdge.label ?? ''}
                data-testid="inspector-edge-label"
                onChange={(ev) =>
                  onUpdateEdge(selectedEdge.id, { label: ev.target.value || undefined })
                }
              />
            </label>

            <label className="ksc-field">
              <span className="ksc-field__label">{t('inspectorStyle')}</span>
              <select
                className="ksc-field__select"
                disabled={locked}
                value={selectedEdge.style}
                data-testid="inspector-edge-style"
                onChange={(ev) =>
                  onUpdateEdge(selectedEdge.id, { style: ev.target.value as DiagramEdgeStyle })
                }
              >
                {EDGE_STYLES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </label>

            {renderColorSwatches(selectedEdge.color, (color) =>
              onUpdateEdge(selectedEdge.id, { color })
            )}
          </>
        ) : null}

        {editing && selectedGroup ? (
          <>
            <label className="ksc-field">
              <span className="ksc-field__label">{t('inspectorLabel')}</span>
              <input
                type="text"
                className="ksc-field__input"
                disabled={locked}
                value={selectedGroup.label}
                data-testid="inspector-group-label"
                onChange={(ev) => onUpdateGroup(selectedGroup.id, { label: ev.target.value })}
              />
            </label>
            {renderColorSwatches(selectedGroup.color, (color) =>
              onUpdateGroup(selectedGroup.id, { color })
            )}
          </>
        ) : null}

        <div className="ksc-inspector__actions">
          {!editing && canToggleEdit ? (
            <button
              type="button"
              className="ks-btn"
              data-testid="inspector-edit-btn"
              onClick={() => setEditing(true)}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              <span>{t('inspectorEdit')}</span>
            </button>
          ) : null}

          {editing && singleNode ? (
            <button
              type="button"
              className="ks-btn"
              disabled={locked}
              data-testid="inspector-rename-btn"
              onClick={() => onStartRename({ type: 'node', id: singleNode.id })}
            >
              <Pencil size={12} aria-hidden="true" />
              <span>{t('inspectorRename')}</span>
            </button>
          ) : null}

          {(editing || selectedNodes.length > 1) && selectedNodes.length >= 1 ? (
            <button
              type="button"
              className="ks-btn"
              disabled={locked}
              data-testid="inspector-group-btn"
              onClick={onGroupSelected}
            >
              <FolderPlus size={12} aria-hidden="true" />
              <span>{t('addGroup')}</span>
            </button>
          ) : null}

          {selectedGroup ? (
            <button
              type="button"
              className="ks-btn"
              disabled={locked}
              data-testid="inspector-ungroup-btn"
              onClick={() => onUngroup(selectedGroup.id)}
            >
              <Ungroup size={12} aria-hidden="true" />
              <span>{t('inspectorUngroup')}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="ks-btn"
            data-testid="inspector-ask-btn"
            onClick={handleAsk}
          >
            <MessageSquarePlus size={12} aria-hidden="true" />
            <span>{t('askAboutThis')}</span>
          </button>

          {editing || selectedNodes.length > 1 ? (
            <button
              type="button"
              className="ks-btn ks-btn--danger"
              disabled={locked}
              data-testid="inspector-delete-btn"
              onClick={onDeleteSelected}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{t('inspectorDelete')}</span>
            </button>
          ) : null}
        </div>
      </div>
    </aside>
  );
};
