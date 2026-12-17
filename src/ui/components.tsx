import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { hasGifHeader, PROFILE_GIF_MIME } from "../shared/profile-gif";
import elephantMark from "./elephant-white.png";
import { apiRequest } from "./api";
import { giftIsAvailable, giftsForPhase } from "./DirectoryFilters";
import { InfoButton } from "./InfoButton";
import { isGifDataUrl, prepareCameraJpeg, readImageBytes } from "./images";
import { PhotoCrop } from "./PhotoCrop";
import {
  type GiftView,
  type NormalizedSnapshot,
  type PlayerView,
  formatAge,
  playerName,
} from "./model";
import "./directory-odds.css";

export function Shell({
  children,
  eyebrow,
  phase,
  actions,
  wide = false,
}: {
  children: ReactNode;
  eyebrow?: string;
  phase?: string;
  actions?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="app-shell">
      <header className="brand-bar">
        <div className="toolbar-brand">
          <WhiteElephantMark label={eyebrow ? `ELEPHANT+ · ${eyebrow}` : "ELEPHANT+"} />
          {phase && <RoundHeading phase={phase} compact />}
        </div>
        {actions && <div className="header-actions">{actions}</div>}
      </header>
      <main className={wide ? "page page--wide" : "page"}>{children}</main>
    </div>
  );
}

export function WhiteElephantMark({ label = "ELEPHANT+" }: { label?: string }) {
  return <img className="brand-mark" src={elephantMark} alt={label} width={30} height={30} />;
}

const roundLabels: Record<string, [name: string, description?: string]> = {
  lobby: ["Lobby"],
  opening: ["Round 1", "Opening"],
  round2: ["Round 2", "Token trades"],
  round3: ["Round 3", "Locking and pool"],
  reveal: ["Reveal and settlement"],
  finished: ["Game over"],
};

export function RoundHeading({ phase, compact = false }: { phase: string; compact?: boolean }) {
  const [name, description] = roundLabels[phase.toLowerCase()] ?? [phase.replace(/[_-]+/g, " ")];
  return (
    <div className={compact ? "round-heading round-heading--toolbar" : "round-heading"}>
      <h1>{name}</h1>
      {description && <span className={compact ? "sr-only" : undefined}>{description}</span>}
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

function PhotoImage({ src, className, fallback }: { src?: string; className?: string; fallback?: ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!src || failedSrc === src) return <>{fallback}</>;
  return <img src={src} className={className} alt="" onError={() => setFailedSrc(src)} />;
}

export function Avatar({ player, large = false }: { player: Pick<PlayerView, "name" | "photoRevision" | "photoUrl" | "id">; large?: boolean }) {
  const initials = player.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  const animated = isGifDataUrl(player.photoUrl);
  return (
    <span className={large ? "avatar avatar--large" : "avatar"} aria-label={`${player.name} photo`}>
      {animated ? (
        <>
          <PhotoImage src={player.photoUrl} className="avatar__gif" />
          <b className="avatar__gif-initials" aria-hidden="true">{initials}</b>
        </>
      ) : <PhotoImage src={player.photoUrl} fallback={initials} />}
    </span>
  );
}

export function playerIsLocked(player?: Pick<PlayerView, "status">): boolean {
  return player?.status.toLowerCase() === "locked";
}

export function Person({ player, prominent = false }: { player?: PlayerView; prominent?: boolean }) {
  if (!player) return <span className="muted">Waiting…</span>;
  return (
    <div className={`person${prominent ? " person--prominent" : ""}${playerIsLocked(player) ? " person--locked" : ""}`}>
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
            {current && <strong>Current turn</strong>}
          </li>
        );
      })}
    </ol>
  );
}

function odds(value?: number): string {
  return value === undefined ? "—" : `${value.toFixed(1)}%`;
}

const shieldedGiftReason = "Shielded until someone chooses to pass or Round 2 ends.";

function giftUnavailableReason(gift: GiftView): string | undefined {
  if (/shield/i.test(gift.state)) return shieldedGiftReason;
  if (gift.unavailableReason) return gift.unavailableReason;
  if (/\blocked\b/i.test(gift.state)) return "This gift is locked.";
  return undefined;
}

