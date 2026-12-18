import { buildMediaProtocolUrl } from '../../../lib/ipc';
import type { OpenFileTab } from './CodeEditorPane';

export const MAX_OPEN_FILE_TABS = 12;
export const MAX_FOLDER_CHILDREN_CACHE = 120;
export const MAX_PATH_TO_ENTRY_CACHE = 2000;

export function pruneMapLru<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  protectedKeys?: ReadonlySet<K>
): Map<K, V> {
  if (map.size <= maxEntries) return map;
  const next = new Map(map);
  for (const key of next.keys()) {
    if (next.size <= maxEntries) break;
    if (protectedKeys?.has(key)) continue;
    next.delete(key);
  }
  while (next.size > maxEntries) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

export function rebindOpenFileTabAfterRename(
  tab: OpenFileTab,
  resourceId: string,
  newEntryId: string,
  newName: string,
  newRelativePath: string
): OpenFileTab {
  return {
    ...tab,
    entryId: newEntryId,
    name: newName,
    relativePath: newRelativePath,
    mediaInfo: tab.mediaInfo
      ? {
          ...tab.mediaInfo,
          src: buildMediaProtocolUrl(`${resourceId}/${newEntryId}/${newName}`),
        }
      : tab.mediaInfo,
  };
}

export function appendOpenFileTabLru(
  tabs: OpenFileTab[],
  newTab: OpenFileTab,
  maxTabs: number = MAX_OPEN_FILE_TABS
): OpenFileTab[] {
  const deduped = tabs.filter((t) => t.entryId !== newTab.entryId);
  const combined = [...deduped, newTab];
  if (combined.length <= maxTabs) return combined;
  const next = [...combined];
  while (next.length > maxTabs) {
    const cleanIdx = next.findIndex(
      (t, idx) => idx < next.length - 1 && t.draftText === t.initialText
    );
    if (cleanIdx === -1) break;
    next.splice(cleanIdx, 1);
  }
  return next;
}
