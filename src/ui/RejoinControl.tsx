import { useId, useRef, useState, type FormEvent } from "react";
import { Notice } from "./components";
import type { PlayerView } from "./model";

export interface RejoinDetails {
  url: string;
  code?: string;
}

export function RejoinControl({ players, issue }: {
  players: PlayerView[];
  issue: (playerId: string) => Promise<RejoinDetails>;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [playerId, setPlayerId] = useState("");
  const [details, setDetails] = useState<RejoinDetails>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const player = players.find((entry) => entry.id === playerId);

  function clearDetails() {
    setDetails(undefined);
    setError("");
    setCopyStatus("");
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!player || busy) return;
    clearDetails();
    setBusy(true);
    try {
      setDetails(await issue(player.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create a rejoin code.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!details) return;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(details.url);
        setCopyStatus("Link copied.");
        return;
      }
    } catch { /* The link can also be selected and copied. */ }
    setCopyStatus("Select the link to copy it.");
  }

  return (
    <>
      <button className="button button--quiet" type="button" onClick={() => dialog.current?.showModal()}>Rejoin codes</button>
      <dialog className="close-game-dialog" ref={dialog} aria-labelledby={titleId} onClose={() => {
        setPlayerId("");
        clearDetails();
      }} onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <h2 id={titleId}>Help a player rejoin</h2>
        <p>Ask them to scan the room QR. If they need to recover their seat, read the code aloud or send them the link.</p>
        <form className="stack-form" onSubmit={create}>
          <label>
            <span>Player to rejoin</span>
            <select required value={player?.id ?? ""} disabled={busy} onChange={(event) => {
              setPlayerId(event.target.value);
              clearDetails();
            }}>
              <option value="">Choose a player</option>
              {players.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          {details && player && (
            <div className="host-rejoin-details">
              {details.code && <><span>Rejoin code for {player.name}</span><strong>{details.code}</strong></>}
              <p>Single use. Expires in 30 minutes.</p>
              <label>
                <span>Shareable rejoin link</span>
                <input readOnly value={details.url} onFocus={(event) => event.currentTarget.select()} />
              </label>
              <button className="button" type="button" onClick={() => void copy()}>Copy link</button>
              {copyStatus && <span role="status">{copyStatus}</span>}
            </div>
          )}
          <div className="close-game-dialog__actions">
            <button className="button button--quiet" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Done</button>
            <button className="button button--primary" type="submit" disabled={!player || busy}>
              {busy ? "Creating…" : details ? "Create new code" : "Create rejoin code"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
