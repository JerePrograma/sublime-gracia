import { Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

export default function Dialog({ title, submitLabel, submitDisabled, close, save, remove, children }: {
  title: string;
  submitLabel: string;
  submitDisabled?: boolean;
  close: () => void;
  save: (form: FormData) => Promise<void>;
  remove?: { confirmation: string; action: () => Promise<void> };
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const viewport = window.visualViewport;
    function syncViewport() {
      if (!element || !viewport || viewport.scale !== 1) return;
      const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      element.style.setProperty('--sheet-viewport', `${viewport.height}px`);
      element.style.setProperty('--sheet-offset', `${offset}px`);
    }
    element.showModal();
    syncViewport();
    viewport?.addEventListener('resize', syncViewport);
    viewport?.addEventListener('scroll', syncViewport);
    return () => {
      element.close();
      viewport?.removeEventListener('resize', syncViewport);
      viewport?.removeEventListener('scroll', syncViewport);
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setError('');
    setSaving(true);
    try {
      await action();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo guardar. Intentá nuevamente.');
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || submitDisabled) return;
    const form = new FormData(event.currentTarget);
    void run(() => save(form));
  }

  return (
    <dialog
      className="admin-dialog"
      ref={dialog}
      aria-labelledby="admin-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}
    >
      <form onSubmit={submit}>
        <div className="admin-dialog-heading">
          <h2 id="admin-dialog-title">{title}</h2>
          <button type="button" className="admin-icon-button" aria-label="Cerrar" onClick={close} disabled={saving}>
            <X size={20} />
          </button>
        </div>
        <div className="admin-dialog-body">
          {error && <p className="admin-notice admin-notice--error" role="alert">{error}</p>}
          <fieldset disabled={saving}>{children}</fieldset>
        </div>
        <div className="admin-dialog-actions">
          {remove && <button type="button" className="admin-button admin-button--quiet admin-remove" onClick={() => {
            if (window.confirm(remove.confirmation)) void run(remove.action);
          }} disabled={saving}><Trash2 size={15} /> Eliminar</button>}
          <button type="button" className="admin-button admin-button--quiet admin-dialog-back" onClick={close} disabled={saving}>Volver</button>
          <button className="admin-button admin-dialog-save" disabled={saving || submitDisabled}>{saving ? 'Guardando…' : submitLabel}</button>
        </div>
      </form>
    </dialog>
  );
}
