import React from 'react';
import { Loader2 } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  children: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  icon?: React.ReactNode;
}

export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  busy = false,
  icon,
}: ConfirmDialogProps) {
  const { t } = useLanguage();
  const confirmClass =
    tone === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 text-white'
      : 'bg-emerald-700 hover:bg-emerald-800 text-white';

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={title}
      maxWidth="md"
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-10 sm:h-9 px-4 sm:min-w-[100px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center disabled:opacity-50"
          >
            {cancelLabel || t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className={`h-10 sm:h-9 px-4 sm:min-w-[100px] rounded-lg disabled:opacity-60 text-sm font-medium inline-flex items-center justify-center gap-1.5 ${confirmClass}`}
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              icon
            )}
            <span>{confirmLabel || t('common.confirm')}</span>
          </button>
        </div>
      }
    >
      <div className="flex items-start gap-3 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
        {icon && (
          <span
            className={`mt-0.5 shrink-0 w-9 h-9 rounded-full inline-flex items-center justify-center ${
              tone === 'danger'
                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      </div>
    </Modal>
  );
}
