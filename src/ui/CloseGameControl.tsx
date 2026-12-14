import { useId, useRef, useState, type FormEvent } from "react";
import { Notice } from "./components";

const confirmationText = "New Game";

export function CloseGameControl({ onConfirm }: { onConfirm: (confirmation: string) => Promise<void> }) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function open() {
    setConfirmation("");
    setError("");
    dialog.current?.showModal();
    field.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || confirmation !== confirmationText) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm(confirmation);
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the new game. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="button button--quiet close-game-control" type="button" onClick={open}>Close and open new game</button>
      <dialog className="close-game-dialog" ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={(event) => {
        if (busy) event.preventDefault();
      }}>
        <h2 id={titleId}>Close and open new game?</h2>
        <p id={descriptionId}>The current game closes and a fresh lobby gets a new join code. You can still export this game’s history.</p>
        <form className="stack-form" onSubmit={submit}>
          <label>
            <span>Type “{confirmationText}” to proceed</span>
            <input ref={field} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy} />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="close-game-dialog__actions">
            <button className="button button--quiet" type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
            <button className="button button--primary" type="submit" disabled={busy || confirmation !== confirmationText}>
              {busy ? "Opening new game…" : "Close game and open new lobby"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
