import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, apiRequest, clearCsrf, commandId, downloadJson } from "./api";
import {
  Busy,
  ConfirmForm,
  GiftRows,
  Notice,
  Panel,
  Person,
  PhaseBadge,
  PlayerRows,
  PublicOrder,
  QrJoin,
  Shell,
  useJoinUrl,
} from "./components";
import {
  asArray,
  asRecord,
  normalizeSnapshot,
  pick,
  playerName,
  publicBoardFromResponse,
  text,
  type GiftView,
  type JsonRecord,
  type NormalizedSnapshot,
} from "./model";
import { usePhotoData, useSnapshotWithPhotos, type PhotoData } from "./usePhotos";

const LAST_GAME_KEY = "elephant-host-last-game";

function snapshotFrom(value: unknown): NormalizedSnapshot {
  return normalizeSnapshot(value);
}

function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest("/api/host/login", { method: "POST", role: "host", body: { password } });
      setPassword("");
      onSignedIn();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell eyebrow="Host console">
      <div className="center-card">
        <Panel title="Welcome, host" subtitle="Sign in on the laptop you’ll use to run the room.">
          <form className="stack-form" onSubmit={submit}>
            <label>
              <span>Host password</span>
              <input autoFocus type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            {error && <Notice tone="error">{error}</Notice>}
            <button className="button button--primary button--large" type="submit" disabled={busy || !password}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </Panel>
      </div>
    </Shell>
  );
}

