import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { apiRequest } from "./api";
import { prepareJpeg } from "./images";
import {
  type GiftView,
  type NormalizedSnapshot,
  type PlayerView,
  formatAge,
  playerName,
} from "./model";

export function Shell({
  children,
  eyebrow,
  title = "ELEPHANT+",
  actions,
  wide = false,
}: {
  children: ReactNode;
  eyebrow?: string;
  title?: string;
  actions?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="app-shell">
      <header className="brand-bar">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">E+</span>
          <div>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h1>{title}</h1>
          </div>
        </div>
        {actions && <div className="header-actions">{actions}</div>}
      </header>
      <main className={wide ? "page page--wide" : "page"}>{children}</main>
    </div>
  );
}

export function Panel({
  children,
  title,
  subtitle,
  className = "",
  actions,
}: {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  className?: string;
  actions?: ReactNode;
}) {
  return (
    <section className={`panel ${className}`}>
      {(title || subtitle || actions) && (
        <header className="panel__header">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="panel__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "error" | "success" | "warning" }) {
  return <div className={`notice notice--${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

export function Busy({ label = "Checking the game…" }: { label?: string }) {
  return <div className="busy"><span className="spinner" aria-hidden="true" /> <span>{label}</span></div>;
}

export function PhaseBadge({ phase }: { phase: string }) {
  const names: Record<string, string> = {
    lobby: "Lobby",
    opening: "Round 1 · Opening",
    round2: "Round 2 · Token trades",
    round3: "Round 3 · Locking and pool",
    reveal: "Reveal and settlement",
    finished: "Finished",
  };
  const label = names[phase] ?? phase.replace(/[_-]+/g, " ");
  return <span className={`phase-badge phase-badge--${phase.toLowerCase()}`}>{label}</span>;
}

export function Avatar({ player, large = false }: { player: Pick<PlayerView, "name" | "photoRevision" | "photoUrl" | "id">; large?: boolean }) {
  const initials = player.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span className={large ? "avatar avatar--large" : "avatar"} aria-label={`${player.name} photo`}>
      {player.photoUrl ? (
        <img src={player.photoUrl} alt="" />
      ) : initials}
    </span>
  );
}

export function Person({ player, prominent = false }: { player?: PlayerView; prominent?: boolean }) {
  if (!player) return <span className="muted">Waiting…</span>;
  return (
    <div className={prominent ? "person person--prominent" : "person"}>
      <Avatar player={player} large={prominent} />
      <div>
        <strong>{player.name}</strong>
        <span>{player.pronouns}</span>
      </div>
    </div>
  );
}

export function PublicOrder({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const order = snapshot.order.length ? snapshot.order : snapshot.players.map((p) => p.id);
  if (!order.length) return <p className="empty-copy">The order appears when the round begins.</p>;
  return (
    <ol className="initiative-list">
      {order.map((id, index) => {
        const current = id === snapshot.scheduledPlayerId || index === snapshot.orderIndex;
        const complete = snapshot.orderIndex >= 0 && index < snapshot.orderIndex;
        return (
          <li key={`${id}-${index}`} className={current ? "is-current" : complete ? "is-complete" : ""}>
            <span className="initiative-list__marker">{complete ? "✓" : index + 1}</span>
            <span>{playerName(snapshot, id)}</span>
            {current && <strong>Current scheduled turn</strong>}
          </li>
        );
      })}
    </ol>
  );
}

function odds(value?: number): string {
  return value === undefined ? "—" : `${value.toFixed(1)}%`;
}

export function GiftRows({
  gifts,
  selectable,
  selected,
  onSelect,
  onHolderSelect,
}: {
  gifts: GiftView[];
  selectable?: boolean;
  selected?: string;
  onSelect?: (gift: GiftView) => void;
  onHolderSelect?: (gift: GiftView) => void;
}) {
  return (
    <div className="data-list">
      {gifts.map((gift) => {
        const contents = (
          <>
            <div className="gift-row__name">
              <strong>{gift.name}</strong>
              {onHolderSelect && gift.holderId && !selectable
                ? <button className="row-link" type="button" onClick={() => onHolderSelect(gift)}>{gift.holderName}</button>
                : <span>{gift.holderName}</span>}
            </div>
            <div className="gift-row__state">
              <span className={`status-chip ${/lock/i.test(gift.state) ? "status-chip--locked" : ""}`}>{gift.state}</span>
              {gift.isBox ? (
                <span className="odds-label">Always unlocked</span>
              ) : (
                <span className="odds-label"><b>{odds(gift.lockOdds)}</b> lock odds</span>
              )}
            </div>
            {(gift.defensiveLockOdds !== undefined || gift.takeLockOdds !== undefined) && (
              <div className="gift-row__odds">
                <span><b>{odds(gift.defensiveLockOdds)}</b> defensive lock</span>
                <span><b>{odds(gift.takeLockOdds)}</b> take lock <small>if the swap goes through</small></span>
              </div>
            )}
            {gift.unavailableReason && <p className="unavailable">Unavailable: {gift.unavailableReason}</p>}
          </>
        );
        return selectable ? (
          <button
            type="button"
            className={`gift-row gift-row--button ${selected === gift.id ? "is-selected" : ""}`}
            key={gift.id || gift.name}
            onClick={() => onSelect?.(gift)}
            disabled={Boolean(gift.unavailableReason)}
          >{contents}</button>
        ) : <div className="gift-row" key={gift.id || gift.name}>{gift.photoUrl && <img className="gift-thumbnail" src={gift.photoUrl} alt="" />}{contents}</div>;
      })}
      {!gifts.length && <p className="empty-copy">No gifts match this search.</p>}
    </div>
  );
}

export function PlayerRows({
  players,
  ownPlayerId,
  phase,
  onGiftSelect,
}: {
  players: PlayerView[];
  ownPlayerId?: string;
  phase: string;
  onGiftSelect?: (player: PlayerView) => void;
}) {
  return (
    <div className="data-list">
      {players.map((player) => (
        <article key={player.id || player.name} className={`player-row ${player.id === ownPlayerId ? "is-you" : ""}`}>
          <Person player={player} />
          <div className="player-row__holding">
            {player.giftPhotoUrl && <img className="gift-thumbnail gift-thumbnail--small" src={player.giftPhotoUrl} alt="" />}
            {onGiftSelect && player.giftId
              ? <button className="row-link" type="button" onClick={() => onGiftSelect(player)}>{player.giftName ?? "No gift yet"}</button>
              : <strong>{player.giftName ?? "No gift yet"}</strong>}
            <span>{player.status}</span>
          </div>
          {phase.toLowerCase().includes("round2") && (
            <div className="stat"><span>Swap tokens</span><b>{player.tokens ?? 0}</b></div>
          )}
          {phase.toLowerCase().includes("round3") && (
            <>
              <div className="stat"><span>Draw weight</span><b>{player.drawWeight === undefined ? "—" : `${player.drawWeight.toFixed(2)}×${player.drawRank ? ` · #${player.drawRank}` : ""}`}</b></div>
              <div className="stat"><span>Pass status</span><b>{player.passStatus ?? player.status}</b></div>
            </>
          )}
          {player.decidingNow && <span className="status-chip status-chip--active">Deciding now</span>}
          {player.scheduledNow && <span className="status-chip">Current scheduled turn</span>}
          {player.poolFavorite && (
            <span className="favorite-badge">{player.tiedPoolFavorite ? "Tied pool favorite" : "Zonk pool favorite"}</span>
          )}
        </article>
      ))}
      {!players.length && <p className="empty-copy">No players match this search.</p>}
    </div>
  );
}

export function QrJoin({ url, code }: { url: string; code?: string }) {
  const [dataUrl, setDataUrl] = useState("");
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { width: 560, margin: 2, color: { dark: "#17142eff", light: "#ffffffff" }, errorCorrectionLevel: "M" })
      .then((value) => { if (!cancelled) setDataUrl(value); })
      .catch(() => { if (!cancelled) setDataUrl(""); });
    return () => { cancelled = true; };
  }, [url]);
  return (
    <div className="qr-join">
      <div className="qr-frame">{dataUrl ? <img src={dataUrl} alt={`QR code for ${url}`} /> : <Busy label="Making QR code…" />}</div>
      <div className="qr-copy">
        <p className="eyebrow">Join the exchange</p>
        {code && <strong className="join-code">{code}</strong>}
        <a href={url}>{url}</a>
      </div>
    </div>
  );
}

export function RefreshStatus({
  lastChecked,
  onRefresh,
  refreshing,
}: {
  lastChecked?: number;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="refresh-status">
      <span>{lastChecked ? `Last checked ${formatAge(Date.now() - lastChecked)}` : "Not checked yet"}</span>
      <button className="button button--quiet" type="button" onClick={onRefresh} disabled={refreshing}>
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );
}

export function PhotoControl({
  endpoint,
  label,
  onSaved,
  canRemove = true,
}: {
  endpoint: string;
  label: string;
  onSaved: () => void | Promise<void>;
  canRemove?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const jpeg = await prepareJpeg(file);
      await apiRequest(endpoint, { method: "PUT", body: jpeg, role: "player", headers: { "Content-Type": "image/jpeg" } });
      await onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Photo upload failed. Your seat is still safe.");
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  }
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await apiRequest(endpoint, { method: "DELETE", role: "player" });
      await onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Photo removal failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="photo-control">
      <label className="button button--quiet">
        {busy ? "Preparing photo…" : label}
        <input type="file" accept="image/*" onChange={upload} disabled={busy} />
      </label>
      <label className="button button--quiet">
        Use camera
        <input type="file" accept="image/*" capture="environment" onChange={upload} disabled={busy} />
      </label>
      {canRemove && <button className="text-button" type="button" onClick={remove} disabled={busy}>Remove photo</button>}
      {error && <Notice tone="error">{error} Try again when you’re ready.</Notice>}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="search-box">
      <span className="sr-only">{placeholder}</span>
      <input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

export function ConfirmForm({
  label,
  placeholder,
  onSubmit,
  disabled,
}: {
  label: string;
  placeholder: string;
  onSubmit: (value: string) => Promise<void>;
  disabled?: boolean;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
      setValue("");
    } catch {
      // Keep the entered answer so the host can retry after the error shown by the console.
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="inline-form" onSubmit={submit}>
      <label><span>{label}</span><input value={value} onChange={(event) => setValue(event.target.value)} placeholder={placeholder} /></label>
      <button className="button" type="submit" disabled={disabled || busy || !value.trim()}>{busy ? "Saving…" : "Confirm"}</button>
    </form>
  );
}

export function relativeTimestamp(value?: string): string {
  if (!value) return "Empty";
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(time) : value;
}

export function useJoinUrl(snapshot: NormalizedSnapshot): string {
  return useMemo(() => {
    if (snapshot.joinUrl) return snapshot.joinUrl;
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("view", "player");
    if (snapshot.code) url.searchParams.set("game", snapshot.code);
    return url.toString();
  }, [snapshot.code, snapshot.joinUrl]);
}
