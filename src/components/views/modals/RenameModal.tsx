import React, { useState, useEffect, useRef } from 'react';
import { Sheet } from '../../ui/Sheet';
import { useMessages } from '../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';

export interface RenameModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialValue?: string;
  title?: string;
  description?: string;
  placeholder?: string;
  onSave: (newName: string) => void | Promise<void>;
}

export const RenameModal: React.FC<RenameModalProps> = ({
  isOpen,
  onClose,
  initialValue = '',
  title,
  description,
  placeholder,
  onSave,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const resolvedTitle = title ?? t('renameDefaultTitle');
  const resolvedDescription = description ?? t('renameDefaultDescription');
  const resolvedPlaceholder = placeholder ?? t('renameDefaultPlaceholder');
  const [value, setValue] = useState<string>(initialValue);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
      setIsSubmitting(false);
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      }, 50);
    }
  }, [isOpen, initialValue]);

  const handleSave = async () => {
    const trimmed = value.trim();
    if (!trimmed || isSubmitting) return;

    try {
      setIsSubmitting(true);
      await Promise.resolve(onSave(trimmed));
      onClose();
    } catch {
      // ignore
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Sheet
      open={isOpen}
      title={resolvedTitle}
      description={resolvedDescription}
      size="compact"
      onCancel={onClose}
      primary={{
        label: t('commonSave'),
        onClick: handleSave,
        disabled: !value.trim() || isSubmitting,
        loading: isSubmitting,
      }}
      secondary={{
        label: t('commonCancel'),
        onClick: onClose,
        disabled: isSubmitting,
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={resolvedPlaceholder}
        spellCheck={false}
        disabled={isSubmitting}
        className="ui-field"
        style={{ width: '100%' }}
      />
    </Sheet>
  );
};

export default RenameModal;
