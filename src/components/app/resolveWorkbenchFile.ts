import type { ParsedFileTarget } from '../../lib/fileTarget';
import { readWorkspaceRelativeFile } from '../layout-composer/readWorkspaceRelativeFile';
import { loadResolvedFileTab, resolveFileLinkCandidates } from '../views/files/filesResolution';
import type { MediaSourceInfo } from '../views/files/MediaPreviewPane';

export type ResolvedWorkbenchFile =
  | { kind: 'directory'; name: string; path: string; workspaceId: string }
  | { kind: 'media'; media: MediaSourceInfo; name: string; path: string }
  | {
      kind: 'text';
      text: string;
      name: string;
      path: string;
      workspaceId?: string;
      resourceId?: string;
      entryId?: string;
      revision?: string;
      encoding?: string;
      lineEnding?: string;
      editable?: boolean;
    }
  | { kind: 'binary'; name: string; path: string };

function previewDataToMediaInfo(
  previewData: { mime: string; base64: string; byteSize?: number },
  fallbackByteSize?: number,
): MediaSourceInfo | null {
  const mime = previewData.mime;
  const kind = mime.startsWith('image/')
    ? 'image'
    : mime === 'application/pdf'
      ? 'pdf'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : null;
  if (!kind) return null;
  return {
    kind,
    mime,
    src: `data:${mime};base64,${previewData.base64}`,
    byteSize: previewData.byteSize ?? fallbackByteSize,
  };
}

export async function resolveWorkspaceFile(
  workspaceId: string | null,
  target: ParsedFileTarget,
  isMedia: boolean,
): Promise<ResolvedWorkbenchFile | null> {
  const cleaned = target.path.trim();
  if (!cleaned) return null;
  let link = null;
  if (workspaceId) {
    try {
      link = await resolveFileLinkCandidates({ kind: 'workspace', workspaceId }, [cleaned], cleaned);
    } catch {
      link = null;
    }
  }
  if (!link) {
    try {
      link = await resolveFileLinkCandidates({ kind: 'global' }, [cleaned], cleaned);
    } catch {
      link = null;
    }
  }
  if (link) {
    if (link.kind === 'directory') {
      return {
        kind: 'directory',
        name: link.displayName || target.basename,
        path: link.relativePath || cleaned,
        workspaceId: link.workspaceId,
      };
    }
    const { tab } = await loadResolvedFileTab(link);
    const name = tab.name || target.basename;
    const path = tab.relativePath || cleaned;
    if (tab.mediaInfo) return { kind: 'media', media: tab.mediaInfo, name, path };
    if (tab.previewData) {
      const converted = previewDataToMediaInfo(tab.previewData, tab.byteSize);
      if (converted) return { kind: 'media', media: converted, name, path };
    }
    if (tab.isUnsupportedBinary) return { kind: 'binary', name, path };
    return {
      kind: 'text',
      text: tab.initialText,
      name,
      path,
      workspaceId: link.workspaceId,
      resourceId: link.resourceId,
      entryId: link.entryId,
      revision: tab.revision,
      encoding: tab.encoding,
      lineEnding: tab.lineEnding,
      editable: tab.editable,
    };
  }
  if (workspaceId && !isMedia && !target.isAbsolute) {
    const fallback = await readWorkspaceRelativeFile(workspaceId, cleaned);
    if (fallback) {
      return {
        kind: 'text',
        text: fallback.text,
        name: target.basename,
        path: fallback.relativePath || cleaned,
        workspaceId,
        resourceId: fallback.resourceId,
        entryId: fallback.entryId,
        revision: fallback.revision,
        encoding: fallback.encoding,
        lineEnding: fallback.lineEnding,
        editable: fallback.editable,
      };
    }
  }
  return null;
}
