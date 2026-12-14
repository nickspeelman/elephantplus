import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./info-button.css";

export function InfoButton({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const opener = trigger.current;
    close.current?.focus();
    return () => opener?.focus();
  }, [open]);

  return (
    <>
      <button className="info-button" type="button" aria-label={label} aria-haspopup="dialog" ref={trigger} onClick={() => setOpen(true)}>
        <span aria-hidden="true">i</span>
      </button>
      {open && createPortal((
        <div className="info-overlay" onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(false);
        }}>
          <section className="info-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
            // The explanation is read-only. Close is the dialog's only tab stop.
            if (event.key === "Tab") event.preventDefault();
          }}>
            <h2 id={titleId}>{title}</h2>
            <div className="info-dialog__copy">{children}</div>
            <button className="button button--quiet" type="button" ref={close} onClick={() => setOpen(false)}>Close</button>
          </section>
        </div>
      ), document.body)}
    </>
  );
}
