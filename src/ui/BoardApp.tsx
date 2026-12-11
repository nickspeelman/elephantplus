import { useEffect, useMemo, useRef, useState } from "react";
import { GiftRows, Person, PhaseBadge, PublicOrder, QrJoin } from "./components";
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
  type JsonRecord,
  type NormalizedSnapshot,
  type PublicEventView,
} from "./model";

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
  "GIFT_REVEALED", "ROUND_2_SWAP_COMPLETED", "SHIELD_MOVED", "TAKE_ATTEMPTED",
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
        <p className="board-kicker">Welcome to</p>
        <h1>ELEPHANT<span>+</span></h1>
        <p>Scan to join. Add your name and pronouns, then keep your phone handy for the zonk pool.</p>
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
      <p className="board-kicker">Mystery Box reveal</p>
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

function BoardPlay({ snapshot, event }: { snapshot: NormalizedSnapshot; event?: PublicEventView }) {
  const decider = snapshot.players.find((player) => player.id === snapshot.decisionPlayerId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const relevantGiftId = event?.giftId ?? "";
  const relevantGift = snapshot.gifts.find((gift) => gift.id === relevantGiftId);
  const target = asRecord(event?.data.target);
  const attacker = text(event?.data.attackerId ?? event?.data.actorId);
  const defender = text(target.playerId ?? event?.data.defenderId);
  const phase = snapshot.phase.toLowerCase();
  return (
    <div className="board-play">
      <header className="board-topbar">
        <div className="board-wordmark">ELEPHANT<span>+</span></div>
        <PhaseBadge phase={snapshot.phase} />
      </header>
      <section className="board-call">
        <p className="board-kicker">Who decides now</p>
        <Person player={decider ?? scheduled} prominent />
        <h1>{snapshot.prompt}</h1>
        <div className="board-schedule-context">
          <span>Scheduled turn <b>{scheduled?.name ?? "—"}</b></span>
          {snapshot.nextScheduledPlayerId && <span>Up next <b>{playerName(snapshot, snapshot.nextScheduledPlayerId)}</b></span>}
        </div>
      </section>
      <section className="board-detail-grid">
        {event && (
          <article className="board-event" key={event.key}>
            <p className="eyebrow">Committed result</p>
            <strong>{eventLabel(event)}</strong>
            {event.type === "TAKE_ATTEMPTED" && relevantGift && (
              <p>{playerName(snapshot, attacker)} tried to take {relevantGift.name} from {defender ? playerName(snapshot, defender) : "the host"}.</p>
            )}
            {event.beforeOdds !== undefined && event.afterOdds !== undefined && (
              <div className="odds-change">
                <span>{event.beforeOdds.toFixed(1)}%</span>
                <i aria-hidden="true">to</i>
                <b>{event.afterOdds.toFixed(1)}%</b>
              </div>
            )}
            {event.type === "DEFENSE_ROLLED" && (
              <p>{percent(event.data.probability)} defensive lock odds · roll {percent(event.data.roll)} · {event.data.hit ? "hit" : "miss"}</p>
            )}
          </article>
        )}
        {relevantGift && event?.type !== "TAKE_ATTEMPTED" && <article className="board-gift"><GiftRows gifts={[relevantGift]} /></article>}
        {(phase.includes("opening") || phase.includes("round2")) && <article className="board-order"><p className="eyebrow">Public order</p><PublicOrder snapshot={snapshot} /></article>}
        {phase.includes("round3") && (
          <article className="board-active-summary">
            <p className="eyebrow">Live draw</p>
            <strong>{snapshot.players.filter((player) => !/locked|out of/i.test(player.status)).length} players still trading</strong>
            <span>{snapshot.players.filter((player) => /awaiting|pending/i.test(player.passStatus ?? player.status)).length} still to be drawn this pass</span>
          </article>
        )}
      </section>
    </div>
  );
}

export default function BoardApp() {
  const gameId = gameFromSearch();
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [eventQueue, setEventQueue] = useState<PublicEventView[]>([]);
  const [currentEvent, setCurrentEvent] = useState<PublicEventView>();
  const [lastMessage, setLastMessage] = useState<number>();
  const [clock, setClock] = useState(Date.now());
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const seenEventKeys = useRef(new Set<string>());
  const eventCursor = useRef(0);
  const knownSnapshot = useRef<{ version: number; cursor: number } | undefined>(undefined);
  const promptKey = useRef("");
  const reducedMotion = useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 2_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!gameId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`elephant-board-${gameId}`);
    channelRef.current = channel;
    channel.onmessage = (incoming: MessageEvent) => {
      const message = asRecord(incoming.data);
      if (text(message.gameId) && text(message.gameId) !== gameId) return;
      if (message.type === "snapshot") {
        const next = normalizeSnapshot(message.snapshot);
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
    if (currentEvent || !eventQueue.length) return;
    setCurrentEvent(eventQueue[0]);
    setEventQueue((current) => current.slice(1));
  }, [currentEvent, eventQueue]);

  useEffect(() => {
    if (!currentEvent) return;
    const timer = window.setTimeout(() => setCurrentEvent(undefined), reducedMotion ? 550 : 1_800);
    return () => window.clearTimeout(timer);
  }, [currentEvent, reducedMotion]);

  const connected = Boolean(lastMessage && clock - lastMessage < 15_000);
  if (!gameId) return <div className="board-error"><h1>Room board needs a game ID</h1><p>Open this window from the host console.</p></div>;
  if (!snapshot) return (
    <div className="board-waiting">
      <div className="board-wordmark">ELEPHANT<span>+</span></div>
      <h1>Waiting for the host console</h1>
      <p>Keep the host tab open on this laptop. This board never connects to the game API.</p>
      <span className="connection-pill connection-pill--stale">Console not connected</span>
    </div>
  );
  const result = snapshot.revealed || snapshot.phase.toLowerCase().includes("finished");
  return (
    <div className={`room-board ${reducedMotion ? "reduce-motion" : ""}`}>
      {snapshot.phase.toLowerCase() === "lobby" ? <BoardLobby snapshot={snapshot} /> : result ? <BoardResult snapshot={snapshot} /> : <BoardPlay snapshot={snapshot} event={currentEvent} />}
      <span className={`connection-pill ${connected ? "" : "connection-pill--stale"}`}>{connected ? "Host console connected" : "Showing last known state"}</span>
    </div>
  );
}
