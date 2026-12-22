import type { FilesPreviewResponse, FilesTextResponse } from '../../../types';
import type { FilePreviewRequest } from '../../../lib/filePreviewNav';
import { translate } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import { buildMediaProtocolUrl, invokeCommand, readFilesMediaInfo } from '../../../lib/ipc';
import type { OpenFileTab } from './CodeEditorPane';
import { resolveMarkdownRelativeCandidate } from './MarkdownPreviewPane';

export interface ResolvedFileLink {
  workspaceId: string;
  resourceId: string;
  entryId: string;
  kind?: 'file' | 'directory';
  relativePath: string;
  displayName: string;
  byteSize?: number;
  line?: number | null;
  column?: number | null;
}

export const STREAMABLE_MEDIA_RE =
  /\.(mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac|png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
export const LEGACY_BASE64_PREVIEW_RE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
export const UNSUPPORTED_BINARY_RE =
  /\.(flv|wmv|3gp|wma|zip|tar|gz|bz2|xz|7z|rar|iso|dmg|exe|dll|so|dylib|bin|wasm|docx?|xlsx?|pptx?)$/i;

export function buildCandidateList(req: FilePreviewRequest): string[] {
  const primaryCandidate = req.baseRelativePath
    ? resolveMarkdownRelativeCandidate(req.baseRelativePath, req.candidate)
    : req.candidate;

  const candidatesToTry: string[] = [primaryCandidate];
  if (
    req.baseRelativePath &&
    primaryCandidate === req.candidate &&
    !/^(?:https?|mailto|file|sidecar):/i.test(req.candidate.trim()) &&
    !/^[a-zA-Z]:[\\/]/.test(req.candidate.trim()) &&
    !req.candidate.trim().startsWith('/') &&
    !req.candidate.trim().startsWith('\\')
  ) {
    const normalizedBase = req.baseRelativePath.replace(/\\/g, '/');
    const lastSlash = normalizedBase.lastIndexOf('/');
    if (lastSlash > 0) {
      const siblingCandidate = `${normalizedBase.slice(0, lastSlash)}/${req.candidate.trim()}`;
      candidatesToTry.unshift(siblingCandidate);
    }
  }
  return candidatesToTry;
}

export async function resolveFileLinkCandidates(
  origin: { kind: 'workspace'; workspaceId: string } | { kind: 'global' },
  candidatesToTry: string[],
  fallbackCandidate: string
): Promise<ResolvedFileLink> {
  let link: ResolvedFileLink | null = null;
  let lastResolveErr: unknown = null;
  for (const cand of candidatesToTry) {
    try {
      const resolved = await invokeCommand<ResolvedFileLink>('resolve_file_link', {
        supportedSchemaVersion: 1,
        origin,
        candidate: cand,
      });
      if (resolved?.entryId && resolved.resourceId && resolved.workspaceId) {
        link = resolved;
        break;
      }
    } catch (resolveErr) {
      lastResolveErr = resolveErr;
    }
  }

  if (!link) {
    if (lastResolveErr) throw lastResolveErr;
    throw new Error(
      translate(filesDiffsMessages, 'errResolveFile', { candidate: fallbackCandidate })
    );
  }
  return link;
}

function buildUnsupportedBinaryTab(link: ResolvedFileLink): OpenFileTab {
  return {
    entryId: link.entryId,
    name: link.displayName,
    relativePath: link.relativePath,
    revision: '',
    draftText: '',
    initialText: '',
    byteSize: link.byteSize,
    previewData: null,
    mediaInfo: null,
    isUnsupportedBinary: true,
  };
}

function buildPreviewTab(link: ResolvedFileLink, preview: FilesPreviewResponse): OpenFileTab {
  return {
    entryId: link.entryId,
    name: link.displayName,
    relativePath: link.relativePath,
    revision: '',
    draftText: '',
    initialText: '',
    byteSize: preview.byteSize ?? link.byteSize,
    previewData: {
      mime: preview.mime,
      base64: preview.base64,
      byteSize: preview.byteSize ?? link.byteSize,
    },
  };
}

export async function loadResolvedFileTab(
  link: ResolvedFileLink
): Promise<{ tab: OpenFileTab; isNonText: boolean }> {
  if (STREAMABLE_MEDIA_RE.test(link.displayName)) {
    try {
      const mediaInfo = await readFilesMediaInfo(link.workspaceId, link.resourceId, link.entryId);
      return {
        isNonText: true,
        tab: {
          entryId: link.entryId,
          name: link.displayName,
          relativePath: link.relativePath,
          revision: '',
          draftText: '',
          initialText: '',
          byteSize: mediaInfo.byteSize,
          mediaInfo: {
            kind: mediaInfo.kind,
            mime: mediaInfo.mime,
            src: buildMediaProtocolUrl(mediaInfo.protocolPath),
            byteSize: mediaInfo.byteSize,
          },
          previewData: null,
        },
      };
    } catch (err) {
      console.warn('[FilesView] Media info IPC failed, trying legacy preview fallback:', err);
    }

    if (LEGACY_BASE64_PREVIEW_RE.test(link.displayName)) {
      try {
        const preview = await invokeCommand<FilesPreviewResponse>('read_files_preview', {
          supportedSchemaVersion: 1,
          workspaceId: link.workspaceId,
          resourceId: link.resourceId,
          entryId: link.entryId,
        });
        return { isNonText: true, tab: buildPreviewTab(link, preview) };
      } catch (err) {
        console.warn('[FilesView] Legacy base64 preview IPC failed:', err);
      }
    }

    return { isNonText: true, tab: buildUnsupportedBinaryTab(link) };
  }

  if (UNSUPPORTED_BINARY_RE.test(link.displayName)) {
    return { isNonText: true, tab: buildUnsupportedBinaryTab(link) };
  }

  try {
    const textRes = await invokeCommand<FilesTextResponse>('read_files_text', {
      supportedSchemaVersion: 1,
      workspaceId: link.workspaceId,
      resourceId: link.resourceId,
      entryId: link.entryId,
    });
    return {
      isNonText: false,
      tab: {
        entryId: link.entryId,
        name: link.displayName,
        relativePath: link.relativePath,
        revision: textRes.revision || '',
        draftText: textRes.text,
        initialText: textRes.text,
        encoding: textRes.encoding,
        lineEnding: textRes.lineEnding,
        byteSize: link.byteSize,
        previewData: null,
        mediaInfo: null,
      },
    };
  } catch (textErr) {
    console.warn('[FilesView] Text read failed, trying preview fallback:', textErr);
    try {
      const preview = await invokeCommand<FilesPreviewResponse>('read_files_preview', {
        supportedSchemaVersion: 1,
        workspaceId: link.workspaceId,
        resourceId: link.resourceId,
        entryId: link.entryId,
      });
      return { isNonText: true, tab: buildPreviewTab(link, preview) };
    } catch (previewErr) {
      console.warn('[FilesView] Binary fallback opened for non-previewable file:', previewErr);
      return { isNonText: true, tab: buildUnsupportedBinaryTab(link) };
    }
  }
}
