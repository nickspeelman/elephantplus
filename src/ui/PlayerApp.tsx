import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, apiRequest, commandId } from "./api";
import {
  Busy,
  GiftRows,
  Notice,
  Panel,
  Person,
  PhaseBadge,
  PhotoControl,
  PlayerRows,
  PublicOrder,
  QrJoin,
  RefreshStatus,
  SearchBox,
  Shell,
  relativeTimestamp,
  useJoinUrl,
} from "./components";
import {
  asArray,
  asRecord,
  gameFromSearch,
  normalizeSnapshot,
  pick,
  settlementView,
  takeRecoveryToken,
  text,
  type NormalizedSnapshot,
} from "./model";
import { usePhotoData, useSnapshotWithPhotos } from "./usePhotos";

const capturedRecoveryToken = typeof window === "undefined" ? undefined : takeRecoveryToken();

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
}: {
  initialCode: string;
  onJoined: (response: unknown, code: string) => void;
  recoveryToken?: string;
}) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState("");
  const [pronouns, setPronouns] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showJoin, setShowJoin] = useState(!recoveryToken);
  const joinAttempt = useRef<{ input: string; commandId: string; nonce: string } | undefined>(undefined);

  async function recover() {
    if (!code.trim() || !recoveryToken) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest("/api/player/recover", {
        method: "POST",
        role: "player",
        body: { gameCode: code.trim(), token: recoveryToken },
      });
      onJoined(response, code.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That recovery link could not be used.");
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
      setError(reason instanceof Error ? reason.message : "Could not join this game.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-card">
      <Panel title={recoveryToken && !showJoin ? "Resume your seat" : "Join the exchange"} subtitle="Your name and pronouns help the host call on the right person.">
        {recoveryToken && !showJoin ? (
          <div className="stack-form">
            <label><span>Game code</span><input autoCapitalize="characters" value={code} onChange={(event) => setCode(event.target.value)} /></label>
            <Notice tone="info">This private link can be used once. Tapping below moves your existing seat to this device.</Notice>
            {error && <Notice tone="error">{error} Ask the host for a fresh link if it expired.</Notice>}
            <button className="button button--primary button--large" type="button" onClick={recover} disabled={busy || !code.trim()}>{busy ? "Resuming…" : "Resume my seat"}</button>
            <button className="text-button" type="button" onClick={() => setShowJoin(true)}>Join as a new player instead</button>
          </div>
        ) : (
          <form className="stack-form" onSubmit={join}>
            <label><span>Game code</span><input required autoCapitalize="characters" value={code} onChange={(event) => setCode(event.target.value)} /></label>
            <label><span>Your display name</span><input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label><span>Your pronouns</span><input required placeholder="e.g. they/them" value={pronouns} onChange={(event) => setPronouns(event.target.value)} /></label>
            {error && <Notice tone="error">{error}</Notice>}
            <button className="button button--primary button--large" type="submit" disabled={busy || !code.trim() || !name.trim() || !pronouns.trim()}>{busy ? "Joining…" : "Join game"}</button>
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
      <Panel title="You’re in" subtitle="The host will freeze the roster when everyone has joined.">
        <div className="lobby-you">
          <Person player={snapshot.players.find((p) => p.id === snapshot.ownPlayerId)} prominent />
          <PhotoControl endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/photo`} label="Add your photo" onSaved={onRefresh} />
          <p>Your photo appears beside your name in this game, including on the shared screen. You can skip it.</p>
        </div>
      </Panel>
      <Panel title="Who’s here" subtitle={`${snapshot.players.length} joined`}>
        <PlayerRows players={snapshot.players} ownPlayerId={snapshot.ownPlayerId} phase={snapshot.phase} />
      </Panel>
      <Panel><QrJoin url={joinUrl} code={snapshot.code} /></Panel>
    </div>
  );
}

function OwnStatus({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const me = snapshot.players.find((player) => player.id === snapshot.ownPlayerId);
  const ownGift = snapshot.gifts.find((gift) => gift.id === (snapshot.ownGiftId ?? me?.giftId));
  const decider = snapshot.players.find((player) => player.id === snapshot.decisionPlayerId);
  return (
    <section className="own-status">
      <div>
        <p className="eyebrow">Your gift</p>
        <strong>{ownGift?.name ?? me?.giftName ?? "Waiting for your opening"}</strong>
        <span>{ownGift?.state ?? me?.status}</span>
      </div>
      <div>
        <p className="eyebrow">Deciding now</p>
        <Person player={decider} />
      </div>
      <PhaseBadge phase={snapshot.phase} />
    </section>
  );
}

function Explorer({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const preferenceKey = `elephant-explorer-${snapshot.id}`;
  const savedTab = sessionStorage.getItem(`${preferenceKey}-tab`);
  const [tab, setTab] = useState<"gifts" | "players">(savedTab === "players" ? "players" : "gifts");
  const [search, setSearch] = useState(() => sessionStorage.getItem(`${preferenceKey}-search`) ?? "");
  const [unlockedOnly, setUnlockedOnly] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  function choose(next: "gifts" | "players") {
    setTab(next);
    sessionStorage.setItem(`${preferenceKey}-tab`, next);
  }
  function followHolder(gift: (typeof snapshot.gifts)[number]) {
    choose("players");
    setSearch(gift.holderName);
  }
  function followGift(player: (typeof snapshot.players)[number]) {
    choose("gifts");
    setSearch(player.giftName ?? "");
  }
  useEffect(() => sessionStorage.setItem(`${preferenceKey}-search`, search), [preferenceKey, search]);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = Number(sessionStorage.getItem(`${preferenceKey}-${tab}-scroll`) ?? 0);
  }, [preferenceKey, tab]);
  const query = search.trim().toLocaleLowerCase();
  const gifts = snapshot.gifts.filter((gift) => `${gift.name} ${gift.holderName}`.toLocaleLowerCase().includes(query));
  const players = snapshot.players.filter((player) => {
    const searchMatch = `${player.name} ${player.giftName ?? ""}`.toLocaleLowerCase().includes(query);
    const unlockedMatch = !unlockedOnly || !/locked|out of/i.test(player.status);
    return searchMatch && unlockedMatch;
  });
  return (
    <Panel className="explorer-panel" title="Find a gift or player" actions={(
      <div className="segmented" role="tablist">
        <button className={tab === "gifts" ? "is-active" : ""} onClick={() => choose("gifts")} role="tab" aria-selected={tab === "gifts"}>Gifts</button>
        <button className={tab === "players" ? "is-active" : ""} onClick={() => choose("players")} role="tab" aria-selected={tab === "players"}>Players</button>
      </div>
    )}>
      <div className="explorer-tools">
        <SearchBox value={search} onChange={setSearch} placeholder={tab === "gifts" ? "Search gifts or box color" : "Search players"} />
        {tab === "players" && snapshot.phase.toLowerCase().includes("round3") && (
          <label className="check-control"><input type="checkbox" checked={unlockedOnly} onChange={(event) => setUnlockedOnly(event.target.checked)} /> Unlocked gifts</label>
        )}
      </div>
      <div ref={scrollRef} className="explorer-scroll" onScroll={(event) => sessionStorage.setItem(`${preferenceKey}-${tab}-scroll`, String(event.currentTarget.scrollTop))}>
        {tab === "gifts" && snapshot.phase.toLowerCase().includes("round2") && !snapshot.gifts.some((gift) => /shielded/i.test(gift.state)) && (
          <Notice tone="info">No gift shielded</Notice>
        )}
        {tab === "gifts"
          ? <GiftRows gifts={gifts} onHolderSelect={followHolder} />
          : <PlayerRows players={players} ownPlayerId={snapshot.ownPlayerId} phase={snapshot.phase} onGiftSelect={followGift} />}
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
  const me = snapshot.players.find((player) => player.id === snapshot.ownPlayerId);
  const finalGift = snapshot.gifts.find((gift) => gift.id === (snapshot.ownGiftId ?? me?.giftId))?.name ?? me?.giftName ?? "your final gift";
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await apiRequest(`/api/player/games/${encodeURIComponent(snapshot.code)}/feedback`, {
        method: "POST",
        role: "player",
        body: { commandId: commandId(), surveyVersion: "1", answers: values },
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
        <button className="button button--quiet" type="button" onClick={() => setMessage("Skipped for now. You can come back from this results screen.")}>Skip</button>
      </div>
      {message && <p className="muted">{message}</p>}
    </Panel>
  );
  const questions = [
    ["satisfaction", `How happy are you with the gift you ended the exchange holding? (${finalGift})`],
    ["engagement", "During your longest wait for a gift decision in Round 3, how engaged did you feel?"],
    ["poolInterest", "How did the zonk pool affect your interest in following the game?"],
  ] as const;
  return (
    <Panel title="How was the exchange?">
      <form className="survey" onSubmit={submit}>
        {questions.map(([key, question]) => (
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

function PlayerGame({ snapshot, onRefresh, onSaved }: { snapshot: NormalizedSnapshot; onRefresh: () => Promise<void>; onSaved: (value: unknown) => void }) {
  const rawPlayer = asRecord(pick(snapshot.raw, "player", "self", "private"));
  const giftUpload = asRecord(pick(rawPlayer, "giftPhotoUpload", "pendingGiftPhoto"));
  const giftUploadId = text(pick(giftUpload, "giftId"));
  const giftUploadName = text(pick(giftUpload, "giftName", "name"));
  const results = snapshot.phase.toLowerCase().includes("reveal") || snapshot.phase.toLowerCase().includes("settlement") || snapshot.phase.toLowerCase().includes("finished");
  const inspectedBoxColors = asArray(pick(rawPlayer, "inspectedBoxColors")).filter((value): value is string => typeof value === "string");
  const revealedBoxContents = asRecord(pick(rawPlayer, "revealedBoxContents"));
  const [skippedGiftPhotoId, setSkippedGiftPhotoId] = useState<string>();
  const tradingCount = snapshot.players.filter((player) => !/locked|out of/i.test(player.status)).length;
  const pendingCount = snapshot.players.filter((player) => /awaiting|pending/i.test(player.passStatus ?? "")).length;
  const result = settlementView(snapshot);
  const winnerId = text(pick(snapshot.settlement ?? {}, "poolWinnerId"));
  const zonkHolder = asRecord(pick(snapshot.settlement ?? {}, "zonkHolder"));
  const viewerHasZonk = text(pick(zonkHolder, "kind")) === "player" && text(pick(zonkHolder, "playerId")) === snapshot.ownPlayerId;
  return (
    <div className="player-game">
      <OwnStatus snapshot={snapshot} />
      <Panel title="Your player photo" subtitle="Replace or remove the photo shown beside your name at any time.">
        <PhotoControl endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/photo`} label="Choose a photo" onSaved={onRefresh} />
      </Panel>
      {inspectedBoxColors.length > 0 && !results && (
        <Notice tone="warning">
          <strong>You inspected {inspectedBoxColors.map((color) => `${color[0]?.toUpperCase()}${color.slice(1)}`).join(" and ")} privately</strong>
          <span>Use what you saw in the physical box. You may tell the truth, bluff, or keep it to yourself—don’t show the contents to the room.</span>
        </Notice>
      )}
      {giftUploadId && giftUploadId !== skippedGiftPhotoId && snapshot.phase.toLowerCase().includes("opening") && (
        <Panel title={`Add a photo of ${giftUploadName || "your opened gift"}`} subtitle="You can do this now, choose from your library, or skip. The host can keep moving.">
          <PhotoControl endpoint={`/api/player/games/${encodeURIComponent(snapshot.code)}/gifts/${encodeURIComponent(giftUploadId)}/photo`} label="Add gift photo" onSaved={onRefresh} canRemove={false} />
          <button className="text-button" type="button" onClick={() => setSkippedGiftPhotoId(giftUploadId)}>Skip for now</button>
        </Panel>
      )}
      {(snapshot.phase.toLowerCase().includes("opening") || snapshot.phase.toLowerCase().includes("round2")) && (
        <Panel title="Public order"><PublicOrder snapshot={snapshot} /></Panel>
      )}
      {snapshot.phase.toLowerCase().includes("round3") && (
        <Panel title="Round 3 initiative" subtitle={`${tradingCount} players still trading · ${pendingCount} still to be drawn this pass`}>
          <PlayerRows players={snapshot.players} ownPlayerId={snapshot.ownPlayerId} phase={snapshot.phase} />
        </Panel>
      )}
      <Explorer snapshot={snapshot} />
      {(snapshot.phase.toLowerCase().includes("round3") || results) && <Pool snapshot={snapshot} onSaved={onSaved} />}
      {results && !snapshot.revealed && (
        <Notice tone="info">The exchange and zonk pool are closed. The host will reveal the Mystery Boxes.</Notice>
      )}
      {results && snapshot.revealed && (
        <>
          <Panel title="Final result">
            <div className="result-card">
              <strong>{snapshot.gifts.find((gift) => gift.id === snapshot.ownGiftId)?.name ?? "Your final gift"}</strong>
              <p>Red: {result.redResult} · Blue: {result.blueResult}</p>
              {viewerHasZonk && <p>You finished holding the zonk.</p>}
              {winnerId === snapshot.ownPlayerId ? <p>You won the zonk pool with the earliest uninterrupted correct pick.</p> : <p>{result.poolMessage}</p>}
              {result.prizeMessage && <p>{result.prizeMessage}</p>}
              {Object.keys(revealedBoxContents).length > 0 && (
                <p className="muted">The public reveal confirmed {Object.entries(revealedBoxContents).map(([color, contents]) => `${color}: ${String(contents)}`).join(" · ")}.</p>
              )}
            </div>
          </Panel>
          <Feedback snapshot={snapshot} onSaved={onSaved} />
        </>
      )}
    </div>
  );
}

export default function PlayerApp() {
  const initialCode = gameFromSearch();
  const [gameCode, setGameCode] = useState(initialCode);
  const [recoveryToken, setRecoveryToken] = useState(capturedRecoveryToken);
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [loading, setLoading] = useState(Boolean(initialCode) && !capturedRecoveryToken);
  const [refreshing, setRefreshing] = useState(false);
  const [lastChecked, setLastChecked] = useState<number>();
  const [error, setError] = useState("");
  const requestRef = useRef<Promise<void> | undefined>(undefined);
  const photoData = usePhotoData(snapshot, "player");
  const displaySnapshot = useSnapshotWithPhotos(snapshot, photoData);

  const accept = useCallback((response: unknown, fallbackCode?: string) => {
    const next = normalizeSnapshot(response);
    if (!next.code && fallbackCode) next.code = fallbackCode;
    setSnapshot((previous) => previous?.id === next.id && (
      next.version < previous.version || next.poolRevision < previous.poolRevision
    ) ? previous : next);
    setGameCode(next.code || fallbackCode || "");
    setLastChecked(Date.now());
  }, []);

  const refresh = useCallback(async () => {
    if (!gameCode || requestRef.current) return requestRef.current ?? Promise.resolve();
    setRefreshing(true);
    const request = apiRequest(`/api/player/games/${encodeURIComponent(gameCode)}/snapshot`, { role: "player" })
      .then((response) => { accept(response, gameCode); setError(""); })
      .catch((reason) => {
        if (reason instanceof ApiError && (reason.status === 401 || reason.status === 404)) setSnapshot(undefined);
        else setError(reason instanceof Error ? reason.message : "Refresh failed. Your last view is still shown.");
      })
      .finally(() => { requestRef.current = undefined; setRefreshing(false); });
    requestRef.current = request;
    return request;
  }, [accept, gameCode]);

  useEffect(() => {
    if (!gameCode || recoveryToken) { setLoading(false); return; }
    refresh().finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15_000);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh, snapshot?.id]);

  function joined(response: unknown, code: string) {
    setRecoveryToken(undefined);
    setGameInAddress(code);
    setGameCode(code);
    accept(response, code);
  }

  if (loading) return <Shell eyebrow="Player phone"><Busy label="Finding your seat…" /></Shell>;
  return (
    <Shell
      eyebrow="Player phone"
      actions={snapshot ? <RefreshStatus lastChecked={lastChecked} onRefresh={() => void refresh()} refreshing={refreshing} /> : undefined}
    >
      {error && <Notice tone="error">{error} <button className="text-button" type="button" onClick={() => void refresh()}>Try again</button></Notice>}
      {!displaySnapshot ? <JoinCard initialCode={gameCode} onJoined={joined} recoveryToken={recoveryToken} /> : displaySnapshot.phase.toLowerCase() === "lobby" ? (
        <PlayerLobby snapshot={displaySnapshot} onRefresh={refresh} />
      ) : <PlayerGame snapshot={displaySnapshot} onRefresh={refresh} onSaved={(value) => accept(value, gameCode)} />}
    </Shell>
  );
}
