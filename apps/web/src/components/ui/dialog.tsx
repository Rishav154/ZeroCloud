"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function Dialog({
  open,
  onClose,
  title,
  children,
  label,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    return () => { if (dialog.open) dialog.close(); };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialogRef}
      className={`zc-dialog ${className}`}
      aria-label={label}
      aria-labelledby={label ? undefined : "zc-dialog-title"}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <header className="zc-dialog-header">
        <h2 id={label ? undefined : "zc-dialog-title"}>{title}</h2>
        <button type="button" className="zc-dialog-close" aria-label="Close dialog" onClick={onClose}>×</button>
      </header>
      <div className="zc-dialog-body">{children}</div>
    </dialog>
  );
}