function LockOddsExplanation() {
  return (
    <>
      <p><b>Lock Odds</b> start at the gift’s base each turn and rise when the gift is taken.</p>
      <p><b>Defensive Lock</b> is the chance that a player holding the target gift gets an offer. If offered, the holder chooses <b>Lock</b> or <b>Allow swap</b>. A host trade skips this roll.</p>
      <p><b>Take Lock</b> is the chance the gift reaches 100% and locks with the taker if the swap goes through. At 0%, the swap can still raise the odds for future takes.</p>
      <ul>
        <li>A successful take of an ordinary gift adds a random amount to its lock odds, including on a host trade. Repeated takes of that gift and longer chains make the increases bigger.</li>
        <li><b>At the end of the turn</b>, most gains cool off. The base lock odds are the floor. A host trade ends the turn and saves the full gain on unlocked gifts.</li>
        <li>A full pass through the order raises base lock odds, including on the host table. A gift that reaches 100% locks with its player. That’s a <b>cycle lock</b>. A gift at 100% on the host table locks with the player who takes it.</li>
      </ul>
      <p>Gifts start Round 3 at 40% lock odds or less. Gifts that were taken more often when available in Round 2 start with lower odds and build them more slowly.</p>
    </>
  );
}

function GiftSwapOdds({ gift, showInfo, unavailableReason }: { gift: GiftView; showInfo: boolean; unavailableReason?: string }) {
  if (gift.isBox) return null;
  const hostGift = gift.holderKind === "host";
  const defense = hostGift || gift.defensiveOfferPending ? undefined : gift.defensiveLockOdds;
  const current = gift.defensiveOfferPending || defense !== undefined
    ? undefined
    : gift.lockOdds;
  const take = gift.takeLockOdds;
  if (defense === undefined && current === undefined && take === undefined && !gift.defensiveOfferPending) return null;
  return (
    <div className="gift-row__odds directory-odds" aria-label={`Lock odds for ${gift.name}`}>
      {gift.defensiveOfferPending && (
        <strong className="directory-odds__outcome">Defensive lock offered. {gift.holderName} chooses Lock or Allow swap.</strong>
      )}
      <div className="directory-odds__line">
        {current !== undefined && (
          <span className="directory-odds__metric"><b>{odds(current)}</b> {hostGift ? "Base Lock Odds" : "Lock Odds"}</span>
        )}
        {defense !== undefined && (
          <span className="directory-odds__metric"><b>{odds(defense)}</b> Defensive Lock</span>
        )}
        {(defense !== undefined || current !== undefined) && take !== undefined && <span className="directory-odds__separator" aria-hidden="true">|</span>}
        {take !== undefined && (
          <span className="directory-odds__metric"><b>{odds(take)}</b> Take Lock</span>
        )}
        {showInfo && (
          <InfoButton label={`Explain lock odds for ${gift.name}`} title="How lock odds work">
            <LockOddsExplanation />
            {unavailableReason && <p><b>Availability now:</b> {unavailableReason}</p>}
          </InfoButton>
        )}
      </div>
    </div>
  );
}

function normalizedDrawStatus(player: PlayerView): string {
  return (player.drawStatus ?? player.passStatus ?? player.status).toLowerCase();
}

export function playerIsEligibleForDraw(player: PlayerView): boolean {
  const status = normalizedDrawStatus(player);
  return status === "awaiting-draw" || status.includes("awaiting") || status.includes("pending");
}

export function currentDrawOddsPercent(player: PlayerView, players: PlayerView[]): number | undefined {
  if (!playerIsEligibleForDraw(player) || player.drawWeight === undefined) return undefined;
  const total = players.reduce((sum, candidate) => (
    playerIsEligibleForDraw(candidate) && candidate.drawWeight !== undefined
      ? sum + Math.max(0, candidate.drawWeight)
      : sum
  ), 0);
  return total > 0 ? Math.max(0, player.drawWeight) / total * 100 : undefined;
}

function drawStatusLabel(player: PlayerView): string {
  const status = normalizedDrawStatus(player);
  if (playerIsLocked(player)) return "Locked · out of the draw";
  if (player.scheduledNow || status === "current-scheduled-turn") return "Current turn";
  if (status === "locked" || status === "out-of-draw") return "Out of the draw";
  if (playerIsEligibleForDraw(player)) return "Awaiting draw";
  if (status === "already-drawn-this-pass" || status.includes("eligible-again-next-pass") || status.includes("next-pass")) {
    return "Already drawn this pass";
  }
  return player.passStatus?.replaceAll("-", " ") ?? player.status;
}

