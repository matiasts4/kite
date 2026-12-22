import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import type {
  FilesResourceResponse,
  FilesDirectoryResponse,
  FilesTextResponse,
  FilesPreviewResponse,
  FilesMediaInfoResponse,
  FilesEntryMutationResponse,
  FilesEntryDeleteResponse,
} from '../../types';
import { invokeCommand } from './core';

export async function ensureFilesResource(
  workspaceId: string,
  resourceId?: string | null
): Promise<FilesResourceResponse> {
  return invokeCommand<FilesResourceResponse>('ensure_files_resource', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId: resourceId ?? null,
  });
}

export async function listFilesDirectory(
  workspaceId: string,
  resourceId: string,
  parentEntryId: string
): Promise<FilesDirectoryResponse> {
  return invokeCommand<FilesDirectoryResponse>('list_files_directory', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    parentEntryId,
  });
}

export async function readFilesText(
  workspaceId: string,
  resourceId: string,
  entryId: string
): Promise<FilesTextResponse> {
  return invokeCommand<FilesTextResponse>('read_files_text', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
  });
}

export async function saveFilesText(
  workspaceId: string,
  resourceId: string,
  entryId: string,
  revision: string,
  text: string
): Promise<FilesTextResponse> {
  return invokeCommand<FilesTextResponse>('save_files_text', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
    expectedRevision: revision,
    text,
  });
}

export async function readFilesPreview(
  workspaceId: string,
  resourceId: string,
  entryId: string
): Promise<FilesPreviewResponse> {
  return invokeCommand<FilesPreviewResponse>('read_files_preview', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
  });
}

export async function readFilesMediaInfo(
  workspaceId: string,
  resourceId: string,
  entryId: string
): Promise<FilesMediaInfoResponse> {
  return invokeCommand<FilesMediaInfoResponse>('read_files_media_info', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
  });
}

export function buildMediaProtocolUrl(protocolPath: string): string {
  const normalized = protocolPath.replace(/^\/+/, '');
  try {
    if (isTauri()) {
      return convertFileSrc(normalized, 'kite-media');
    }
  } catch (err) {
    console.warn('[files] convertFileSrc failed, falling back to kite-media URL:', err);
  }
  return `http://kite-media.localhost/${encodeURIComponent(normalized)}`;
}

export async function createFilesEntry(
  workspaceId: string,
  resourceId: string,
  parentEntryId: string | null,
  name: string,
  kind: 'file' | 'directory'
): Promise<FilesEntryMutationResponse> {
  return invokeCommand<FilesEntryMutationResponse>('create_files_entry', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    parentEntryId,
    name,
    kind,
  });
}

export async function renameFilesEntry(
  workspaceId: string,
  resourceId: string,
  entryId: string,
  newName: string
): Promise<FilesEntryMutationResponse> {
  return invokeCommand<FilesEntryMutationResponse>('rename_files_entry', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
    newName,
  });
}

export async function deleteFilesEntry(
  workspaceId: string,
  resourceId: string,
  entryId: string
): Promise<FilesEntryDeleteResponse> {
  return invokeCommand<FilesEntryDeleteResponse>('delete_files_entry', {
    supportedSchemaVersion: 1,
    workspaceId,
    resourceId,
    entryId,
  });
}

export interface WorkspaceEntriesResponse {
  schemaVersion: number;
  workspaceId: string;
  rootPath?: string;
  rootName?: string;
  topLevelFolders: string[];
  folders: string[];
  files: string[];
  truncated: boolean;
}

export async function listWorkspaceEntries(
  workspaceId: string,
  options?: { maxFolders?: number; maxFiles?: number }
): Promise<WorkspaceEntriesResponse> {
  return invokeCommand<WorkspaceEntriesResponse>('list_workspace_entries', {
    supportedSchemaVersion: 1,
    workspaceId,
    ...(options?.maxFolders !== undefined ? { maxFolders: options.maxFolders } : {}),
    ...(options?.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
  });
}

export async function closeFilesResource(resourceId: string): Promise<{ closed: boolean }> {
  return invokeCommand<{ closed: boolean }>('close_files_resource', { resourceId });
}

export async function revealFile(params: {
  workspaceId?: string | null;
  relativePath?: string;
  path?: string;
}): Promise<void> {
  return invokeCommand<void>('reveal_file', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

export async function openFileDefault(params: {
  workspaceId?: string | null;
  relativePath?: string;
  path?: string;
}): Promise<void> {
  return invokeCommand<void>('open_file_default', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

export interface LocalHtmlPreviewSession {
  sessionId: string;
  url: string;
  entryFile: string;
  rootDir: string;
  port: number;
}

export async function startLocalHtmlPreview(params: {
  workspaceId?: string | null;
  relativePath?: string;
  path?: string;
}): Promise<LocalHtmlPreviewSession> {
  return invokeCommand<LocalHtmlPreviewSession>('start_local_html_preview', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

export async function stopLocalHtmlPreview(sessionId: string): Promise<{ ok: boolean; stopped: boolean }> {
  return invokeCommand<{ ok: boolean; stopped: boolean }>('stop_local_html_preview', {
    supportedSchemaVersion: 1,
    sessionId,
  });
}
