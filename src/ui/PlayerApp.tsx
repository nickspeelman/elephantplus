import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, apiRequest, commandId } from "./api";
import {
  Busy,
  GiftPhotoButton,
  GiftRows,
  Notice,
  Panel,
  Person,
  PhotoControl,
  playerIsLocked,
  PlayerRows,
  PublicOrder,
  QrJoin,
  RefreshStatus,
  SearchBox,
  Shell,
  SwapTokens,
  currentDrawOddsPercent,
  playerIsEligibleForDraw,
  relativeTimestamp,
  useJoinUrl,
} from "./components";
import {
  filterGifts,
  filterPlayers,
  GiftStatusControl,
  PlayerStatusControl,
  type GiftStatusFilter,
  type PlayerStatusFilter,
} from "./DirectoryFilters";
import {
  asArray,
  asRecord,
  gameFromSearch,
  normalizeSnapshot,
  pick,
  settlementView,
  takeRecoveryInvite,
  text,
  type JsonRecord,
  type NormalizedSnapshot,
} from "./model";
import { InfoButton } from "./InfoButton";
import { boardRevision, mergePlayerBoard, newerPublicBoard, responseBoardRevision, useGameLive, useLiveDrawWeights } from "./liveGame";
import { ArchivedGame, RoundDivider } from "./RoundDivider";
import { usePhotoData, useSnapshotWithPhotos } from "./usePhotos";
import "./player-layout.css";

const capturedRecoveryInvite = typeof window === "undefined" ? undefined : takeRecoveryInvite();

export function playerFeedbackOpen(snapshot: NormalizedSnapshot): boolean {
  const privatePlayer = asRecord(pick(snapshot.raw, "player", "self", "private"));
  return pick(snapshot.raw, "feedbackOpen") === true || pick(privatePlayer, "feedbackOpen") === true || snapshot.revealed;
}

export function playerTurnSummary(snapshot: NormalizedSnapshot, playerId?: string): { headline: string; detail?: string } {
  const player = snapshot.players.find((candidate) => candidate.id === playerId);
  if (!player) return { headline: "Waiting for your seat" };
  const phase = snapshot.phase.toLowerCase();
  const opening = phase === "opening";
  if (opening || phase.includes("round2")) {
    const ownIndex = snapshot.order.indexOf(player.id);
    if (ownIndex < 0) return { headline: "Order not posted yet" };
    const currentIndex = Math.max(0, snapshot.orderIndex);
    if (snapshot.scheduledPlayerId === player.id || ownIndex === currentIndex) {
      if (opening) return { headline: snapshot.openingCalledPlayerId === player.id ? "It’s your turn to open" : "You’re up next" };
      return { headline: "Your turn is active", detail: "If a swap passes the decision to another player, your turn stays open until the chain ends." };
    }
    if (ownIndex < currentIndex) return opening ? { headline: "You’ve opened your gift" } : { headline: "Your turn is complete", detail: `You were slot ${ownIndex + 1}.` };
    const ahead = ownIndex - currentIndex;
    if (opening) return { headline: `${ahead} ${ahead === 1 ? "player" : "players"} before you` };
    return {
      headline: `${ahead} scheduled ${ahead === 1 ? "call" : "calls"} away`,
      detail: `You are slot ${ownIndex + 1}. Acting in someone else’s swap chain doesn’t use your turn.`,
    };
  }
  if (phase.includes("round3")) {
    const drawStatus = (player.drawStatus ?? player.passStatus ?? "").toLowerCase();
    if (player.scheduledNow || drawStatus === "current-scheduled-turn") {
      return { headline: "Your turn is active", detail: "Your name was drawn for this slot." };
    }
    if (player.status.toLowerCase() === "locked" || drawStatus === "locked" || drawStatus === "out-of-draw") {
      return { headline: "Out of the draw", detail: "Your gift is locked." };
    }
    if (drawStatus === "awaiting-draw" || drawStatus.includes("awaiting")) {
      const eligible = snapshot.players.filter(playerIsEligibleForDraw);
      const chance = currentDrawOddsPercent(player, snapshot.players);
      const facts = [
        typeof player.drawWeight === "number" ? `${player.drawWeight.toFixed(2)}× draw weight` : undefined,
        player.drawRank ? `#${player.drawRank} of ${eligible.length}` : undefined,
      ].filter(Boolean).join(" · ");
      return {
        headline: chance === undefined ? "Eligible for the next draw" : `${chance.toFixed(1)}% draw share`,
        detail: facts ? `At last check: ${facts}. Actual odds update until the chain ends; the draw is random.` : "Actual odds update until the chain ends; the draw is random.",
      };
    }
    if (drawStatus === "already-drawn-this-pass" || drawStatus.includes("next-pass")) {
      return { headline: "Done for this pass", detail: "Eligible again next pass if you are still trading." };
    }
    return { headline: "Waiting for draw status" };
  }
  return { headline: "No turn in progress" };
}