function PlayerDrawOdds({
  player,
  drawRoster,
  showWeight,
}: {
  player: PlayerView;
  drawRoster: PlayerView[];
  showWeight: boolean;
}) {
  const share = currentDrawOddsPercent(player, drawRoster);
  const eligibleCount = drawRoster.filter(playerIsEligibleForDraw).length;
  const eligible = playerIsEligibleForDraw(player);
  const displayedShare = share === undefined ? (eligible ? undefined : 0) : share;
  const status = drawStatusLabel(player);
  return (
    <div className="player-row__draw directory-odds" aria-label={`Draw odds for ${player.name}`}>
      <div className="directory-odds__line">
        <span className="directory-odds__metric"><b>{odds(displayedShare)}</b> Draw Odds</span>
        {showWeight && player.drawWeight !== undefined && (
          <>
            <span className="directory-odds__separator" aria-hidden="true">|</span>
            <span className="directory-odds__metric"><b>{player.drawWeight.toFixed(2)}×</b> Weight</span>
          </>
        )}
        <InfoButton label={`Explain draw odds for ${player.name}`} title="How draw odds work">
          <p><b>Draw Odds</b> is {player.name}’s share of all eligible draw weights at the last check. Only players marked <b>Awaiting draw</b> are included.</p>
          <p>Weight starts at 1× and rises with active-game waiting time since that player’s last completed Round 3 decision. Paused time does not count.</p>
          <p><b>{player.name} at the last check:</b> {player.drawWeight === undefined ? "No active draw weight." : `${player.drawWeight.toFixed(2)}× weight.`} {eligible && player.drawRank ? `Rank ${player.drawRank} of ${eligibleCount} eligible.` : status}</p>
          {status === "Already drawn this pass" && <p>{player.name} can be drawn again next pass if still trading.</p>}
          <p>Odds can change before the current chain ends. The host then draws randomly using the updated weights.</p>
        </InfoButton>
      </div>
      <span className="directory-odds__status">{status}</span>
    </div>
  );
}

export function GiftPhotoButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button className="gift-photo-button" type="button" aria-label={`Add photo of ${name}`} onClick={onClick}>
      <strong>{name}</strong>
      <span>Add photo</span>
    </button>
  );
}

