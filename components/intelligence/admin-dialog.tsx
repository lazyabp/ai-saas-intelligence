'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Upload, X } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { t } from '@/components/locale-provider';

export function AdminDialog({
  triggerLabel,
  title,
  subtitle,
  icon = 'plus',
  variant = 'default',
  children
}: {
  triggerLabel: string;
  title: string;
  subtitle?: string;
  icon?: 'plus' | 'pencil' | 'publish';
  variant?: 'default' | 'outline';
  children: (onSuccess: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setFormKey((k) => k + 1);
    triggerRef.current?.focus();
  }, []);

  const handleSuccess = useCallback(() => {
    close();
    router.refresh();
  }, [close, router]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    const focusTimer = window.setTimeout(() => {
      const candidates = panelRef.current?.querySelectorAll<HTMLElement>(
        'input:not([type="hidden"]), select, textarea, button'
      );
      for (const el of candidates ?? []) {
        if (el.offsetParent !== null) {
          el.focus();
          break;
        }
      }
    }, 0);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={buttonVariants({ size: 'sm', variant })}
        onClick={() => setOpen(true)}
      >
        {icon === 'pencil' ? <Pencil size={14} /> : icon === 'publish' ? <Upload size={14} /> : <Plus size={14} />}
        {triggerLabel}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-dialog-title"
            className="my-6 w-full max-w-2xl rounded-lg border border-gray-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3">
              <h2 id="admin-dialog-title" className="text-base font-medium">
                {title}
                {subtitle && <span className="ml-2 text-xs font-mono text-gray-500">{subtitle}</span>}
              </h2>
              <Button type="button" size="icon" variant="ghost" onClick={close} aria-label={t('shared.cancel')}>
                <X size={16} />
              </Button>
            </div>
            <div key={formKey} className="max-h-[75vh] overflow-y-auto px-5 py-4">
              {children(handleSuccess)}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