function setGameInAddress(code: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", "player");
  url.searchParams.set("game", code);
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

function JoinCard({
  initialCode,
  onJoined,
  recoveryToken,
  rejoinRequired,
}: {
  initialCode: string;
  onJoined: (response: unknown, code: string) => void;
  recoveryToken?: string;
  rejoinRequired: boolean;
}) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState("");
  const [pronouns, setPronouns] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"join" | "link" | "code">(recoveryToken ? "link" : rejoinRequired ? "code" : "join");
  const [recoveryCode, setRecoveryCode] = useState("");
  const currentMode = rejoinRequired && mode === "join" ? "code" : mode;
  const useLink = currentMode === "link";
  const token = useLink ? recoveryToken : recoveryCode.trim();
  const joinAttempt = useRef<{ input: string; commandId: string; nonce: string } | undefined>(undefined);

  function changeMode(nextMode: typeof mode) {
    setMode(nextMode);
    setError("");
  }

  async function recover(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || !token || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest("/api/player/recover", {
        method: "POST",
        role: "player",
        body: { gameCode: code.trim(), token },
      });
      onJoined(response, code.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not rejoin. Ask the host for a fresh code or link.");
    } finally {
      setBusy(false);
    }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || !name.trim() || !pronouns.trim()) return;
    setBusy(true);
    setError("");
    try {
      const input = JSON.stringify([code.trim(), name.trim(), pronouns.trim()]);
      if (joinAttempt.current?.input !== input) {
        joinAttempt.current = { input, commandId: commandId(), nonce: commandId() };
      }
      const response = await apiRequest(`/api/player/games/${encodeURIComponent(code.trim())}/join`, {
        method: "POST",
        role: "player",
        body: { commandId: joinAttempt.current.commandId, joinNonce: joinAttempt.current.nonce, name: name.trim(), pronouns: pronouns.trim() },
      });
      onJoined(response, code.trim());
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === "roster_frozen") setMode("code");
      setError(reason instanceof Error ? reason.message : "Could not join this game.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-card">
      <Panel
        title={currentMode === "join" ? "Join the exchange" : "Rejoin the exchange"}
        subtitle={currentMode === "join" ? "Your name and pronouns help the host call on the right person."
          : useLink ? "This single-use link restores your existing seat on this device."
            : rejoinRequired ? "The game has started. Ask the host for a rejoin link or enter the three words they give you."
              : "Enter the three words from the host to get back to your original seat."}
      >
        {currentMode !== "join" ? (
          <form className="stack-form" onSubmit={recover}>
            <label><span>Game code</span><input required autoCapitalize="characters" value={code} onChange={(event) => setCode(event.target.value)} /></label>
            {!useLink && (
              <label>
                <span>Rejoin code</span>
                <input required placeholder="e.g. desk goat kiwi" autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} />
              </label>
            )}
            {error && <Notice tone="error">{error}</Notice>}
            <button className="button button--primary button--large" type="submit" disabled={busy || !code.trim() || !token}>{busy ? "Rejoining…" : "Rejoin my seat"}</button>
            {useLink && <button className="text-button" type="button" onClick={() => changeMode("code")} disabled={busy}>Enter a rejoin code instead</button>}
            {!rejoinRequired && <button className="text-button" type="button" onClick={() => changeMode("join")} disabled={busy}>Join as a new player instead</button>}
          </form>
        ) : (
          <form className="stack-form" onSubmit={join}>
            <label><span>Game code</span><input required autoCapitalize="characters" value={code} onChange={(event) => setCode(event.target.value)} /></label>
            <label><span>Your display name</span><input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label><span>Your pronouns</span><input required placeholder="e.g. they/them" value={pronouns} onChange={(event) => setPronouns(event.target.value)} /></label>
            {error && <Notice tone="error">{error}</Notice>}
            <button className="button button--primary button--large" type="submit" disabled={busy || !code.trim() || !name.trim() || !pronouns.trim()}>{busy ? "Joining…" : "Join game"}</button>
            <button className="text-button" type="button" onClick={() => changeMode("code")} disabled={busy}>I have a rejoin code</button>
          </form>
        )}
      </Panel>
    </div>
  );
}

