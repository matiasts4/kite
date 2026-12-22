import React from 'react';
import {
  File,
  FileCog,
  FileLock,
  FileTerminal,
  Folder,
  FolderOpen,
  type LucideIcon,
} from 'lucide-react';
import {
  COMPOUND_FILE_EXTENSIONS,
  FILE_ICON_BY_EXTENSION,
  FILE_ICON_BY_NAME,
} from './fileTypeIconTables';

const DEFAULT_STROKE_WIDTH = 1.65;

function getFilename(filePath: string | null | undefined): string {
  if (!filePath) return '';
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
}

function getExtension(filename: string): string {
  const lowerName = filename.toLowerCase();
  const compound = COMPOUND_FILE_EXTENSIONS.find((ext) => lowerName.endsWith(`.${ext}`));
  if (compound) return compound;

  const lastDot = filename.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === filename.length - 1) return '';
  return filename.slice(lastDot + 1).toLowerCase();
}

function ownIcon(
  table: Readonly<Record<string, LucideIcon>>,
  key: string
): LucideIcon | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export function resolveFileTypeIcon(filePath: string | null | undefined): LucideIcon {
  const filename = getFilename(filePath);
  if (!filename) return File;

  const lower = filename.toLowerCase();
  const exact = ownIcon(FILE_ICON_BY_NAME, lower);
  if (exact) return exact;

  if (lower === '.env' || lower.startsWith('.env.')) return FileLock;
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return FileCog;
  if (lower === 'makefile' || lower.startsWith('makefile.')) return FileTerminal;

  return ownIcon(FILE_ICON_BY_EXTENSION, getExtension(filename)) ?? File;
}

export interface FileTypeIconProps {
  filePath: string | null | undefined;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const FileTypeIcon: React.FC<FileTypeIconProps> = ({
  filePath,
  size = 13,
  strokeWidth = DEFAULT_STROKE_WIDTH,
  className,
  style,
}) => {
  const IconComp = resolveFileTypeIcon(filePath);
  return (
    <IconComp
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
};

export interface FolderTypeIconProps {
  open?: boolean;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const FolderTypeIcon: React.FC<FolderTypeIconProps> = ({
  open = false,
  size = 13,
  strokeWidth = DEFAULT_STROKE_WIDTH,
  className,
  style,
}) => {
  const IconComp = open ? FolderOpen : Folder;
  return (
    <IconComp
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={style}
      aria-hidden="true"
    />
  );
};