function GameChooser({ onGame }: { onGame: (value: unknown) => void }) {
  const [resumeId, setResumeId] = useState(localStorage.getItem(LAST_GAME_KEY) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest("/api/host/games", { method: "POST", role: "host", body: { commandId: commandId() } });
      onGame(response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the game.");
    } finally {
      setBusy(false);
    }
  }
  async function resume(event: FormEvent) {
    event.preventDefault();
    if (!resumeId.trim()) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(resumeId.trim())}/snapshot`, { role: "host" });
      onGame(response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not resume that game.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dashboard-grid">
      <Panel title="Start a rehearsal" subtitle="Create a fresh lobby and invite players from the room screen.">
        <button className="button button--primary button--large" type="button" onClick={create} disabled={busy}>Create a game</button>
      </Panel>
      <Panel title="Resume a game" subtitle="This device remembers the last game ID. You can also paste one below.">
        <form className="inline-form" onSubmit={resume}>
          <label><span>Game ID</span><input value={resumeId} onChange={(event) => setResumeId(event.target.value)} placeholder="Game ID" /></label>
          <button className="button" disabled={busy || !resumeId.trim()}>Resume</button>
        </form>
      </Panel>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function HostLobby({
  snapshot,
  onCommand,
  onRecovery,
}: {
  snapshot: NormalizedSnapshot;
  onCommand: (type: string, payload?: JsonRecord) => Promise<void>;
  onRecovery: (playerId: string) => Promise<string>;
}) {
  const joinUrl = useJoinUrl(snapshot);
  const [recovery, setRecovery] = useState<{ playerId: string; url: string }>();
  const [boxSetup, setBoxSetup] = useState<JsonRecord>();
  const [boxSetupBusy, setBoxSetupBusy] = useState(false);
  const [error, setError] = useState("");
  async function issue(playerId: string) {
    setError("");
    try {
      const url = await onRecovery(playerId);
      setRecovery({ playerId, url });
      await navigator.clipboard?.writeText(url).catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not issue a recovery link.");
    }
  }

  async function prepareBoxes() {
    if (boxSetup) { setBoxSetup(undefined); return; }
    setError("");
    setBoxSetupBusy(true);
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/box-setup`, { method: "POST", role: "host" });
      setBoxSetup(asRecord(pick(asRecord(response), "contents")));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load the box setup.");
    } finally {
      setBoxSetupBusy(false);
    }
  }
  return (
    <div className="lobby-layout">
      <Panel className="lobby-qr"><QrJoin url={joinUrl} code={snapshot.code} /></Panel>
      <Panel
        title="Who’s here"
        subtitle={`${snapshot.players.length} joined · names and pronouns are required`}
        actions={<button className="button button--primary" type="button" onClick={() => onCommand("START_OPENING")} disabled={snapshot.players.length < 2}>Freeze roster & start Round 1</button>}
      >
        <div className="roster-list">
          {snapshot.players.map((player) => (
            <div key={player.id} className="roster-list__row">
              <Person player={player} />
              <button className="text-button" type="button" onClick={() => issue(player.id)}>Issue recovery link</button>
            </div>
          ))}
          {!snapshot.players.length && <p className="empty-copy">Waiting for the first player to scan the code.</p>}
        </div>
        {recovery && (
          <Notice tone="warning">
            <strong>Private, single-use link for {playerName(snapshot, recovery.playerId)}</strong>
            <span className="selectable-link">{recovery.url}</span>
            <button className="text-button" type="button" onClick={() => navigator.clipboard?.writeText(recovery.url)}>Copy link</button>
          </Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </Panel>
      <Panel title="Prepare the physical Mystery Boxes" subtitle="Match the physical boxes to this game before starting Round 1. Check this with your host screen out of view of the room.">
        <button type="button" className="button" onClick={() => void prepareBoxes()} disabled={boxSetupBusy}>
          {boxSetup ? "Hide box assignment" : "Show private box assignment"}
        </button>
        {boxSetup && (
          <Notice tone="warning">
            <strong>Private box assignment</strong>
            <span>Red: {boxSetup.red === "zonk" ? "Zonk" : "Good prize"}</span>
            <span>Blue: {boxSetup.blue === "zonk" ? "Zonk" : "Good prize"}</span>
          </Notice>
        )}
      </Panel>
    </div>
  );
}

function HostActionPanel({ snapshot, send }: { snapshot: NormalizedSnapshot; send: (type: string, payload?: JsonRecord) => Promise<void> }) {
  const [selected, setSelected] = useState<GiftView>();
  const [openingGiftId, setOpeningGiftId] = useState("");
  const [busy, setBusy] = useState(false);
  const phase = snapshot.phase.toLowerCase();
  const decision = snapshot.players.find((player) => player.id === snapshot.decisionPlayerId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const pending = snapshot.pendingDefense;
  const legalTargets = snapshot.legalTargets;
  const allows = (type: string) => !snapshot.legalActions.length || snapshot.legalActions.includes(type);
  const resumeOnly = snapshot.legalActions.length === 1 && snapshot.legalActions[0] === "RESUME_GAME";

  useEffect(() => setSelected(undefined), [snapshot.version, snapshot.decisionPlayerId]);
  useEffect(() => setOpeningGiftId(""), [snapshot.version]);

  async function act(type: string, payload?: JsonRecord) {
    setBusy(true);
    try { await send(type, payload); } catch { /* The console displays the server error. */ } finally { setBusy(false); }
  }

  const openingAvailable = snapshot.gifts.filter((gift) =>
    gift.holderKind === "wrapped" || /wrapped|unopened/i.test(gift.state),
  );
  return (
    <>
      <section className="call-card" aria-live="polite">
        <div>
          <p className="eyebrow">Call on</p>
          <Person player={pending ? snapshot.players.find((p) => p.id === text(pick(pending, "defenderId", "playerId", "holderId"))) : decision ?? scheduled} prominent />
        </div>
        <div className="call-card__prompt">
          <p>{snapshot.prompt}</p>
          <div className="call-card__context">
            <span>Scheduled: <b>{scheduled?.name ?? "—"}</b></span>
            {phase === "round3"
              ? <span>Next draw: <b>{snapshot.players.filter((player) => player.passStatus === "awaiting-draw").length} eligible</b></span>
              : (phase === "opening" || phase === "round2") && <span>Next scheduled: <b>{playerName(snapshot, snapshot.nextScheduledPlayerId)}</b></span>}
            {decision && <span>Deciding now: <b>{decision.name}</b></span>}
          </div>
        </div>
        <PhaseBadge phase={snapshot.phase} />
      </section>

      <Panel title="Record the answer" subtitle="These controls commit the spoken decision to the game.">
        {resumeOnly ? (
          <button className="button button--primary button--large" type="button" onClick={() => act("RESUME_GAME")} disabled={busy}>Resume active clock</button>
        ) : pending ? (
          <div className="decision-buttons">
              <button className="button button--primary button--large" onClick={() => act("RESOLVE_DEFENSE", { choice: "lock" })} disabled={busy}>Lock</button>
            <button className="button button--large" onClick={() => act("RESOLVE_DEFENSE", { choice: "allow" })} disabled={busy}>Allow swap</button>
          </div>
        ) : phase.includes("opening") ? (
          <div className="opening-controls">
            {allows("CALL_OPENING") && <button className="button" type="button" onClick={() => act("CALL_OPENING")} disabled={busy}>Call next opener</button>}
            {allows("CONFIRM_OPENING") && (
              <>
                <label>
                  <span>Wrapped gift</span>
                  <select value={openingGiftId} onChange={(event) => setOpeningGiftId(event.target.value)}>
                    <option value="">Choose a wrapped gift</option>
                    {openingAvailable.map((gift) => <option key={gift.id} value={gift.id}>{gift.name}</option>)}
                  </select>
                </label>
                <ConfirmForm
                  label="Revealed gift name"
                  placeholder="e.g. Brass reading lamp"
                  disabled={!openingGiftId || busy}
                  onSubmit={(revealedName) => send("CONFIRM_OPENING", { giftId: openingGiftId, revealedName })}
                />
              </>
            )}
            {allows("START_ROUND_2") && <button className="button button--primary" type="button" onClick={() => act("START_ROUND_2")} disabled={busy}>Start Round 2</button>}
          </div>
        ) : phase.includes("round2") || phase.includes("token") ? (
          <div className="decision-workspace">
            <GiftRows gifts={legalTargets} selectable selected={selected?.id} onSelect={setSelected} />
            <div className="decision-buttons decision-buttons--sticky">
              {allows("ROUND_2_SWAP") && <button className="button button--primary button--large" onClick={() => act("ROUND_2_SWAP", { targetGiftId: selected?.id })} disabled={busy || !selected}>Swap</button>}
              {allows("ROUND_2_PASS") && <button className="button button--large" onClick={() => act("ROUND_2_PASS")} disabled={busy}>Pass</button>}
            </div>
          </div>
        ) : phase.includes("round3") || phase.includes("locking") ? (
          snapshot.scheduledPlayerId || snapshot.decisionPlayerId ? (
            <div className="decision-workspace">
              <GiftRows gifts={legalTargets} selectable selected={selected?.id} onSelect={setSelected} />
              <div className="decision-buttons decision-buttons--sticky">
                {allows("ROUND_3_TAKE") && <button className="button button--primary button--large" onClick={() => act("ROUND_3_TAKE", { targetGiftId: selected?.id })} disabled={busy || !selected}>Take</button>}
                {allows("PASS_AND_LOCK") && <button className="button button--large" onClick={() => act("PASS_AND_LOCK")} disabled={busy}>Pass and lock</button>}
                {allows("PASS_AND_PLAY") && <button className="button button--large" onClick={() => act("PASS_AND_PLAY")} disabled={busy}>Pass and play</button>}
              </div>
            </div>
          ) : <button className="button button--primary button--large" type="button" onClick={() => act("DRAW_ROUND_3")} disabled={busy}>Draw next scheduled player</button>
        ) : phase.includes("reveal") || phase.includes("settlement") ? (
          <div className="decision-buttons">
            {!snapshot.revealed && <button className="button button--primary button--large" type="button" onClick={() => act("REVEAL_BOXES")} disabled={busy}>Reveal Red and Blue</button>}
            {snapshot.revealed && allows("CHOOSE_HOST_PRIZE") && snapshot.gifts.filter((gift) => gift.holderSlotId).map((gift) => (
              <button className="button button--large" type="button" key={gift.holderSlotId} onClick={() => act("CHOOSE_HOST_PRIZE", { slotId: gift.holderSlotId })} disabled={busy}>
                Award {gift.name}
              </button>
            ))}
            {snapshot.revealed && allows("RECORD_FALLBACK") && (
              <ConfirmForm label="Fallback prize disposition" placeholder="Record what the host awarded" onSubmit={(disposition) => send("RECORD_FALLBACK", { disposition })} />
            )}
          </div>
        ) : phase.includes("finished") ? (
          <Notice tone="success">The exchange is complete. Export the history before closing the laptop.</Notice>
        ) : (
          <button className="button button--primary" type="button" onClick={() => act("START_OPENING")} disabled={busy}>Start Round 1</button>
        )}
      </Panel>
    </>
  );
}

function HostGame({
  snapshot,
  send,
  exportGame,
  onRecovery,
}: {
  snapshot: NormalizedSnapshot;
  send: (type: string, payload?: JsonRecord) => Promise<void>;
  exportGame: () => Promise<void>;
  onRecovery: (playerId: string) => Promise<string>;
}) {
  const [recoveryLink, setRecoveryLink] = useState("");
  const [recoveryPlayerId, setRecoveryPlayerId] = useState("");
  async function issueRecovery() {
    if (!recoveryPlayerId) return;
    const link = await onRecovery(recoveryPlayerId);
    setRecoveryLink(link);
    await navigator.clipboard?.writeText(link).catch(() => undefined);
  }
  return (
    <div className="host-game-grid">
      <div className="host-game-grid__main">
        <HostActionPanel snapshot={snapshot} send={send} />
        <Panel title="Gift and holder board" subtitle="Odds shown here come from the authoritative pending action.">
          <GiftRows gifts={snapshot.gifts} />
        </Panel>
      </div>
      <aside className="host-game-grid__side">
        {(snapshot.phase.toLowerCase().includes("opening") || snapshot.phase.toLowerCase().includes("round2")) && (
          <Panel title="Public order"><PublicOrder snapshot={snapshot} /></Panel>
        )}
        <Panel title="Players"><PlayerRows players={snapshot.players} phase={snapshot.phase} /></Panel>
        <Panel title="Recent committed actions">
          <ol className="event-list">
            {snapshot.recentEvents.slice(-8).reverse().map((event, index) => (
              <li key={text(pick(event, "id", "eventId"), String(index))}>
                <strong>{text(pick(event, "label", "type"), "Game updated").replace(/_/g, " ")}</strong>
                <span>{text(pick(event, "summary", "message"))}</span>
              </li>
            ))}
            {!snapshot.recentEvents.length && <li className="muted">Committed actions will appear here.</li>}
          </ol>
        </Panel>
        <Panel title="Game tools">
          <div className="tool-buttons">
            {snapshot.legalActions.includes("PAUSE_GAME") && <button className="button button--quiet" type="button" onClick={() => send("PAUSE_GAME")}>Pause active clock</button>}
            {snapshot.legalActions.includes("RESUME_GAME") && <button className="button button--quiet" type="button" onClick={() => send("RESUME_GAME")}>Resume active clock</button>}
            <button className="button button--quiet" type="button" onClick={exportGame}>Export game history</button>
            <label>
              <span>Recover a player’s existing seat</span>
              <select value={recoveryPlayerId} onChange={(event) => setRecoveryPlayerId(event.target.value)}>
                <option value="">Choose a player</option>
                {snapshot.players.map((player) => <option value={player.id} key={player.id}>{player.name}</option>)}
              </select>
            </label>
            <button className="button button--quiet" type="button" onClick={issueRecovery} disabled={!recoveryPlayerId}>Issue private recovery link</button>
            {recoveryLink && <span className="selectable-link">{recoveryLink}</span>}
          </div>
        </Panel>
      </aside>
    </div>
  );
}

export default function HostApp() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [source, setSource] = useState<unknown>();
  const [error, setError] = useState("");
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const sourceRef = useRef<unknown>(undefined);
  const snapshotRef = useRef<NormalizedSnapshot | undefined>(undefined);
  const actionRef = useRef<{ key: string; id: string } | undefined>(undefined);
  const photoData = usePhotoData(snapshot, "host");
  const photoDataRef = useRef<PhotoData>({});
  const displaySnapshot = useSnapshotWithPhotos(snapshot, photoData);
  const gameId = snapshot?.id;

  useEffect(() => { photoDataRef.current = photoData; }, [photoData]);

  const accept = useCallback((value: unknown) => {
    const next = snapshotFrom(value);
    const previous = snapshotRef.current;
    if (previous?.id === next.id && (next.version < previous.version || next.poolRevision < previous.poolRevision)) return;
    snapshotRef.current = next;
    setSource(value);
    sourceRef.current = value;
    setSnapshot(next);
    setAuthenticated(true);
    if (next.id) localStorage.setItem(LAST_GAME_KEY, next.id);
  }, []);

  const load = useCallback(async (id: string) => {
    const response = await apiRequest(`/api/host/games/${encodeURIComponent(id)}/snapshot`, { role: "host" });
    accept(response);
  }, [accept]);

  useEffect(() => {
    const last = localStorage.getItem(LAST_GAME_KEY);
    if (!last) { setChecking(false); return; }
    load(last).catch((reason) => {
      if (!(reason instanceof ApiError) || reason.status !== 401) setError(reason instanceof Error ? reason.message : "Could not resume the last game.");
    }).finally(() => setChecking(false));
  }, [load]);

  useEffect(() => {
    if (!gameId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`elephant-board-${gameId}`);
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent) => {
      const message = asRecord(event.data);
      if (message.type === "request-snapshot") {
        channel.postMessage({
          type: "snapshot",
          gameId,
          replacement: true,
          snapshot: { ...asRecord(publicBoardFromResponse(sourceRef.current)), photoData: photoDataRef.current },
        });
      } else if (message.type === "heartbeat-request") {
        channel.postMessage({
          type: "heartbeat",
          gameId,
          version: snapshotRef.current?.version,
          eventCursor: snapshotRef.current?.eventCursor,
        });
      }
    };
    return () => { channel.close(); channelRef.current = undefined; };
  }, [gameId]);

  useEffect(() => {
    if (!gameId || !source || !channelRef.current) return;
    channelRef.current.postMessage({
      type: "snapshot",
      gameId,
      replacement: false,
      snapshot: { ...asRecord(publicBoardFromResponse(source)), photoData },
    });
    const root = asRecord(source);
    const publicEvents = asArray(pick(root, "publicEvents", "events"));
    if (publicEvents.length) channelRef.current.postMessage({ type: "events", gameId, events: publicEvents });
  }, [gameId, source, snapshot?.version, snapshot?.poolRevision, photoData]);

  useEffect(() => {
    if (!snapshot || snapshot.phase.toLowerCase() !== "lobby" || !snapshot.id) return;
    const timer = window.setInterval(() => load(snapshot.id).catch(() => undefined), 5_000);
    return () => window.clearInterval(timer);
  }, [load, snapshot?.id, snapshot?.phase]);

  async function send(type: string, payload: JsonRecord = {}) {
    if (!snapshot?.id) return;
    setError("");
    const key = JSON.stringify([snapshot.id, snapshot.version, type, payload]);
    if (actionRef.current?.key !== key) actionRef.current = { key, id: commandId() };
    const attempt = actionRef.current;
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/commands`, {
        method: "POST",
        role: "host",
        body: { commandId: attempt.id, expectedGameVersion: snapshot.version, type, payload },
      });
      if (actionRef.current === attempt) actionRef.current = undefined;
      accept(response);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500 && actionRef.current === attempt) actionRef.current = undefined;
      if (reason instanceof ApiError && reason.status === 409) await load(snapshot.id).catch(() => undefined);
      setError(reason instanceof Error ? reason.message : "The action could not be recorded.");
      throw reason;
    }
  }

  async function recovery(playerId: string): Promise<string> {
    if (!snapshot?.id) throw new Error("No active game.");
    const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/players/${encodeURIComponent(playerId)}/recovery-links`, {
      method: "POST",
      role: "host",
      body: { commandId: commandId() },
    });
    const record = asRecord(response);
    const direct = text(pick(record, "url", "recoveryUrl", "recoveryLink"));
    if (direct) return direct;
    const token = text(pick(record, "token", "recoveryToken"));
    if (!token) throw new Error("The server did not return a recovery token.");
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("view", "player");
    url.searchParams.set("game", snapshot.code);
    url.hash = new URLSearchParams({ recover: token }).toString();
    return url.toString();
  }

  async function exportGame() {
    if (!snapshot?.id) return;
    const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/export`, { role: "host" });
    downloadJson(`elephant-plus-${snapshot.code || snapshot.id}.json`, response);
  }

  async function signOut() {
    try { await apiRequest("/api/host/logout", { method: "POST", role: "host", body: {} }); } finally {
      clearCsrf("host");
      setAuthenticated(false);
      setSnapshot(undefined);
      setSource(undefined);
    }
  }

  if (checking) return <Shell eyebrow="Host console"><Busy label="Resuming the host console…" /></Shell>;
  if (!authenticated) return <Login onSignedIn={() => setAuthenticated(true)} />;

  const boardUrl = snapshot ? (() => {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("view", "board");
    url.searchParams.set("game", snapshot.id);
    return url.toString();
  })() : "";

  return (
    <Shell
      wide
      eyebrow="Host console"
      actions={(
        <>
          {snapshot && <PhaseBadge phase={snapshot.phase} />}
          {snapshot && <button className="button button--quiet" type="button" onClick={() => window.open(boardUrl, "elephant-room-board")}>Open room board</button>}
          <button className="text-button" type="button" onClick={signOut}>Sign out</button>
        </>
      )}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {!displaySnapshot ? <GameChooser onGame={accept} /> : displaySnapshot.phase.toLowerCase() === "lobby" ? (
        <HostLobby snapshot={displaySnapshot} onCommand={send} onRecovery={recovery} />
      ) : <HostGame snapshot={displaySnapshot} send={send} exportGame={exportGame} onRecovery={recovery} />}
    </Shell>
  );
}