function PlayerLobby({ snapshot, onRefresh }: { snapshot: NormalizedSnapshot; onRefresh: () => Promise<void> }) {
  const joinUrl = useJoinUrl(snapshot);
  return (
    <div className="player-lobby">
      <Panel title="You’re in" subtitle="Your seat is saved. Wait for the host to start Round 1.">
        <div className="lobby-you">
          <Person player={snapshot.players.find((p) => p.id === snapshot.ownPlayerId)} prominent />
          <details className="player-profile-disclosure">
            <summary>Add your optional photo</summary>
            <div className="player-profile-disclosure__body">
              <p>Use a photo or an animated GIF. It appears beside your name and on the shared screen.</p>
              <PhotoControl endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/photo`} label="Add your photo" onSaved={onRefresh} allowAnimatedGif />
            </div>
          </details>
          <details className="player-invite">
            <summary className="button button--large">Invite another player</summary>
            <QrJoin url={joinUrl} code={snapshot.code} label="Scan to join on another phone" />
          </details>
        </div>
      </Panel>
      <Panel title="Who’s here" subtitle={`${snapshot.players.length} joined`}>
        <PlayerRows players={snapshot.players} ownPlayerId={snapshot.ownPlayerId} phase={snapshot.phase} />
      </Panel>
    </div>
  );
}

function OwnStatus({ snapshot, giftPhotoId, onGiftPhoto }: {
  snapshot: NormalizedSnapshot;
  giftPhotoId: string;
  onGiftPhoto: () => void;
}) {
  const phase = snapshot.phase.toLowerCase();
  const opening = phase === "opening";
  const me = snapshot.players.find((player) => player.id === snapshot.ownPlayerId);
  const ownGift = snapshot.gifts.find((gift) => gift.id === (snapshot.ownGiftId ?? me?.giftId));
  const activeId = opening ? snapshot.openingCalledPlayerId : snapshot.decisionPlayerId;
  const decider = snapshot.players.find((player) => player.id === activeId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const nextOpener = opening && !decider ? scheduled : undefined;
  const isMyDecision = Boolean(me && decider?.id === me.id);
  const turn = playerTurnSummary(snapshot, me?.id);
  const round2 = phase === "round2";
  const locked = playerIsLocked(me);
  return (
    <section className={`own-status${isMyDecision ? " own-status--action" : ""}${locked ? " own-status--locked" : ""}`} aria-label="Current game status">
      <div className="own-status__now">
        <p className="eyebrow">{nextOpener ? "Up next" : "Acting now"}</p>
        <Person player={decider ?? nextOpener} prominent={isMyDecision} />
        {isMyDecision && <span className="own-status__instruction">{opening ? "Tell the host which wrapped gift you want to open." : "Tell the host your choice."}</span>}
        {scheduled && <span className="own-status__scheduled-line">Current turn <b>{scheduled.name}</b></span>}
      </div>
      <div className="own-status__turn">
        <div className="own-status__label">
          <p className="eyebrow">Your turn</p>
          {turn.detail && (
            <InfoButton
              label="Explain your turn timing"
              title={snapshot.phase.toLowerCase().includes("round3") ? "How the Round 3 draw works" : "How turns work"}
            >
              <p>{turn.detail}</p>
            </InfoButton>
          )}
        </div>
        <strong>{turn.headline}</strong>
      </div>
      <div className="own-status__gift">
        <p className="eyebrow">Your gift</p>
        {ownGift && ownGift.id === giftPhotoId
          ? <GiftPhotoButton name={ownGift.name} onClick={onGiftPhoto} />
          : <strong>{ownGift?.name ?? me?.giftName ?? "Waiting for your opening"}</strong>}
        {!opening && <span>{ownGift?.state ?? me?.status}</span>}
      </div>
      {round2 && <div className="own-status__tokens"><SwapTokens count={me?.tokens ?? 0} /></div>}
    </section>
  );
}

type DirectoryMode = "gifts" | "players";

function DirectoryView({
  snapshot,
  mode,
  search,
  onSearch,
  onNavigate,
  giftStatus,
  playerStatus,
  onGiftStatus,
  onPlayerStatus,
  giftPhotoId,
  onGiftPhoto,
}: {
  snapshot: NormalizedSnapshot;
  mode: DirectoryMode;
  search: string;
  onSearch: (value: string) => void;
  onNavigate: (mode: DirectoryMode, search: string) => void;
  giftStatus: GiftStatusFilter;
  playerStatus: PlayerStatusFilter;
  onGiftStatus: (value: GiftStatusFilter) => void;
  onPlayerStatus: (value: PlayerStatusFilter) => void;
  giftPhotoId: string;
  onGiftPhoto: () => void;
}) {
  const preferenceKey = `elephant-directory-${snapshot.id}`;
  const scrollRef = useRef<HTMLDivElement>(null);
  function followHolder(gift: (typeof snapshot.gifts)[number]) {
    onNavigate("players", gift.holderName);
  }
  function followGift(player: (typeof snapshot.players)[number]) {
    onNavigate("gifts", player.giftName ?? "");
  }
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = Number(sessionStorage.getItem(`${preferenceKey}-${mode}-scroll`) ?? 0);
  }, [preferenceKey, mode]);
  const query = search.trim().toLocaleLowerCase();
  const gifts = filterGifts(snapshot.gifts, snapshot.phase, giftStatus)
    .filter((gift) => `${gift.name} ${gift.holderName}`.toLocaleLowerCase().includes(query));
  const players = filterPlayers(snapshot.players, snapshot.phase, playerStatus)
    .filter((player) => `${player.name} ${player.giftName ?? ""}`.toLocaleLowerCase().includes(query));
  return (
    <Panel className="player-directory" title={mode === "gifts" ? "Gifts" : "Players"} subtitle={mode === "gifts" ? `${gifts.length} shown` : `${players.length} shown`}>
      <div className="player-directory__tools">
        <SearchBox value={search} onChange={onSearch} clearLabel="Remove filter" placeholder={mode === "gifts" ? "Search gifts or holders" : "Search players or gifts"} />
        {mode === "gifts"
          ? <GiftStatusControl value={giftStatus} onChange={onGiftStatus} />
          : <PlayerStatusControl phase={snapshot.phase} value={playerStatus} onChange={onPlayerStatus} />}
      </div>
      <div ref={scrollRef} className="player-directory__scroll" onScroll={(event) => sessionStorage.setItem(`${preferenceKey}-${mode}-scroll`, String(event.currentTarget.scrollTop))}>
        {mode === "gifts" && snapshot.phase === "opening" && (
          <p className="player-directory__quiet-status">When the host calls you, tell them which wrapped gift you want to open.</p>
        )}
        {mode === "gifts" && snapshot.phase.toLowerCase().includes("round2") && !snapshot.gifts.some((gift) => /shielded/i.test(gift.state)) && (
          <p className="player-directory__quiet-status" role="status">No gift is shielded.</p>
        )}
        {mode === "gifts"
          ? <GiftRows gifts={gifts} phase={snapshot.phase} onHolderSelect={followHolder} giftPhotoId={giftPhotoId} onGiftPhoto={onGiftPhoto} />
          : <PlayerRows players={players} heldGifts={snapshot.gifts} drawRoster={snapshot.players} ownPlayerId={snapshot.ownPlayerId} phase={snapshot.phase} onGiftSelect={followGift} />}
      </div>
    </Panel>
  );
}

function Pool({ snapshot, onSaved }: { snapshot: NormalizedSnapshot; onSaved: (value: unknown) => void }) {
  const slots = snapshot.poolSlots.length ? snapshot.poolSlots : [{ index: 0 }];
  const [status, setStatus] = useState<Record<number, string>>({});
  const priorTargets = useRef(new Map<number, string>());
  const [clearedByLock, setClearedByLock] = useState<Record<number, string>>({});
  const eligible = snapshot.players.filter((player) => player.id !== snapshot.ownPlayerId && !/locked|out of/i.test(player.status));

  useEffect(() => {
    const cleared = Object.fromEntries(snapshot.poolSlots.flatMap((slot) => {
      const previousId = priorTargets.current.get(slot.index);
      const previousTarget = snapshot.players.find((player) => player.id === previousId);
      return !slot.targetPlayerId && previousTarget?.status.toLowerCase() === "locked"
        ? [[slot.index, `${previousTarget.name} locked. This slot is free.`]]
        : [];
    }));
    priorTargets.current = new Map(snapshot.poolSlots.flatMap((slot) => slot.targetPlayerId ? [[slot.index, slot.targetPlayerId]] : []));
    if (Object.keys(cleared).length) setClearedByLock((current) => ({ ...current, ...cleared }));
  }, [snapshot.poolSlots, snapshot.players]);

  async function save(index: number, targetPlayerId: string) {
    setClearedByLock((current) => ({ ...current, [index]: "" }));
    setStatus((current) => ({ ...current, [index]: "Saving…" }));
    try {
      const response = await apiRequest(`/api/player/games/${encodeURIComponent(snapshot.code)}/pool/${index}`, {
        method: "PUT",
        role: "player",
        body: { commandId: commandId(), targetPlayerId: targetPlayerId || null },
      });
      setStatus((current) => ({ ...current, [index]: "Saved" }));
      onSaved(response);
    } catch (reason) {
      setStatus((current) => ({ ...current, [index]: reason instanceof Error ? reason.message : "Save failed" }));
    }
  }
  return (
    <Panel title="Zonk pool" subtitle={snapshot.poolOpen ? "Pick who will finish holding the zonk. Changing one slot resets only that slot’s priority." : "Betting is closed."}>
      <div className="pool-slots">
        {slots.map((slot) => (
          <div className="pool-slot" key={slot.index}>
            <label>
              <span>Pick {slot.index + 1}</span>
              <select aria-label={`Pick ${slot.index + 1}`} disabled={!snapshot.poolOpen || status[slot.index] === "Saving…"} value={slot.targetPlayerId ?? ""} onChange={(event) => save(slot.index, event.target.value)}>
                <option value="">Leave empty</option>
                {eligible
                  .filter((player) => player.id === slot.targetPlayerId || !slots.some((other) => other.index !== slot.index && other.targetPlayerId === player.id))
                  .map((player) => <option key={player.id} value={player.id}>{player.name} · {player.giftName ?? player.status}</option>)}
              </select>
            </label>
            <span className={status[slot.index]?.includes("failed") ? "save-status save-status--error" : "save-status"}>
              {status[slot.index] && status[slot.index] !== "Saved" ? status[slot.index]
                : slot.targetPlayerId ? `${status[slot.index] === "Saved" ? "Saved · " : ""}Placed ${relativeTimestamp(slot.placedAt)}`
                  : clearedByLock[slot.index] || "Empty"}
            </span>
          </div>
        ))}
      </div>
      {snapshot.poolOpen && !eligible.length && <Notice tone="info">No eligible targets right now. Locked players remain able to edit their own picks, but cannot be picked.</Notice>}
    </Panel>
  );
}

const answerOptions = {
  satisfaction: [
    ["very_happy", "Very happy"], ["somewhat_happy", "Somewhat happy"], ["neutral", "Neither happy nor unhappy"],
    ["somewhat_unhappy", "Somewhat unhappy"], ["very_unhappy", "Very unhappy"],
  ],
  engagement: [
    ["very_engaged", "Very engaged"], ["somewhat_engaged", "Somewhat engaged"], ["neutral", "Neither engaged nor disengaged"],
    ["somewhat_disengaged", "Somewhat disengaged"], ["very_disengaged", "Very disengaged"], ["dont_remember", "I don’t remember"],
  ],
  poolInterest: [
    ["much_more", "Much more interested"], ["little_more", "A little more interested"], ["no_difference", "No difference"],
    ["little_less", "A little less interested"], ["much_less", "Much less interested"], ["didnt_play", "I didn’t play the pool"],
  ],
} as const;

function Feedback({ snapshot, onSaved }: { snapshot: NormalizedSnapshot; onSaved: (value: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const submission = useRef<{ answers: string; id: string } | undefined>(undefined);
  const me = snapshot.players.find((player) => player.id === snapshot.ownPlayerId);
  const finalGift = snapshot.gifts.find((gift) => gift.id === (snapshot.ownGiftId ?? me?.giftId))?.name ?? me?.giftName;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    const answers = JSON.stringify(values);
    if (submission.current?.answers !== answers) submission.current = { answers, id: commandId() };
    try {
      const response = await apiRequest(`/api/player/games/${encodeURIComponent(snapshot.code)}/feedback`, {
        method: "POST",
        role: "player",
        body: { commandId: submission.current.id, surveyVersion: "1", answers: values },
      });
      setMessage("Thanks — your feedback was saved privately.");
      setOpen(false);
      onSaved(response);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Feedback could not be saved.");
    } finally { setBusy(false); }
  }
  if (snapshot.feedbackSubmitted) return <Notice tone="success">Your feedback was saved privately.</Notice>;
  if (!open) return (
    <Panel title="How was the exchange?" subtitle="A short optional survey helps improve next year’s game.">
      <div className="decision-buttons">
        <button className="button button--primary" type="button" onClick={() => setOpen(true)}>Give feedback</button>
        <button className="button button--quiet" type="button" onClick={() => setMessage("Skipped for now. You can come back to the survey.")}>Skip</button>
      </div>
      {message && <p className="muted">{message}</p>}
    </Panel>
  );
  const questions = [
    ["satisfaction", `How happy are you with the gift you ended the exchange holding? (${finalGift ?? "your final gift"})`],
    ["engagement", "During your longest wait for a gift decision in Round 3, how engaged did you feel?"],
    ["poolInterest", "How did the zonk pool affect your interest in following the game?"],
  ] as const;
  const applicableQuestions = snapshot.archived && !snapshot.revealed
    ? questions.filter(([key]) => key === "satisfaction" ? Boolean(finalGift) : snapshot.round3Cycle !== undefined)
    : questions;
  return (
    <Panel title="How was the exchange?">
      <form className="survey" onSubmit={submit}>
        {applicableQuestions.map(([key, question]) => (
          <fieldset key={key}>
            <legend>{question}</legend>
            {answerOptions[key].map(([code, label]) => (
              <label key={code}><input type="radio" name={key} value={code} checked={values[key] === code} onChange={() => setValues((current) => ({ ...current, [key]: code }))} /> {label}</label>
            ))}
          </fieldset>
        ))}
        <label><span>What’s one moment you’d want me to repeat or change next year, and why?</span><textarea maxLength={1_000} value={values.comment ?? ""} onChange={(event) => setValues((current) => ({ ...current, comment: event.target.value }))} /></label>
        <Notice tone="warning">The host can connect your feedback to your game decisions.</Notice>
        {message && <Notice tone="error">{message}</Notice>}
        <div className="decision-buttons">
          <button className="button button--primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Submit feedback"}</button>
          <button className="button button--quiet" type="button" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </form>
    </Panel>
  );
}

type PlayerSection = DirectoryMode | "live" | "pool" | "results" | "more";

function isPlayerSection(value: string | null): value is PlayerSection {
  return value === "gifts" || value === "players" || value === "live" || value === "pool" || value === "results" || value === "more";
}

function PlayerGame({ snapshot, onRefresh, onSaved }: { snapshot: NormalizedSnapshot; onRefresh: () => Promise<void>; onSaved: (value: unknown) => void }) {
  const rawPlayer = asRecord(pick(snapshot.raw, "player", "self", "private"));
  const giftUpload = asRecord(pick(rawPlayer, "giftPhotoUpload", "pendingGiftPhoto"));
  const giftUploadId = snapshot.archived ? "" : text(pick(giftUpload, "giftId"));
  const giftUploadName = text(pick(giftUpload, "giftName", "name"));
  const phase = snapshot.phase.toLowerCase();
  const results = phase.includes("reveal") || phase.includes("settlement") || phase.includes("finished");
  const gameOver = playerFeedbackOpen(snapshot);
  const finished = phase.includes("finished");
  const poolAvailable = phase.includes("round3") || results;
  const inspectedBoxColors = asArray(pick(rawPlayer, "inspectedBoxColors")).filter((value): value is string => typeof value === "string");
  const currentBoxContents = asRecord(pick(rawPlayer, "currentMysteryBox")).contents;
  const privateBoxResult = currentBoxContents === "zonk" ? "the zonk" : currentBoxContents === "good" ? "the good prize" : undefined;
  const revealedBoxContents = asRecord(pick(rawPlayer, "revealedBoxContents"));
  const [skippedGiftPhotoId, setSkippedGiftPhotoId] = useState<string>();
  const [requestedGiftPhotoId, setRequestedGiftPhotoId] = useState<string>();
  const giftPhotoPanel = useRef<HTMLDivElement>(null);
  const showGiftUpload = Boolean(giftUploadId) && (giftUploadId === requestedGiftPhotoId
    || (phase === "opening" && giftUploadId !== skippedGiftPhotoId));
  const tradingCount = snapshot.players.filter((player) => !/locked|out of/i.test(player.status)).length;
  const pendingCount = snapshot.players.filter((player) => /awaiting|pending/i.test(player.passStatus ?? "")).length;
  const result = settlementView(snapshot);
  const winnerId = text(pick(snapshot.settlement ?? {}, "poolWinnerId"));
  const zonkHolder = asRecord(pick(snapshot.settlement ?? {}, "zonkHolder"));
  const viewerHasZonk = text(pick(zonkHolder, "kind")) === "player" && text(pick(zonkHolder, "playerId")) === snapshot.ownPlayerId;
  const ownPlayer = snapshot.players.find((player) => player.id === snapshot.ownPlayerId);
  const ownFinalGift = snapshot.gifts.find((gift) => gift.id === snapshot.ownGiftId)?.name ?? ownPlayer?.giftName ?? "Your final gift";
  const viewStorageKey = `elephant-player-view-${snapshot.id}`;
  const searchStorageKey = `elephant-player-search-${snapshot.id}`;
  const [activeSection, setActiveSection] = useState<PlayerSection>(() => {
    const saved = sessionStorage.getItem(viewStorageKey);
    if (gameOver) return "results";
    if (isPlayerSection(saved) && saved !== "results" && (saved !== "pool" || poolAvailable)) return saved;
    return "gifts";
  });
  const [directorySearches, setDirectorySearches] = useState<Record<DirectoryMode, string>>(() => ({
    gifts: sessionStorage.getItem(`${searchStorageKey}-gifts`) ?? "",
    players: sessionStorage.getItem(`${searchStorageKey}-players`) ?? "",
  }));
  const [giftStatus, setGiftStatus] = useState<GiftStatusFilter>("both");
  const [playerStatus, setPlayerStatus] = useState<PlayerStatusFilter>("both");
  const previousGameOver = useRef(gameOver);
  const previousFinished = useRef(finished);

  function chooseSection(section: PlayerSection) {
    setActiveSection(section);
    sessionStorage.setItem(viewStorageKey, section);
  }

  function setDirectorySearch(mode: DirectoryMode, value: string) {
    setDirectorySearches((current) => ({ ...current, [mode]: value }));
    sessionStorage.setItem(`${searchStorageKey}-${mode}`, value);
  }

  function navigateDirectory(mode: DirectoryMode, value: string) {
    if (mode === "gifts") setGiftStatus("both");
    else setPlayerStatus("both");
    setDirectorySearch(mode, value);
    chooseSection(mode);
  }

  function requestGiftPhoto() {
    setRequestedGiftPhotoId(giftUploadId);
    window.requestAnimationFrame(() => {
      giftPhotoPanel.current?.focus({ preventScroll: true });
      giftPhotoPanel.current?.scrollIntoView({ block: "nearest" });
    });
  }

  useEffect(() => {
    const gameOverJustOpened = gameOver && !previousGameOver.current;
    const gameJustFinished = finished && !previousFinished.current;
    if (gameOverJustOpened || gameJustFinished) {
      chooseSection("results");
      window.requestAnimationFrame(() => document.getElementById("game-over-heading")?.scrollIntoView({ block: "start" }));
    }
    if (!poolAvailable && activeSection === "pool") chooseSection("gifts");
    if (!results && activeSection === "results") chooseSection("gifts");
    previousGameOver.current = gameOver;
    previousFinished.current = finished;
  }, [gameOver, finished, results, poolAvailable, activeSection]);

  const sections: { id: PlayerSection; label: string; attention?: boolean }[] = [
    { id: "gifts", label: "Gifts" },
    { id: "players", label: "Players" },
    ...(!gameOver ? [{ id: "live" as const, label: "Game" }] : []),
    ...(poolAvailable ? [{ id: "pool" as const, label: "Pool", attention: snapshot.poolOpen }] : []),
    ...(results ? [{ id: "results" as const, label: "Results", attention: gameOver && !snapshot.feedbackSubmitted }] : []),
    { id: "more", label: "More" },
  ];

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % sections.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + sections.length) % sections.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = sections.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const next = sections[nextIndex].id;
    chooseSection(next);
    window.requestAnimationFrame(() => document.getElementById(`player-tab-${next}`)?.focus());
  }

  if (snapshot.roundDivider && !snapshot.archived && !gameOver) {
    return <RoundDivider round={snapshot.roundDivider.nextRound} message={snapshot.roundDivider.message} />;
  }
  if (snapshot.archived && !snapshot.revealed) {
    return (
      <div className="player-game">
        <header className="game-over-hero" aria-live="polite">
          <h2 id="game-over-heading">Game over</h2>
          <p>This game has been closed by the host.</p>
          <p>You can still leave optional feedback about the exchange.</p>
        </header>
        <Feedback snapshot={snapshot} onSaved={onSaved} />
      </div>
    );
  }

  return (
    <div className="player-game">
      {!gameOver && <OwnStatus snapshot={snapshot} giftPhotoId={giftUploadId} onGiftPhoto={requestGiftPhoto} />}
      {privateBoxResult && !snapshot.revealed ? (
        <Notice tone="warning">
          <h2 className="player-box-result-title">Your Mystery Box contains {privateBoxResult}</h2>
          <span>If another player takes this box, they’ll see what’s inside. The room sees it at the reveal.</span>
          <span>You may tell the truth, bluff, or keep it to yourself.</span>
        </Notice>
      ) : inspectedBoxColors.length > 0 && !results && (
        <Notice tone="warning">
          <strong>You inspected {inspectedBoxColors.map((color) => `${color[0]?.toUpperCase()}${color.slice(1)}`).join(" and ")} privately</strong>
          <span>You may tell the truth, bluff, or keep what you know to yourself.</span>
        </Notice>
      )}
      {showGiftUpload && (
        <div className="player-gift-photo-panel" key={giftUploadId} ref={giftPhotoPanel} tabIndex={-1}>
          <Panel title={`Add a photo of ${giftUploadName || "your opened gift"}`} subtitle="Take a photo or choose one from your library.">
            <PhotoControl endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/gifts/${encodeURIComponent(giftUploadId)}/photo`} label="Add gift photo" onSaved={onRefresh} canRemove={false} facing="environment" />
            <button className="text-button" type="button" onClick={() => {
              setSkippedGiftPhotoId(giftUploadId);
              setRequestedGiftPhotoId(undefined);
            }}>Skip for now</button>
          </Panel>
        </div>
      )}
      <nav className="player-tabs" aria-label="Player views" role="tablist">
        {sections.map((section, index) => (
          <button
            className={activeSection === section.id ? "is-active" : ""}
            id={`player-tab-${section.id}`}
            key={section.id}
            type="button"
            role="tab"
            aria-selected={activeSection === section.id}
            aria-controls="player-view-panel"
            tabIndex={activeSection === section.id ? 0 : -1}
            onClick={() => chooseSection(section.id)}
            onKeyDown={(event) => moveTab(event, index)}
          >
            {section.label}
            {section.attention && <span className="player-tabs__attention" aria-label="open"> •</span>}
          </button>
        ))}
      </nav>
      <section
        className={`player-tab-panel player-tab-panel--${activeSection}`}
        id="player-view-panel"
        role="tabpanel"
        aria-labelledby={`player-tab-${activeSection}`}
        tabIndex={0}
      >
        {(activeSection === "gifts" || activeSection === "players") && (
          <DirectoryView
            snapshot={snapshot}
            mode={activeSection}
            search={directorySearches[activeSection]}
            onSearch={(value) => setDirectorySearch(activeSection, value)}
            onNavigate={navigateDirectory}
            giftStatus={giftStatus}
            playerStatus={playerStatus}
            onGiftStatus={setGiftStatus}
            onPlayerStatus={setPlayerStatus}
            giftPhotoId={giftUploadId}
            onGiftPhoto={requestGiftPhoto}
          />
        )}
        {activeSection === "live" && (
          <>
            {(phase.includes("opening") || phase.includes("round2")) && (
              <Panel title="Turn order"><PublicOrder snapshot={snapshot} /></Panel>
            )}
            {phase.includes("round3") && (
              <Panel title="Initiative" subtitle={`${tradingCount} players still trading · ${pendingCount} waiting to be drawn this pass`}>
                <div className="player-live-summary">
                  <button className="button button--quiet" type="button" onClick={() => chooseSection("players")}>View draw odds</button>
                </div>
              </Panel>
            )}
            {!phase.includes("opening") && !phase.includes("round2") && !phase.includes("round3") && (
              <Panel title="Game status">
                <p className="empty-copy">{results ? "Trading is finished. Open Results for the reveal and pool outcome." : "The host is preparing the next round."}</p>
              </Panel>
            )}
          </>
        )}
        {activeSection === "pool" && poolAvailable && <Pool snapshot={snapshot} onSaved={onSaved} />}
        {activeSection === "results" && results && (
          <>
            {!gameOver && <Notice tone="info">The exchange and zonk pool are closed. The host will reveal the Mystery Boxes.</Notice>}
            {gameOver && (
              <>
                <header className="game-over-hero" aria-live="polite">
                  <p className="eyebrow">Final gifts are in</p>
                  <h2 id="game-over-heading">Game over</h2>
                  {snapshot.archived ? (
                    <>
                      <p>This game has been closed by the host.</p>
                      <p>Final results and the optional survey remain available here.</p>
                    </>
                  ) : <p>See your result, then tell the host how the exchange went. Feedback is optional and private from other players.</p>}
                  <div className="game-over-hero__summary">
                    <span>Your final gift</span>
                    {giftUploadId
                      ? <GiftPhotoButton name={ownFinalGift} onClick={requestGiftPhoto} />
                      : <strong>{ownFinalGift}</strong>}
                    <small>{viewerHasZonk ? "You finished holding the zonk." : winnerId === snapshot.ownPlayerId ? "You won the zonk pool." : result.poolMessage}</small>
                  </div>
                  <div className="game-over-hero__links" aria-label="Browse final game details">
                    <button className="text-button" type="button" onClick={() => chooseSection("gifts")}>View gifts</button>
                    <button className="text-button" type="button" onClick={() => chooseSection("players")}>View players</button>
                  </div>
                </header>
                <Feedback snapshot={snapshot} onSaved={onSaved} />
                <Panel title="Final result">
                  <div className="result-card">
                    <strong>{ownFinalGift}</strong>
                    <p>Red Mystery Box · {result.redResult} · {result.redHolderName}</p>
                    <p>Blue Mystery Box · {result.blueResult} · {result.blueHolderName}</p>
                    {viewerHasZonk && <p>You finished holding the zonk.</p>}
                    {winnerId === snapshot.ownPlayerId ? <p>You won the zonk pool with the earliest uninterrupted correct pick.</p> : <p>{result.poolMessage}</p>}
                    {result.prizeMessage && <p>{result.prizeMessage}</p>}
                    {Object.keys(revealedBoxContents).length > 0 && (
                      <p className="muted">The public reveal confirmed {Object.entries(revealedBoxContents).map(([color, contents]) => `${color}: ${String(contents)}`).join(" · ")}.</p>
                    )}
                  </div>
                </Panel>
              </>
            )}
          </>
        )}
        {activeSection === "more" && (
          <Panel title="Profile" subtitle="Use an optional photo or animated GIF beside your name.">
            <PhotoControl
              endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/photo`}
              label="Change your photo"
              onSaved={onRefresh}
              allowAnimatedGif
              canRemove={Boolean(ownPlayer?.photoUrl || ownPlayer?.photoRevision)}
            />
          </Panel>
        )}
      </section>
    </div>
  );
}

export default function PlayerApp() {
  const initialCode = (capturedRecoveryInvite?.gameCode || gameFromSearch()).toUpperCase();
  const [gameCode, setGameCode] = useState(initialCode);
  const [recoveryToken, setRecoveryToken] = useState(capturedRecoveryInvite?.token);
  const [rejoinRequired, setRejoinRequired] = useState(false);
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [source, setSource] = useState<unknown>();
  const [canSubscribe, setCanSubscribe] = useState(true);
  const [loading, setLoading] = useState(Boolean(initialCode) && !capturedRecoveryInvite);
  const [refreshing, setRefreshing] = useState(false);
  const [lastChecked, setLastChecked] = useState<number>();
  const [error, setError] = useState("");
  const [seatRemoved, setSeatRemoved] = useState(false);
  const requestRef = useRef<Promise<void> | undefined>(undefined);
  const sourceRef = useRef<unknown>(undefined);
  const snapshotRef = useRef<NormalizedSnapshot | undefined>(undefined);
  const displayedRef = useRef<NormalizedSnapshot | undefined>(undefined);
  const invalidatedPicks = useRef(new Map<number, string>());
  const privateSyncRequested = useRef<JsonRecord | undefined>(undefined);
  const blockingViewRef = useRef(false);

  const accept = useCallback((response: unknown, fallbackCode?: string) => {
    const next = normalizeSnapshot(response);
    if (!next.code && fallbackCode) next.code = fallbackCode;
    const previous = snapshotRef.current;
    const revision = responseBoardRevision(response);
    const previousRevision = responseBoardRevision(sourceRef.current);
    if (previous?.id === next.id && (
      (previous.archived && !next.archived) || next.version < previous.version || next.poolRevision < previous.poolRevision
      || (revision !== undefined && previousRevision !== undefined && revision < previousRevision)
    )) return;
    snapshotRef.current = next;
    sourceRef.current = response;
    setSnapshot(next);
    setSource(response);
    setGameCode(next.code || fallbackCode || "");
    setLastChecked(Date.now());
  }, []);

  const refresh = useCallback(async () => {
    if (!gameCode || requestRef.current) return requestRef.current ?? Promise.resolve();
    setRefreshing(true);
    const request = apiRequest(`/api/player/games/${encodeURIComponent(gameCode)}/snapshot`, { role: "player" })
      .then((response) => { accept(response, gameCode); setError(""); })
      .catch((reason) => {
        if (reason instanceof ApiError && reason.code === "player_removed") {
          setSeatRemoved(true);
          setCanSubscribe(false);
          setSnapshot(undefined);
        } else if (reason instanceof ApiError && reason.code === "rejoin_required") {
          setRejoinRequired(true);
          setCanSubscribe(false);
          setSnapshot(undefined);
          setError("");
        } else if (reason instanceof ApiError && (reason.status === 401 || reason.status === 404)) {
          setCanSubscribe(false);
          setSnapshot(undefined);
        }
        else setError(reason instanceof Error ? reason.message : "Refresh failed. Your last view is still shown.");
      })
      .finally(() => { requestRef.current = undefined; setRefreshing(false); setLoading(false); });
    requestRef.current = request;
    return request;
  }, [accept, gameCode]);

  const refreshPublic = useCallback(async () => {
    await refresh();
    return sourceRef.current;
  }, [refresh]);
  const path = gameCode && !recoveryToken && canSubscribe && !snapshot?.archived
    ? `/api/player/games/${encodeURIComponent(gameCode)}/live` : undefined;
  const live = useGameLive({ path, source, refresh: refreshPublic });
  const board = newerPublicBoard(source, live.frame);
  const currentSnapshot = useMemo(() => snapshot && board
    ? normalizeSnapshot(mergePlayerBoard(source, snapshot, board)) : snapshot, [source, snapshot, board]);
  const photoData = usePhotoData(currentSnapshot, "player");
  const withPhotos = useSnapshotWithPhotos(currentSnapshot, photoData);
  const displaySnapshot = useLiveDrawWeights(withPhotos, live.frame);
  const blockingView = Boolean(displaySnapshot?.roundDivider || displaySnapshot?.archived);

  useEffect(() => {
    const previous = displayedRef.current;
    displayedRef.current = currentSnapshot;
    if (previous?.id !== currentSnapshot?.id) invalidatedPicks.current.clear();
    if (!snapshot || !currentSnapshot) return;
    const trading = new Set(currentSnapshot.players.filter((player) => player.status === "trading").map((player) => player.id));
    if (previous?.id === currentSnapshot.id && previous.poolOpen) {
      for (const slot of previous.poolSlots) {
        if (slot.targetPlayerId && !trading.has(slot.targetPlayerId)) invalidatedPicks.current.set(slot.index, slot.targetPlayerId);
      }
    }
    for (const slot of snapshot.poolSlots) {
      if (slot.targetPlayerId && invalidatedPicks.current.get(slot.index) !== slot.targetPlayerId) invalidatedPicks.current.delete(slot.index);
    }
    if (!board || privateSyncRequested.current === board) return;
    const seatPresent = currentSnapshot.players.some((player) => player.id === snapshot.ownPlayerId);
    const acquiredBox = currentSnapshot.ownGiftId !== snapshot.ownGiftId
      && currentSnapshot.gifts.some((gift) => gift.id === currentSnapshot.ownGiftId && gift.isBox);
    const newPool = currentSnapshot.poolOpen && !snapshot.poolSlots.length;
    const reopenedPool = currentSnapshot.poolOpen && !snapshot.poolOpen && snapshot.phase === "reveal";
    const restoredPicks = [...invalidatedPicks.current].filter(([, target]) => currentSnapshot.poolOpen && trading.has(target));
    if (!seatPresent || acquiredBox || newPool || reopenedPool || restoredPicks.length || (currentSnapshot.archived && !snapshot.archived)) {
      for (const [slotIndex] of restoredPicks) invalidatedPicks.current.delete(slotIndex);
      privateSyncRequested.current = board;
      const revision = boardRevision(board) ?? 0;
      const pending = requestRef.current;
      void (async () => {
        await pending;
        if (snapshotRef.current?.id === snapshot.id && (responseBoardRevision(sourceRef.current) ?? -1) < revision) await refresh();
      })();
    }
  }, [board, snapshot, currentSnapshot, refresh]);

  useEffect(() => {
    if (blockingView && !blockingViewRef.current) window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    blockingViewRef.current = blockingView;
  }, [blockingView]);

  function joined(response: unknown, code: string) {
    setRecoveryToken(undefined);
    setRejoinRequired(false);
    setCanSubscribe(true);
    setGameInAddress(code);
    setGameCode(code);
    accept(response, code);
  }

  if (loading) return <Shell eyebrow="Player phone"><Busy label="Finding your seat…" /></Shell>;
  if (seatRemoved) return (
    <Shell eyebrow="Player phone">
      <div className="center-card">
        <Panel title="Seat removed"><p>The host removed your seat from this game.</p></Panel>
      </div>
    </Shell>
  );
  const phase = displaySnapshot?.phase.toLowerCase();
  const shellPhase = !blockingView && phase && ["opening", "round2", "round3"].includes(phase) ? phase : undefined;
  return (
    <Shell
      eyebrow="Player phone"
      phase={shellPhase}
      actions={snapshot ? <RefreshStatus lastChecked={Math.max(lastChecked ?? 0, live.lastSync ?? 0) || undefined} liveStatus={live.status} onRefresh={() => void refresh()} refreshing={refreshing} /> : undefined}
    >
      {error && <Notice tone="error">{error} <button className="text-button" type="button" onClick={() => void refresh()}>Try again</button></Notice>}
      {!displaySnapshot ? <JoinCard initialCode={gameCode} onJoined={joined} recoveryToken={recoveryToken} rejoinRequired={rejoinRequired} /> : displaySnapshot.archived && !playerFeedbackOpen(displaySnapshot) ? (
        <ArchivedGame />
      ) : displaySnapshot.phase.toLowerCase() === "lobby" ? (
        <PlayerLobby snapshot={displaySnapshot} onRefresh={refresh} />
      ) : <PlayerGame snapshot={displaySnapshot} onRefresh={refresh} onSaved={(value) => accept(value, gameCode)} />}
    </Shell>
  );
}
