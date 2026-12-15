import { useEffect, useMemo, useRef, useState } from "react";
import { BoardTakeMoment, type BoardTakeStage } from "./BoardTakeMoment";
import { InitiativeResetSplash, type InitiativeResetStage } from "./InitiativeResetSplash";
import { Avatar, JoinQrImage, Person, QrJoin, SwapTokens, WhiteElephantMark, useJoinUrl } from "./components";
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
  type PlayerView,
  type PublicEventView,
} from "./model";
import { ArchivedGame, RoundDivider } from "./RoundDivider";
import "./board-layout.css";

function eventLabel(event: PublicEventView): string {
  const type = event.type;
  const supplied = text(pick(event.data, "publicSummary", "summary", "message", "label"));
  if (supplied) return supplied;
  const labels: Record<string, string> = {
    SWAP_COMPLETED: "Swap complete",
    ROUND_2_SWAP_COMPLETED: "Swap complete",
    POOL_CLOSED: "The zonk pool is closed",
    BOXES_REVEALED: "The Mystery Boxes are revealed",
  };
  return labels[type] ?? type.replace(/_/g, " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
}

const roomEffects = new Set([
  "GIFT_REVEALED", "ROUND_2_SWAP_COMPLETED", "SWAP_COMPLETED", "POOL_CLOSED",
]);

type TakeMoment = { kind: "take"; stage: BoardTakeStage; animationEndsAt?: number };
type PresentedMoment = TakeMoment | InitiativeResetStage;
type BoardMoment = TakeMoment | { kind: "event"; event: PublicEventView };

function BoardLobby({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const joinUrl = useJoinUrl(snapshot);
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
  const gift = snapshot.gifts.find((item) => item.id === event.giftId);
  const attacker = text(event.data.attackerId ?? event.data.actorId);
  return (
    <div className="board-outcome" role="status">
      <strong>{eventLabel(event)}</strong>
      {(event.type === "SWAP_COMPLETED" || event.type === "ROUND_2_SWAP_COMPLETED") && gift && attacker && (
        <span>{playerName(snapshot, attacker)} took {gift.name}.</span>
      )}
      {event.type === "GIFT_REVEALED" && gift && <span>{gift.name}</span>}
    </div>
  );
}

const boardPhases: Record<string, string> = {
  opening: "Round 1",
  round2: "Round 2",
  round3: "Round 3",
  reveal: "Mystery Box reveal",
};

function BoardTopBar({ snapshot, showPhase }: { snapshot: NormalizedSnapshot; showPhase: boolean }) {
  const joinUrl = useJoinUrl(snapshot);
  return (
    <header className="board-topbar">
      {showPhase && <p className="board-live__phase">{boardPhases[snapshot.phase.toLowerCase()] ?? snapshot.phase}</p>}
      <div className="board-rejoin" role="group" aria-label="Rejoin the room">
        <div className="board-rejoin__copy">
          <a href={joinUrl}>Scan to rejoin</a>
          <strong>{snapshot.code}</strong>
        </div>
        <JoinQrImage url={joinUrl} />
      </div>
    </header>
  );
}

const boardIdleCues: Record<string, string> = {
  round3: "Waiting for the next draw",
  reveal: "Waiting for the Mystery Box reveal",
};

function BoardTurnOrder({ snapshot, shieldHolderId }: { snapshot: NormalizedSnapshot; shieldHolderId?: string }) {
  const showTokens = snapshot.phase.toLowerCase() === "round2";
  const players = new Map(snapshot.players.map((player) => [player.id, player]));
  return (
    <aside className="board-live__side" aria-labelledby="board-order-heading">
      <h2 className="board-initiative__heading" id="board-order-heading">Turn order</h2>
      <ol className="board-initiative__list" role="list">
        {snapshot.order.map((id, index) => {
          const current = id === snapshot.scheduledPlayerId;
          return (
            <li className="board-initiative__item" key={id} aria-current={current ? "step" : undefined}>
              <span className="board-initiative__number" aria-hidden="true">{index + 1}</span>
              <span className="board-initiative__name">{players.get(id)?.name ?? playerName(snapshot, id)}</span>
              {id === shieldHolderId && <span className="board-initiative__shield" role="img" aria-label="Shielded">🛡️</span>}
              {showTokens && <SwapTokens count={players.get(id)?.tokens ?? 0} />}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function BoardDraw({ tradingCount, awaitingDraw }: { tradingCount: number; awaitingDraw: PlayerView[] }) {
  return (
    <aside className="board-live__side" aria-labelledby="board-draw-heading">
      <dl className="board-live__counts" aria-label="Round 3 counts">
        <div className="board-live__count">
          <dt>Still trading</dt>
          <dd>{tradingCount}</dd>
        </div>
        <div className="board-live__count">
          <dt>Still to draw</dt>
          <dd>{awaitingDraw.length}</dd>
        </div>
      </dl>
      <div className="board-initiative__heading-row">
        <h2 className="board-initiative__heading" id="board-draw-heading">Awaiting draw</h2>
        {awaitingDraw.length > 0 && <span>Draw weight</span>}
      </div>
      {awaitingDraw.length ? (
        <ul className="board-initiative__list" role="list">
          {awaitingDraw.map((player) => (
            <li className="board-initiative__item" key={player.id}>
              <span className="board-initiative__name">{player.name}</span>
              {player.drawWeight !== undefined && (
                <>
                  <span className="sr-only">Draw weight</span>
                  <span className="board-initiative__weight">{player.drawWeight.toFixed(2)}×</span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="board-initiative__empty">No players awaiting a draw.</p>}
    </aside>
  );
}

function BoardPlay({ snapshot, moment }: { snapshot: NormalizedSnapshot; moment?: BoardMoment }) {
  const phase = snapshot.phase.toLowerCase();
  const activeId = phase === "opening" ? snapshot.openingCalledPlayerId : snapshot.decisionPlayerId;
  const active = snapshot.players.find((player) => player.id === activeId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const paused = snapshot.raw.paused === true;
  const rolling = moment?.kind === "take" && moment.stage.kind === "roll";
  const person = paused || rolling ? undefined : active ?? scheduled;
  const heldGiftName = person && (snapshot.gifts.find((gift) => gift.id === person.giftId)?.name ?? person.giftName);
  const personLabel = active ? "Acting now" : "Up next";
  const idleCue = paused ? "Game paused" : boardIdleCues[phase] ?? "Waiting for the next player";
  const trading = snapshot.players.filter((player) => player.status === "trading");
  const awaitingDraw = trading.filter((player) => (player.drawStatus ?? player.passStatus) === "awaiting-draw");
  const shieldGiftId = phase === "round2" ? text(asRecord(snapshot.raw.round2).shieldGiftId) : undefined;
  const shield = shieldGiftId ? snapshot.gifts.find((gift) => gift.id === shieldGiftId) : undefined;

  return (
    <main className="board-live">
      <div className="board-live__main">
        <div className="board-live__call">
          <section aria-label={person ? personLabel : undefined} aria-live="polite" aria-atomic="true">
            {person ? (
              <>
                <p className="board-live__label">{personLabel}</p>
                <div className="board-live__person">
                  <Avatar player={person} large />
                  <div>
                    <h1>{person.name}</h1>
                    <p className="board-live__pronouns">{person.pronouns}</p>
                  </div>
                </div>
                {snapshot.pendingDefense && <p className="board-live__defense">Defensive lock decision</p>}
                {(heldGiftName || phase === "round2") && (
                  <div className="board-live__details">
                    {heldGiftName && <p className="board-live__gift"><span>Holding</span><strong>{heldGiftName}</strong></p>}
                    {phase === "round2" && <SwapTokens count={person.tokens ?? 0} />}
                  </div>
                )}
              </>
            ) : !rolling && <h1 className="board-live__cue">{idleCue}</h1>}
            {scheduled && <p className="board-live__scheduled">Current turn <strong>{scheduled.name}</strong></p>}
          </section>
          {moment?.kind === "take" && <BoardTakeMoment key={moment.stage.key} stage={moment.stage} animationEndsAt={moment.animationEndsAt} />}
        </div>
        {phase === "round3"
          ? <BoardDraw tradingCount={trading.length} awaitingDraw={awaitingDraw} />
          : (phase === "opening" || phase === "round2") && snapshot.order.length > 0 && <BoardTurnOrder snapshot={snapshot} shieldHolderId={shield?.holderId} />}
      </div>
      {(phase === "round2" || moment?.kind === "event") && (
        <div className="board-live__footer">
          {phase === "round2" && (
            <div className="board-live__shield" role="status" aria-atomic="true">
              {shield && <><span aria-hidden="true">🛡️</span><span>Shield moved to <strong>{shield.holderName}</strong> · {shield.name}</span></>}
            </div>
          )}
          {moment?.kind === "event" && <BoardOutcome key={moment.event.key} snapshot={snapshot} event={moment.event} />}
        </div>
      )}
    </main>
  );
}

export default function BoardApp() {
  const [gameId, setGameId] = useState(() => gameFromSearch());
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [eventQueue, setEventQueue] = useState<PublicEventView[]>([]);
  const [currentEvent, setCurrentEvent] = useState<PublicEventView>();
  const [presentedMoment, setPresentedMoment] = useState<PresentedMoment>();
  const [lastMessage, setLastMessage] = useState<number>();
  const [clock, setClock] = useState(Date.now());
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const gameIdRef = useRef(gameId);
  const seenEventKeys = useRef(new Set<string>());
  const eventCursor = useRef(0);
  const knownSnapshot = useRef<NormalizedSnapshot | undefined>(undefined);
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
        knownSnapshot.current = next;
        promptKey.current = "";
        dividerVisible.current = Boolean(next.roundDivider);
        archivedVisible.current = next.archived;
        setCurrentEvent(undefined);
        setEventQueue([]);
        setPresentedMoment(undefined);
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
        knownSnapshot.current = next;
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
        const stage = message.takeStage as BoardTakeStage | InitiativeResetStage | null | undefined;
        const animationEndsAt = typeof message.takeStageEndsAt === "number" ? message.takeStageEndsAt : undefined;
        setPresentedMoment(stage?.kind === "initiative-reset" ? stage : stage ? { kind: "take", stage, animationEndsAt } : undefined);
        setSnapshot(next);
        setLastMessage(Date.now());
      } else if (message.type === "events") {
        const current = knownSnapshot.current;
        if (!current || (typeof message.version === "number" && message.version !== current.version)) return;
        const additions = asArray(message.events)
          .map(normalizePublicEvent)
          .sort((left, right) => (left.sequence ?? Number.MAX_SAFE_INTEGER) - (right.sequence ?? Number.MAX_SAFE_INTEGER))
          .filter((event) => {
            if (event.sequence !== undefined && event.sequence <= eventCursor.current) return false;
            if (seenEventKeys.current.has(event.key)) return false;
            seenEventKeys.current.add(event.key);
            if (event.sequence !== undefined) eventCursor.current = Math.max(eventCursor.current, event.sequence);
            return true;
          });
        const hasIncrease = additions.some((event) => event.type === "LOCK_ODDS_CHANGED" && event.data.trigger === "successful-player-take");
        const outcomes = additions.filter((event) => roomEffects.has(event.type) && !(event.type === "SWAP_COMPLETED" && hasIncrease));
        if (outcomes.length) setEventQueue((queue) => [...queue, ...outcomes].slice(-24));
        setLastMessage(Date.now());
      } else if (message.type === "heartbeat") {
        if (!knownSnapshot.current || Number(message.version) !== knownSnapshot.current.version || Number(message.eventCursor) > knownSnapshot.current.eventCursor) {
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
    if (presentedMoment || currentEvent || !eventQueue.length || snapshot?.roundDivider || snapshot?.archived) return;
    setCurrentEvent(eventQueue[0]);
    setEventQueue((queue) => queue.slice(1));
  }, [presentedMoment, currentEvent, eventQueue, snapshot?.roundDivider, snapshot?.archived]);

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
  const lobby = !result && !snapshot.archived && !snapshot.roundDivider && snapshot.phase.toLowerCase() === "lobby";
  const live = !result && !snapshot.archived && !snapshot.roundDivider && !lobby;
  return (
    <div className={`room-board${lobby ? "" : " room-board--with-rejoin"}${reducedMotion ? " reduce-motion" : ""}`}>
      {!lobby && <BoardTopBar snapshot={snapshot} showPhase={live && presentedMoment?.kind !== "initiative-reset"} />}
      {result ? <BoardResult snapshot={snapshot} />
        : snapshot.archived ? <ArchivedGame presentation />
          : snapshot.roundDivider ? <RoundDivider round={snapshot.roundDivider.nextRound} message={snapshot.roundDivider.message} presentation />
            : lobby ? <BoardLobby snapshot={snapshot} />
              : presentedMoment?.kind === "initiative-reset" ? <InitiativeResetSplash pass={presentedMoment.pass} />
                : <BoardPlay snapshot={snapshot} moment={presentedMoment ?? (currentEvent && { kind: "event", event: currentEvent })} />}
      {!connected && <span className="connection-pill connection-pill--stale" role="status">Showing last known state</span>}
    </div>
  );
}
