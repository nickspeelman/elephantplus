import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { apiRequest } from "./api";
import { prepareCameraJpeg } from "./images";
import { PhotoCrop } from "./PhotoCrop";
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

function PhotoImage({ src, className, fallback }: { src?: string; className?: string; fallback?: ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!src || failedSrc === src) return <>{fallback}</>;
  return <img src={src} className={className} alt="" onError={() => setFailedSrc(src)} />;
}

export function Avatar({ player, large = false }: { player: Pick<PlayerView, "name" | "photoRevision" | "photoUrl" | "id">; large?: boolean }) {
  const initials = player.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span className={large ? "avatar avatar--large" : "avatar"} aria-label={`${player.name} photo`}>
      <PhotoImage src={player.photoUrl} fallback={initials} />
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

export function SwapTokens({ count }: { count: number }) {
  return (
    <div className="stat swap-tokens" role="img" aria-label={`Swap tokens: ${count}`}>
      <span aria-hidden="true">Swap tokens</span>
      <span className="swap-tokens__balance" aria-hidden="true">
        <b>{count}</b>
        {Array.from({ length: count }, (_, index) => (
          <span className="swap-tokens__icon" key={index}>↔</span>
        ))}
      </span>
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

function GiftSwapOdds({ gift, compact }: { gift: GiftView; compact?: boolean }) {
  const defense = gift.defensiveLockOdds;
  const take = gift.takeLockOdds;
  if (defense === undefined && take === undefined && !gift.defensiveOfferPending) return null;
  return (
    <div className="gift-row__odds">
      {gift.defensiveOfferPending ? (
        <span>Defensive lock offered. The holder chooses <b>Lock</b> or <b>Allow swap</b>.</span>
      ) : defense !== undefined && (
        <span>
          <span><b>{odds(defense)}</b> defensive lock offer</span>
          {!compact && defense > 0 && <small>{odds(100 - defense)} no offer · swap goes through</small>}
        </span>
      )}
      {take !== undefined && (
        <span>
          <span><b>{odds(take)}</b> take lock <small>if the swap goes through</small></span>
          {!compact && !gift.isBox && <small>{odds(100 - take)} stays unlocked if the swap goes through</small>}
        </span>
      )}
      {!compact && take !== undefined && gift.holderKind === "host" && <small>Taking this gift ends the turn.</small>}
    </div>
  );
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
      {!selectable && gifts.some((gift) => !gift.defensiveOfferPending && (gift.defensiveLockOdds ?? 0) > 0) && (
        <p className="gift-odds-guide">On a defensive lock offer, the holder chooses Lock or Allow swap.</p>
      )}
      {gifts.map((gift) => {
        const rowClass = gift.photoUrl ? "gift-row gift-row--with-photo" : "gift-row";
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
              {gift.isBox && !/always unlocked/i.test(gift.state) ? (
                <span className="odds-label">Always unlocked</span>
              ) : !gift.isBox && gift.holderKind !== "host" && gift.lockOdds !== undefined && (
                <span className="odds-label"><b>{odds(gift.lockOdds)}</b> lock odds</span>
              )}
            </div>
            <GiftSwapOdds gift={gift} compact={selectable} />
            {gift.unavailableReason && <p className="unavailable">Unavailable: {gift.unavailableReason}</p>}
          </>
        );
        return selectable ? (
          <button
            type="button"
            className={`${rowClass} gift-row--button ${selected === gift.id ? "is-selected" : ""}`}
            aria-pressed={selected === gift.id}
            key={gift.id || gift.name}
            onClick={() => onSelect?.(gift)}
            disabled={Boolean(gift.unavailableReason)}
          ><PhotoImage className="gift-thumbnail" src={gift.photoUrl} />{contents}</button>
        ) : <div className={rowClass} key={gift.id || gift.name}><PhotoImage className="gift-thumbnail" src={gift.photoUrl} />{contents}</div>;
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
          <div className={player.giftPhotoUrl ? "player-row__holding player-row__holding--with-photo" : "player-row__holding"}>
            <PhotoImage className="gift-thumbnail gift-thumbnail--small" src={player.giftPhotoUrl} />
            {onGiftSelect && player.giftId
              ? <button className="row-link" type="button" onClick={() => onGiftSelect(player)}>{player.giftName ?? "No gift yet"}</button>
              : <strong>{player.giftName ?? "No gift yet"}</strong>}
            <span>{player.status}</span>
          </div>
          {phase.toLowerCase().includes("round2") && (
            <SwapTokens count={player.tokens ?? 0} />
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
  facing = "user",
}: {
  endpoint: string;
  label: string;
  onSaved: () => void | Promise<void>;
  canRemove?: boolean;
  facing?: "user" | "environment";
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<Blob>();
  const [camera, setCamera] = useState<"closed" | "opening" | "ready">("closed");
  const video = useRef<HTMLVideoElement>(null);
  const cameraSession = useRef<{ stream?: MediaStream } | undefined>(undefined);
  const hasCameraPreview = typeof navigator.mediaDevices?.getUserMedia === "function";

  function stopCamera() {
    const session = cameraSession.current;
    cameraSession.current = undefined;
    session?.stream?.getTracks().forEach((track) => track.stop());
  }

  useEffect(() => stopCamera, []);

  function closeCamera() {
    stopCamera();
    if (video.current?.srcObject) video.current.srcObject = null;
    setCamera("closed");
  }

  async function openCamera() {
    const preview = video.current;
    if (!preview || cameraSession.current) return;
    const session: { stream?: MediaStream } = {};
    cameraSession.current = session;
    setError("");
    setCamera("opening");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing }, audio: false });
      if (cameraSession.current !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      session.stream = stream;
      preview.srcObject = stream;
      await preview.play();
    } catch (reason) {
      if (cameraSession.current !== session) return;
      closeCamera();
      const denied = reason instanceof Error && (reason.name === "NotAllowedError" || reason.name === "SecurityError");
      setError(denied
        ? "Camera access is blocked. Allow it in your browser or take a photo in your Camera app and choose it here."
        : "The camera could not open. Take a photo in your Camera app and choose it here.");
    }
  }

  async function savePhoto(jpeg: Blob) {
    setBusy(true);
    try {
      await apiRequest(endpoint, { method: "PUT", body: jpeg, role: "player", headers: { "Content-Type": "image/jpeg" } });
      setPhoto(undefined);
      await onSaved();
    } finally {
      setBusy(false);
    }
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    closeCamera();
    setError("");
    setPhoto(file);
  }

  async function takePhoto() {
    const preview = video.current;
    if (!preview || camera !== "ready") return;
    setBusy(true);
    setError("");
    try {
      const frame = await prepareCameraJpeg(preview);
      closeCamera();
      setPhoto(frame);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The camera photo could not be prepared.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    closeCamera();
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

  if (photo) return <PhotoCrop photo={photo} onSave={savePhoto} onCancel={() => setPhoto(undefined)} disabled={busy} />;

  return (
    <div className="photo-control">
      <label className="button button--quiet photo-picker">
        {busy ? "Preparing photo…" : label}
        <input type="file" accept="image/*" onChange={choosePhoto} disabled={busy} />
      </label>
      {hasCameraPreview ? (
        <button className="button button--quiet" type="button" aria-expanded={camera !== "closed"} onClick={openCamera} disabled={busy}>Use camera</button>
      ) : (
        <label className="button button--quiet photo-picker">
          Use camera
          <input type="file" accept="image/*" capture={facing} onChange={choosePhoto} disabled={busy} />
        </label>
      )}
      {canRemove && <button className="text-button" type="button" onClick={remove} disabled={busy}>Remove photo</button>}
      <div className="camera-preview" hidden={camera === "closed"}>
        <video ref={video} muted playsInline autoPlay onPlaying={() => {
          if (cameraSession.current?.stream) setCamera("ready");
        }} />
        {camera === "opening" && <p role="status">Opening camera… If the preview stays blank, take a photo in your Camera app and choose it here.</p>}
        <div className="camera-preview__actions">
          <button className="button" type="button" onClick={takePhoto} disabled={busy || camera !== "ready"}>Take photo</button>
          <button className="button button--quiet" type="button" onClick={closeCamera} disabled={busy}>Cancel camera</button>
        </div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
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
