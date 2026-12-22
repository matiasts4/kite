import { describe, expect, it } from 'vitest';
import {
  File,
  FileBox,
  FileCode,
  FileCog,
  FileImage,
  FileJson,
  FileKey,
  FileLock,
  FileSliders,
  FileTerminal,
  FileText,
} from 'lucide-react';
import { resolveFileTypeIcon } from './fileTypeIcons';

describe('resolveFileTypeIcon', () => {
  it('matches exact manifest and config filenames deterministically', () => {
    expect(resolveFileTypeIcon('package.json')).toBe(FileBox);
    expect(resolveFileTypeIcon('src-tauri/Cargo.toml')).toBe(FileBox);
    expect(resolveFileTypeIcon('tsconfig.json')).toBe(FileSliders);
    expect(resolveFileTypeIcon('vite.config.ts')).toBe(FileSliders);
    expect(resolveFileTypeIcon('Dockerfile.prod')).toBe(FileCog);
    expect(resolveFileTypeIcon('Makefile')).toBe(FileTerminal);
    expect(resolveFileTypeIcon('.env.local')).toBe(FileLock);
    expect(resolveFileTypeIcon('LICENSE')).toBe(FileKey);
    expect(resolveFileTypeIcon('README.md')).toBe(FileText);
  });

  it('prefers compound extensions and falls back to extension/default icon', () => {
    expect(resolveFileTypeIcon('types/global.d.ts')).toBe(FileCode);
    expect(resolveFileTypeIcon('app.json')).toBe(FileJson);
    expect(resolveFileTypeIcon('logo.svg')).toBe(FileImage);
    expect(resolveFileTypeIcon('unknown.customext')).toBe(File);
    expect(resolveFileTypeIcon(null)).toBe(File);
  });
});
