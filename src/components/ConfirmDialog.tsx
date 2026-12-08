import { useEffect, useRef, type ReactNode } from 'react';

export interface ConfirmRequest {
  title: string;
  /** Names exactly what will be affected. */
  body: ReactNode;
  confirmLabel: string;
  /** Adds the "can't be undone" warning and danger styling. */
  irreversible?: boolean;
}

export function Dialog({ req, onClose }: { req: ConfirmRequest; onClose: (ok: boolean) => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onClick={() => onClose(false)}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="confirm-title">{req.title}</h3>
        <div className="dialog-body">{req.body}</div>
        {req.irreversible && <p className="text-warn">This can’t be undone.</p>}
        <div className="dialog-actions">
          <button ref={cancelRef} className="btn btn-secondary" onClick={() => onClose(false)}>Cancel</button>
          <button className={`btn ${req.irreversible ? 'btn-danger' : ''}`} onClick={() => onClose(true)}>{req.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
