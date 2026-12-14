import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, Person, QrJoin, WhiteElephantMark } from "./components";
import {
  asArray,
  asRecord,
  gameFromSearch,
  normalizePublicEvent,
  normalizeSnapshot,
  pick,
  playerName,
  settlementView,
  text,
  type NormalizedSnapshot,
  type PublicEventView,
} from "./model";
import { ArchivedGame, RoundDivider } from "./RoundDivider";
import "./board-layout.css";

function eventLabel(event: PublicEventView): string {
  const type = event.type;
  const supplied = text(pick(event.data, "publicSummary", "summary", "message", "label"));
  if (supplied) return supplied;
  if (type === "DEFENSE_ROLLED") return event.data.hit ? "Defensive lock offer!" : "No defensive lock — the swap goes through";
  if (type === "DEFENSIVE_DECISION_RESOLVED") return event.data.choice === "lock" ? "The holder chooses Lock" : "The holder allows the swap";
  if (type === "GIFT_LOCKED") {
    const cause = text(event.data.cause);
    if (cause === "take") return "Take lock! The new holder keeps the gift";
    if (cause === "cycle") return "Cycle lock! The gift is final";
    if (cause === "defensive") return "Defensive lock! The holder keeps the gift";
    if (cause === "pass") return "Pass and lock — the gift is final";
  }
  const labels: Record<string, string> = {
    DEFENSIVE_DECISION_OFFERED: "The holder may take a defensive lock",
    SWAP_COMPLETED: "Swap complete",
    ROUND_2_SWAP_COMPLETED: "Swap complete",
    LOCK_ODDS_CHANGED: "Lock odds changed",
    POOL_CLOSED: "The zonk pool is closed",
    BOXES_REVEALED: "The Mystery Boxes are revealed",
  };
  return labels[type] ?? type.replace(/_/g, " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
}

const roomEffects = new Set([
  "GIFT_REVEALED", "ROUND_2_SWAP_COMPLETED", "TAKE_ATTEMPTED",
  "DEFENSE_ROLLED", "DEFENSIVE_DECISION_RESOLVED", "SWAP_COMPLETED", "LOCK_ODDS_CHANGED", "GIFT_LOCKED", "POOL_CLOSED",
]);

function percent(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const normalized = value >= 0 && value <= 1 ? value * 100 : value;
  return `${normalized.toFixed(1)}%`;
}

function BoardLobby({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const joinUrl = snapshot.joinUrl || (() => {
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("view", "player");
    url.searchParams.set("game", snapshot.code);
    return url.toString();
  })();
  return (
    <div className="board-lobby">
      <div className="board-lobby__intro">
        <WhiteElephantMark label="" />
        <h1>Scan to join</h1>
      </div>
      <QrJoin url={joinUrl} code={snapshot.code} />
      <section className="board-roster">
        <p className="eyebrow">Who’s here · {snapshot.players.length}</p>
        <div>
          {snapshot.players.map((player) => <Person player={player} key={player.id} />)}
        </div>
      </section>
    </div>
  );
}

function BoardResult({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const result = settlementView(snapshot);
  return (
    <div className="board-result">
      <p className="board-kicker">{snapshot.phase.toLowerCase() === "finished" ? "Game over" : "Mystery Box reveal"}</p>
      <h1>The boxes are open</h1>
      <div className="box-reveal-grid">
        <article><span>Red Mystery Box</span><strong>{result.redResult}</strong></article>
        <article><span>Blue Mystery Box</span><strong>{result.blueResult}</strong></article>
      </div>
      <p className="board-zonk-holder">The zonk finished with <strong>{result.zonkHolderName}</strong>.</p>
      <div className="pool-winner-callout">
        <p className="eyebrow">Zonk pool</p>
        <strong>{result.poolWinnerName ?? "No direct pool winner"}</strong>
        <p>{result.poolMessage}</p>
        {result.prizeMessage && <p>{result.prizeMessage}</p>}
      </div>
    </div>
  );
}

function BoardOutcome({ snapshot, event }: { snapshot: NormalizedSnapshot; event: PublicEventView }) {
  const target = asRecord(event.data.target);
  const giftId = event.giftId ?? text(target.giftId);
  const gift = snapshot.gifts.find((item) => item.id === giftId);
  const attacker = text(event.data.attackerId ?? event.data.actorId);
  const defender = text(target.playerId ?? event.data.defenderId);
  const defensiveOdds = percent(event.data.probability);
  const roll = percent(event.data.roll);
  return (
    <div className="board-outcome" role="status">
      <strong>{eventLabel(event)}</strong>
      {event.type === "TAKE_ATTEMPTED" && gift && (
        <span>{playerName(snapshot, attacker)} tried to take {gift.name} from {defender ? playerName(snapshot, defender) : "the host"}.</span>
      )}
      {(event.type === "GIFT_REVEALED" || event.type === "GIFT_LOCKED") && gift && <span>{gift.name}</span>}
      {event.type === "LOCK_ODDS_CHANGED" && event.beforeOdds !== undefined && event.afterOdds !== undefined && (
        <span>{gift && `${gift.name} · `}{event.beforeOdds.toFixed(1)}% to <b>{event.afterOdds.toFixed(1)}%</b></span>
      )}
      {event.type === "DEFENSE_ROLLED" && defensiveOdds && roll && (
        <span>{defensiveOdds} defensive lock odds · rolled {roll}</span>
      )}
    </div>
  );
}

const boardPhases: Record<string, string> = {
  opening: "Round 1",
  round2: "Round 2",
  round3: "Round 3",
  reveal: "Mystery Box reveal",
};

function BoardPlay({ snapshot, event }: { snapshot: NormalizedSnapshot; event?: PublicEventView }) {
  const decider = snapshot.players.find((player) => player.id === snapshot.decisionPlayerId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const phase = snapshot.phase.toLowerCase();
  const actorPrefix = decider && `${decider.name} (${decider.pronouns}), `;
  const spokenPrompt = actorPrefix && snapshot.prompt.startsWith(actorPrefix)
    ? `${snapshot.prompt.charAt(actorPrefix.length).toUpperCase()}${snapshot.prompt.slice(actorPrefix.length + 1)}`
    : snapshot.prompt;
  const trading = snapshot.players.filter((player) => player.status === "trading");
  const awaitingDraw = trading.filter((player) => (player.drawStatus ?? player.passStatus) === "awaiting-draw");

  return (
    <main className="board-live">
      <header className="board-live__header">
        <p className="board-live__phase">{boardPhases[phase] ?? snapshot.phase}</p>
      </header>
      <div className="board-live__main">
        <section className="board-live__call" aria-live="polite" aria-atomic="true">
          {decider ? (
            <>
              <p className="board-live__label">Acting now</p>
              <div className="board-live__person">
                <Avatar player={decider} large />
                <div>
                  <h1>{decider.name}</h1>
                  <p className="board-live__pronouns">{decider.pronouns}</p>
                </div>
              </div>
              <p className="board-live__prompt">{spokenPrompt}</p>
              {scheduled && scheduled.id !== decider.id && (
                <p className="board-live__scheduled">Scheduled turn <strong>{scheduled.name}</strong></p>
              )}
            </>
          ) : <h1 className="board-live__cue">{snapshot.prompt}</h1>}
        </section>
        {phase === "round3" && (
          <dl className="board-live__counts" aria-label="Round 3 counts">
            <div className="board-live__count">
              <dt>Still trading</dt>
              <dd>{trading.length}</dd>
            </div>
            <div className="board-live__count">
              <dt>Still to draw</dt>
              <dd>{awaitingDraw.length}</dd>
            </div>
          </dl>
        )}
      </div>
      {event && <BoardOutcome key={event.key} snapshot={snapshot} event={event} />}
    </main>
  );
}

export default function BoardApp() {
  const [gameId, setGameId] = useState(() => gameFromSearch());
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [eventQueue, setEventQueue] = useState<PublicEventView[]>([]);
  const [currentEvent, setCurrentEvent] = useState<PublicEventView>();
  const [lastMessage, setLastMessage] = useState<number>();
  const [clock, setClock] = useState(Date.now());
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const gameIdRef = useRef(gameId);
  const seenEventKeys = useRef(new Set<string>());
  const eventCursor = useRef(0);
  const knownSnapshot = useRef<{ version: number; cursor: number } | undefined>(undefined);
  const promptKey = useRef("");
  const dividerVisible = useRef(false);
  const archivedVisible = useRef(false);
  const reducedMotion = useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 2_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => { gameIdRef.current = gameId; }, [gameId]);

  useEffect(() => {
    if (!gameId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`elephant-board-${gameId}`);
    channelRef.current = channel;
    channel.onmessage = (incoming: MessageEvent) => {
      if (gameIdRef.current !== gameId) return;
      const message = asRecord(incoming.data);
      if (text(message.gameId) && text(message.gameId) !== gameId) return;
      if (message.type === "game-replaced") {
        const nextGameId = text(message.nextGameId);
        const suppliedSnapshot = asRecord(message.snapshot);
        if (!nextGameId || !Object.keys(suppliedSnapshot).length) return;
        const next = normalizeSnapshot(suppliedSnapshot);
        if (next.id !== nextGameId) return;
        seenEventKeys.current.clear();
        eventCursor.current = next.eventCursor;
        knownSnapshot.current = { version: next.version, cursor: next.eventCursor };
        promptKey.current = "";
        dividerVisible.current = Boolean(next.roundDivider);
        archivedVisible.current = next.archived;
        setCurrentEvent(undefined);
        setEventQueue([]);
        setSnapshot(next);
        setLastMessage(Date.now());
        const url = new URL(window.location.href);
        url.searchParams.set("view", "board");
        url.searchParams.set("game", nextGameId);
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
        gameIdRef.current = nextGameId;
        setGameId(nextGameId);
      } else if (message.type === "snapshot") {
        const next = normalizeSnapshot(message.snapshot);
        if (archivedVisible.current && !next.archived) return;
        if (knownSnapshot.current && next.version < knownSnapshot.current.version) return;
        if (message.replacement !== true && next.phase !== "lobby" && knownSnapshot.current && next.version > knownSnapshot.current.version + 1) {
          channel.postMessage({ type: "request-snapshot", gameId });
        }
        knownSnapshot.current = { version: next.version, cursor: next.eventCursor };
        if (message.replacement === true) {
          eventCursor.current = next.eventCursor;
          seenEventKeys.current.clear();
          setCurrentEvent(undefined);
          setEventQueue([]);
        }
        if (dividerVisible.current !== Boolean(next.roundDivider)) {
          setCurrentEvent(undefined);
          setEventQueue([]);
        }
        dividerVisible.current = Boolean(next.roundDivider);
        if (archivedVisible.current !== next.archived) {
          setCurrentEvent(undefined);
          setEventQueue([]);
        }
        archivedVisible.current = next.archived;
        const nextPromptKey = `${next.version}:${next.decisionPlayerId ?? ""}:${next.prompt}`;
        if (promptKey.current && promptKey.current !== nextPromptKey) {
          setCurrentEvent(undefined);
          setEventQueue([]);
        }
        promptKey.current = nextPromptKey;
        setSnapshot(next);
        setLastMessage(Date.now());
      } else if (message.type === "events") {
        const additions = asArray(message.events)
          .map(normalizePublicEvent)
          .sort((left, right) => (left.sequence ?? Number.MAX_SAFE_INTEGER) - (right.sequence ?? Number.MAX_SAFE_INTEGER))
          .filter((event) => {
            if (event.sequence !== undefined && event.sequence <= eventCursor.current) return false;
            if (seenEventKeys.current.has(event.key)) return false;
            seenEventKeys.current.add(event.key);
            if (event.sequence !== undefined) eventCursor.current = Math.max(eventCursor.current, event.sequence);
            return roomEffects.has(event.type);
          });
        if (additions.length) setEventQueue((current) => [...current, ...additions].slice(-24));
        setLastMessage(Date.now());
      } else if (message.type === "heartbeat") {
        if (!knownSnapshot.current || Number(message.version) !== knownSnapshot.current.version || Number(message.eventCursor) > knownSnapshot.current.cursor) {
          channel.postMessage({ type: "request-snapshot", gameId });
        }
        setLastMessage(Date.now());
      }
    };
    channel.postMessage({ type: "request-snapshot", gameId });
    const request = window.setInterval(() => channel.postMessage({ type: "heartbeat-request", gameId }), 8_000);
    return () => { window.clearInterval(request); channel.close(); channelRef.current = undefined; };
  }, [gameId]);

  useEffect(() => {
    if (currentEvent || !eventQueue.length || snapshot?.roundDivider || snapshot?.archived) return;
    setCurrentEvent(eventQueue[0]);
    setEventQueue((current) => current.slice(1));
  }, [currentEvent, eventQueue, snapshot?.roundDivider, snapshot?.archived]);

  useEffect(() => {
    if (!currentEvent) return;
    const timer = window.setTimeout(() => setCurrentEvent(undefined), reducedMotion ? 550 : 1_350);
    return () => window.clearTimeout(timer);
  }, [currentEvent, reducedMotion]);

  const connected = Boolean(lastMessage && clock - lastMessage < 15_000);
  if (!gameId) return <div className="board-error"><h1>Room board needs a game ID</h1><p>Open this window from the host console.</p></div>;
  if (!snapshot) return (
    <div className="board-waiting">
      <WhiteElephantMark />
      <h1>Waiting for the host console</h1>
      <p>Keep the host tab open on this laptop.</p>
      <span className="connection-pill connection-pill--stale">Console not connected</span>
    </div>
  );
  const result = snapshot.revealed || snapshot.phase.toLowerCase().includes("finished");
  return (
    <div className={`room-board ${reducedMotion ? "reduce-motion" : ""}`}>
      {result ? <BoardResult snapshot={snapshot} />
        : snapshot.archived ? <ArchivedGame presentation />
          : snapshot.roundDivider ? <RoundDivider round={snapshot.roundDivider.nextRound} message={snapshot.roundDivider.message} presentation />
            : snapshot.phase.toLowerCase() === "lobby" ? <BoardLobby snapshot={snapshot} />
              : <BoardPlay snapshot={snapshot} event={currentEvent} />}
      {!connected && <span className="connection-pill connection-pill--stale" role="status">Showing last known state</span>}
    </div>
  );
}
