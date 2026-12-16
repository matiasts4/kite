import { FolderIcon } from '../ChatIcons';
import {
  mentionChipLabel,
  writeMentionClipboard,
  type MentionPayload,
} from '../mentionChip';

export interface MentionDraftChipProps {
  mention: MentionPayload;
  token: string;
  onRemove: () => void;
}

export function MentionDraftChip({
  mention,
  token,
  onRemove,
}: MentionDraftChipProps) {
  const isFolder = mention.kind === 'folder';
  return (
    <span
      className={isFolder ? 'citation-chip citation-chip--folder rounded-sm' : 'citation-chip rounded-sm'}
      contentEditable={false}
      data-mention-token={token}
      data-mention-kind={mention.kind}
      onCopy={(event) => {
        event.preventDefault();
        event.stopPropagation();
        writeMentionClipboard(event.clipboardData, token);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault();
          onRemove();
        }
      }}
    >
      <span className="citation-chip__jump">
        {isFolder ? (
          <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
        ) : null}
        {mentionChipLabel(mention)}
      </span>
    </span>
  );
}
