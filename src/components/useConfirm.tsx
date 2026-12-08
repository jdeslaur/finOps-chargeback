import { useCallback, useState, type ReactNode } from 'react';
import { Dialog, type ConfirmRequest } from './ConfirmDialog';

/**
 * Promise-based confirmation for volatile operations (Cribl app guidance: confirm every
 * delete/overwrite with a prompt naming what is affected). `window.confirm` can be blocked in
 * the sandboxed iframe, so this renders an in-app dialog instead.
 */
export function useConfirm(): [(req: ConfirmRequest) => Promise<boolean>, ReactNode] {
  const [pending, setPending] = useState<{ req: ConfirmRequest; resolve: (ok: boolean) => void }>();

  const confirm = useCallback(
    (req: ConfirmRequest) => new Promise<boolean>((resolve) => setPending({ req, resolve })),
    [],
  );
  const close = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(undefined);
  };

  const dialog = pending ? <Dialog req={pending.req} onClose={close} /> : null;
  return [confirm, dialog];
}