export function GiftRows({
  gifts,
  selectable,
  selected,
  onSelect,
  onHolderSelect,
  giftPhotoId,
  onGiftPhoto,
  phase,
}: {
  gifts: GiftView[];
  selectable?: boolean;
  selected?: string;
  onSelect?: (gift: GiftView) => void;
  onHolderSelect?: (gift: GiftView) => void;
  giftPhotoId?: string;
  onGiftPhoto?: () => void;
  phase?: string;
}) {
  const visibleGifts = giftsForPhase(gifts, phase);
  const showOpeningStatus = !selectable && phase?.toLowerCase() === "opening";
  const hasLockOdds = visibleGifts.some((gift) => !gift.isBox && (
    gift.lockOdds !== undefined || gift.defensiveLockOdds !== undefined || gift.takeLockOdds !== undefined
  ));
  return (
    <div className="data-list">
      {selectable && hasLockOdds && (
        <div className="directory-odds-guide">
          <span>Lock odds for this decision</span>
          <InfoButton label="Explain lock odds" title="How lock odds work"><LockOddsExplanation /></InfoButton>
        </div>
      )}
      {visibleGifts.map((gift) => {
        const rowClass = gift.photoUrl ? "gift-row gift-row--with-photo" : "gift-row";
        const available = giftIsAvailable(gift, selectable ? undefined : phase);
        const unopened = showOpeningStatus && gift.holderKind === "wrapped";
        const status = showOpeningStatus
          ? (unopened ? "Unopened" : "Opened")
          : (available ? "Available" : "Unavailable");
        const statusClass = showOpeningStatus ? "status-chip" : `status-chip status-chip--${available ? "available" : "unavailable"}`;
        const shielded = /shield/i.test(gift.state);
        const unavailableReason = available ? undefined : giftUnavailableReason(gift);
        const hasOdds = !gift.isBox && (
          gift.lockOdds !== undefined
          || gift.defensiveLockOdds !== undefined
          || gift.takeLockOdds !== undefined
          || gift.defensiveOfferPending
        );
        const contents = (
          <>
            <div className="gift-row__name">
              {!selectable && onGiftPhoto && gift.id === giftPhotoId
                ? <GiftPhotoButton name={gift.name} onClick={onGiftPhoto} />
                : <strong>{gift.name}</strong>}
              {!unopened && (onHolderSelect && gift.holderId && !selectable
                ? <button className="row-link" type="button" onClick={() => onHolderSelect(gift)}>{gift.holderName}</button>
                : <span>{gift.holderName}</span>)}
            </div>
            <div className="gift-row__state">
              <span className={statusClass}>{status}</span>
              {shielded && (
                <span className="gift-shield" role="img" aria-label={unavailableReason ?? "Shielded"} title={unavailableReason ?? "Shielded"}>🛡️</span>
              )}
              {!selectable && !available && !shielded && !hasOdds && unavailableReason && (
                <InfoButton label={`Explain why ${gift.name} is unavailable`} title={`${gift.name} is unavailable`}>
                  <p>{unavailableReason}</p>
                </InfoButton>
              )}
              {gift.isBox && <span className="gift-state-detail">Always unlocked</span>}
            </div>
            <GiftSwapOdds gift={gift} showInfo={!selectable} unavailableReason={unavailableReason} />
            {selectable && unavailableReason && <p className="unavailable">Unavailable: {unavailableReason}</p>}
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
      {!visibleGifts.length && <p className="empty-copy">No gifts match these filters.</p>}
    </div>
  );
}

export function PlayerRows({
  players,
  heldGifts,
  drawRoster = players,
  showDrawWeight = false,
  ownPlayerId,
  phase,
  onGiftSelect,
}: {
  players: PlayerView[];
  heldGifts?: GiftView[];
  drawRoster?: PlayerView[];
  showDrawWeight?: boolean;
  ownPlayerId?: string;
  phase: string;
  onGiftSelect?: (player: PlayerView) => void;
}) {
  const round = phase.toLowerCase();
  const giftById = new Map(heldGifts?.map((gift) => [gift.id, gift]));
  const showOpeningStatus = Boolean(heldGifts && round === "opening");
  return (
    <div className="data-list">
      {players.map((player) => {
        const gift = player.giftId ? giftById.get(player.giftId) : undefined;
        const showAvailability = Boolean(gift && (round === "round2" || round === "round3"));
        const available = gift && giftIsAvailable(gift);
        const shielded = gift && /shield/i.test(gift.state);
        const locked = playerIsLocked(player);
        return (
          <article key={player.id || player.name} className={`player-row${player.id === ownPlayerId ? " is-you" : ""}${locked ? " is-locked" : ""}`}>
            <Person player={player} />
            <div className={player.giftPhotoUrl ? "player-row__holding player-row__holding--with-photo" : "player-row__holding"}>
              <PhotoImage className="gift-thumbnail gift-thumbnail--small" src={player.giftPhotoUrl} />
              {onGiftSelect && player.giftId
                ? <button className="row-link" type="button" onClick={() => onGiftSelect(player)}>{player.giftName ?? "No gift yet"}</button>
                : <strong>{player.giftName ?? "No gift yet"}</strong>}
              {showOpeningStatus && <span>{gift ? "Opened" : "Unopened"}</span>}
              {showAvailability && (
                <div className="player-row__gift-status">
                  <span className={`status-chip status-chip--${available ? "available" : "unavailable"}`}>{available ? "Available" : "Unavailable"}</span>
                  {shielded && <span className="gift-shield" role="img" aria-label="Shielded" title={shieldedGiftReason}>🛡️</span>}
                </div>
              )}
              {!showOpeningStatus && !showAvailability && (!locked || round !== "round3") && <span>{locked ? "Locked" : player.status}</span>}
            </div>
            {round === "round2" && <SwapTokens count={player.tokens ?? 0} />}
            {round === "round3" && <PlayerDrawOdds player={player} drawRoster={drawRoster} showWeight={showDrawWeight} />}
            {player.decidingNow && <span className="status-chip status-chip--active">Deciding now</span>}
            {player.scheduledNow && <span className="status-chip">Current turn</span>}
            {player.poolFavorite && (
              <span className="favorite-badge">{player.tiedPoolFavorite ? "Tied pool favorite" : "Zonk pool favorite"}</span>
            )}
          </article>
        );
      })}
      {!players.length && <p className="empty-copy">No players match these filters.</p>}
    </div>
  );
}

export function JoinQrImage({ url }: { url: string }) {
  const [image, setImage] = useState<{ url: string; source: string }>();
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { width: 560, margin: 2, color: { dark: "#0b1712ff", light: "#ffffffff" }, errorCorrectionLevel: "M" })
      .then((source) => { if (!cancelled) setImage({ url, source }); })
      .catch(() => { if (!cancelled) setImage(undefined); });
    return () => { cancelled = true; };
  }, [url]);
  return (
    <div className="qr-frame">
      {image?.url === url ? <img src={image.source} alt={`QR code for ${url}`} /> : <Busy label="Making QR code…" />}
    </div>
  );
}

export function QrJoin({ url, code, label = "Join the exchange" }: { url: string; code?: string; label?: string }) {
  return (
    <div className="qr-join">
      <JoinQrImage url={url} />
      <div className="qr-copy">
        <p className="eyebrow">{label}</p>
        {code && <strong className="join-code">{code}</strong>}
        <a href={url}>{url}</a>
      </div>
    </div>
  );
}

export function RefreshStatus({
  lastChecked,
  liveStatus,
  onRefresh,
  refreshing,
}: {
  lastChecked?: number;
  liveStatus?: "connecting" | "syncing" | "live" | "reconnecting";
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const connectionLabel = liveStatus && { live: "Live", connecting: "Connecting…", syncing: "Syncing…", reconnecting: "Reconnecting…" }[liveStatus];
  return (
    <div className="refresh-status">
      {connectionLabel && <span className={liveStatus === "live" ? "refresh-status__live" : undefined} role="status">{connectionLabel}</span>}
      <span>{lastChecked ? `Last checked ${formatAge(Date.now() - lastChecked)}` : "Not checked yet"}</span>
      <button className="refresh-button" type="button" onClick={onRefresh} disabled={refreshing}>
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
  allowAnimatedGif = false,
}: {
  endpoint: string;
  label: string;
  onSaved: () => void | Promise<void>;
  canRemove?: boolean;
  facing?: "user" | "environment";
  allowAnimatedGif?: boolean;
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

  async function savePhoto(image: Blob) {
    setBusy(true);
    try {
      await apiRequest(endpoint, { method: "PUT", body: image, role: "player", headers: { "Content-Type": image.type } });
      setPhoto(undefined);
      await onSaved();
    } finally {
      setBusy(false);
    }
  }

  async function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    closeCamera();
    setError("");
    if (!allowAnimatedGif) { setPhoto(file); return; }
    event.currentTarget.value = "";
    setBusy(true);
    try {
      const signature = new Uint8Array(await readImageBytes(file.slice(0, 6)));
      if (hasGifHeader(signature)) {
        const gif = file.slice(0, file.size, PROFILE_GIF_MIME);
        const { validateProfileGifSource } = await import("./animated-gif");
        await validateProfileGifSource(gif);
        setPhoto(gif);
      } else if (file.type === PROFILE_GIF_MIME) {
        throw new Error("This GIF could not be opened. Try another GIF.");
      } else setPhoto(file);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The selected photo could not be opened.");
    } finally {
      setBusy(false);
    }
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

  if (photo) return <PhotoCrop photo={photo} onSave={savePhoto} onCancel={() => setPhoto(undefined)} disabled={busy}
    animated={allowAnimatedGif && photo.type === PROFILE_GIF_MIME} />;

  return (
    <div className="photo-control">
      <label className="button button--quiet photo-picker">
        {busy ? "Preparing photo…" : label}
        <input type="file" accept={allowAnimatedGif ? "image/*,.gif" : "image/*"} onChange={choosePhoto} disabled={busy} />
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

export function SearchBox({ value, onChange, placeholder, clearLabel }: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  clearLabel?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <label className="search-box">
        <span className="sr-only">{placeholder}</span>
        <input ref={input} type={clearLabel ? "text" : "search"} role={clearLabel ? "searchbox" : undefined} inputMode="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
      </label>
      {clearLabel && value && (
        <button className="button button--quiet remove-filter" type="button" onClick={() => {
          onChange("");
          input.current?.focus();
        }}>{clearLabel}</button>
      )}
    </>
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
