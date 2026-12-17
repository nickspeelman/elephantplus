import { useEffect, useMemo, useRef, useState } from "react";
import { BoardTakeMoment, type BoardTakeStage } from "./BoardTakeMoment";
import { filterGifts, filterPlayers, giftIsAvailable, GiftStatusControl, PlayerStatusControl, type GiftStatusFilter, type PlayerStatusFilter } from "./DirectoryFilters";
import { GiftBoard } from "./GiftBoard";
import { InitiativeResetSplash, type InitiativeResetStage } from "./InitiativeResetSplash";
import { useLiveDrawWeights, type BoardFrame } from "./liveGame";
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
  tradingOverMessage,
  lockCooldownNote,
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
    HOST_ACTION_UNDONE: "Host undid the last action",
  };
  return labels[type] ?? type.replace(/_/g, " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
}

const roomEffects = new Set([
  "GIFT_REVEALED", "ROUND_2_SWAP_COMPLETED", "SHIELD_MOVED", "SWAP_COMPLETED", "POOL_CLOSED", "HOST_ACTION_UNDONE",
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
      <p className="board-live__cue-note board-result__note">{tradingOverMessage}</p>
      <p className="board-result__survey">
        Please complete the optional survey in ELEPHANT+ on your phone.
      </p>
      <div className="box-reveal-grid">
        <article aria-label="Red Mystery Box">
          <span>Red Mystery Box</span><strong>{result.redResult}</strong>
          <p className="board-box-holder"><span>Held by</span> <b>{result.redHolderName}</b></p>
        </article>
        <article aria-label="Blue Mystery Box">
          <span>Blue Mystery Box</span><strong>{result.blueResult}</strong>
          <p className="board-box-holder"><span>Held by</span> <b>{result.blueHolderName}</b></p>
        </article>
      </div>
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

function BoardTopBar({ snapshot, showPhase, directoryOpen, toggleDirectory }: {
  snapshot: NormalizedSnapshot;
  showPhase: boolean;
  directoryOpen: boolean;
  toggleDirectory?: () => void;
}) {
  const joinUrl = useJoinUrl(snapshot);
  return (
    <header className="board-topbar">
      {showPhase && <p className="board-live__phase">{boardPhases[snapshot.phase.toLowerCase()] ?? snapshot.phase}</p>}
      {toggleDirectory && (
        <button className="button button--quiet board-directory-toggle" type="button" onClick={toggleDirectory}>
          {directoryOpen ? "Back to live" : "Browse gifts and players"}
        </button>
      )}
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

function BoardDirectory({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const [tab, setTab] = useState<"gifts" | "players">("gifts");
  const [giftFilter, setGiftFilter] = useState<GiftStatusFilter>("both");
  const [playerFilter, setPlayerFilter] = useState<PlayerStatusFilter>("both");
  const phase = snapshot.phase.toLowerCase();
  const actor = phase === "opening" ? snapshot.openingCalledPlayerId : snapshot.decisionPlayerId;
  const gifts = filterGifts(snapshot.gifts, phase, giftFilter);
  const players = filterPlayers(snapshot.players, phase, playerFilter);
  const showGifts = tab === "gifts";
  return (
    <main className="board-directory" aria-label="Room directory">
      <div className="board-directory__tools">
        <div className="segmented" role="group" aria-label="Directory view">
          <button type="button" className={showGifts ? "is-active" : ""} aria-pressed={showGifts} onClick={() => setTab("gifts")}>Gifts</button>
          <button type="button" className={showGifts ? "" : "is-active"} aria-pressed={!showGifts} onClick={() => setTab("players")}>Players</button>
        </div>
        {showGifts ? <GiftStatusControl value={giftFilter} onChange={setGiftFilter} />
          : <PlayerStatusControl phase={phase} value={playerFilter} onChange={setPlayerFilter} />}
        <div className="board-directory__turn">
          {snapshot.scheduledPlayerId && <span>Current turn <strong>{playerName(snapshot, snapshot.scheduledPlayerId)}</strong></span>}
          {actor && <span>Acting now <strong>{playerName(snapshot, actor)}</strong></span>}
        </div>
      </div>
      {showGifts ? (
        gifts.length ? <ul className="board-directory__list" aria-label="Gifts" role="list">
          {gifts.map((gift) => {
            const unopened = gift.holderKind === "wrapped";
            const available = giftIsAvailable(gift, phase);
            const status = phase === "opening" ? (unopened ? "Unopened" : "Opened") : (available ? "Available" : "Unavailable");
            return (
              <li key={gift.id}>
                <div><strong>{gift.name}</strong>{!unopened && <span>{gift.holderName}</span>}</div>
                <span className={`status-chip status-chip--${available ? "available" : "unavailable"}`}>
                  {status}
                  {/shield/i.test(gift.state) && <span role="img" aria-label="Shielded">🛡️</span>}
                </span>
              </li>
            );
          })}
        </ul> : <p className="board-initiative__empty">No gifts match this filter.</p>
      ) : (
        players.length ? <ul className="board-directory__list" aria-label="Players" role="list">
          {players.map((player) => (
            <li key={player.id} className={player.status === "locked" ? "board-directory__player--locked" : undefined}>
              <div><strong>{player.name}</strong><span>{player.giftName ?? "No gift yet"}</span></div>
              {phase === "round3" && <span className="status-chip">{player.status === "locked" ? "Locked" : "Still trading"}</span>}
            </li>
          ))}
        </ul> : <p className="board-initiative__empty">No players match this filter.</p>
      )}
    </main>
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

function BoardPlay({ snapshot, moment, giftBoardOpen }: { snapshot: NormalizedSnapshot; moment?: BoardMoment; giftBoardOpen: boolean }) {
  const phase = snapshot.phase.toLowerCase();
  const activeId = phase === "opening" ? snapshot.openingCalledPlayerId : snapshot.decisionPlayerId;
  const active = snapshot.players.find((player) => player.id === activeId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const paused = snapshot.raw.paused === true;
  const takeStage = moment?.kind === "take" ? moment.stage.kind : undefined;
  const showingSwapOutcome = takeStage === "roll" || takeStage === "roll-result" || takeStage === "swap-allowed" || takeStage === "host-trade" || takeStage === "increase";
  const person = paused || showingSwapOutcome ? undefined : active ?? scheduled;
  const heldGiftName = person && (snapshot.gifts.find((gift) => gift.id === person.giftId)?.name ?? person.giftName);
  const personLabel = active ? "Acting now" : "Up next";
  const idleCue = paused ? "Game paused" : boardIdleCues[phase] ?? "Waiting for the next player";
  const trading = snapshot.players.filter((player) => player.status === "trading");
  const awaitingDraw = trading.filter((player) => (player.drawStatus ?? player.passStatus) === "awaiting-draw");
  const shieldGiftId = phase === "round2" ? text(asRecord(snapshot.raw.round2).shieldGiftId) : undefined;
  const shield = shieldGiftId ? snapshot.gifts.find((gift) => gift.id === shieldGiftId) : undefined;
  const shieldMove = moment?.kind === "event" && moment.event.type === "SHIELD_MOVED";
  const shieldLabel = shieldMove && moment.event.data.toGiftId === shieldGiftId ? "Shield moved to" : "Shield with";

  return (
    <main className="board-live">
      <div className="board-live__main" inert={giftBoardOpen} aria-hidden={giftBoardOpen || undefined}>
        <div className="board-live__call">
          <section aria-label={person ? personLabel : undefined} aria-live="polite" aria-atomic="true">
            {person ? (
              <>
                <p className="board-live__label">{personLabel}</p>
                <div className="board-live__person">
                  <Avatar player={person} large />
                  <div className="board-live__identity">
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
            ) : !showingSwapOutcome && (
              <>
                <h1 className="board-live__cue">{idleCue}</h1>
                {phase === "round3" && !paused && <p className="board-live__cue-note">{lockCooldownNote}</p>}
                {phase === "reveal" && <p className="board-live__cue-note">{tradingOverMessage}</p>}
              </>
            )}
            {scheduled && <p className="board-live__scheduled">Current turn <strong>{scheduled.name}</strong></p>}
          </section>
          {moment?.kind === "take" && <BoardTakeMoment key={moment.stage.key} stage={moment.stage} animationEndsAt={moment.animationEndsAt} />}
        </div>
        {phase === "round3"
          ? <BoardDraw tradingCount={trading.length} awaitingDraw={awaitingDraw} />
          : (phase === "opening" || phase === "round2") && snapshot.order.length > 0 && <BoardTurnOrder snapshot={snapshot} shieldHolderId={shield?.holderId} />}
      </div>
      {(phase === "round2" || moment?.kind === "event") && (
        <div className="board-live__footer" inert={giftBoardOpen} aria-hidden={giftBoardOpen || undefined}>
          {phase === "round2" && (
            <div className="board-live__shield" role="status" aria-atomic="true">
              {shield && <><span aria-hidden="true">🛡️</span><span>{shieldLabel} <strong>{shield.holderName}</strong> · {shield.name}</span></>}
            </div>
          )}
          {moment?.kind === "event" && !shieldMove && <BoardOutcome key={moment.event.key} snapshot={snapshot} event={moment.event} />}
        </div>
      )}
      {giftBoardOpen && <GiftBoard snapshot={snapshot} />}
    </main>
  );
}

export default function BoardApp() {
  const [gameId, setGameId] = useState(() => gameFromSearch());
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [giftBoardOpen, setGiftBoardOpen] = useState(false);
  const [publicSnapshot, setSnapshot] = useState<NormalizedSnapshot>();
  const [weightFrame, setWeightFrame] = useState<BoardFrame>();
  const snapshot = useLiveDrawWeights(publicSnapshot, weightFrame);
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
    function showSnapshot(next: NormalizedSnapshot) {
      const board = next.raw;
      const receivedAt = performance.now();
      setWeightFrame((previous) => previous && previous.board.gameId === board.gameId
        && previous.board.asOf === board.asOf && previous.board.version === board.version
        ? previous : { board, receivedAt });
      setSnapshot(next);
    }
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
        setDirectoryOpen(false);
        setGiftBoardOpen(false);
        setCurrentEvent(undefined);
        setEventQueue([]);
        setPresentedMoment(undefined);
        showSnapshot(next);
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
          setDirectoryOpen(false);
          setCurrentEvent(undefined);
          setEventQueue([]);
        }
        promptKey.current = nextPromptKey;
        setGiftBoardOpen(message.giftBoardOpen === true);
        if (message.giftBoardOpen === true) setDirectoryOpen(false);
        const stage = message.takeStage as BoardTakeStage | InitiativeResetStage | null | undefined;
        if (stage) setDirectoryOpen(false);
        const animationEndsAt = typeof message.takeStageEndsAt === "number" ? message.takeStageEndsAt : undefined;
        setPresentedMoment(stage?.kind === "initiative-reset" ? stage : stage ? { kind: "take", stage, animationEndsAt } : undefined);
        showSnapshot(next);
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
        const hasIncrease = additions.some((event) => event.type === "LOCK_ODDS_CHANGED" &&
          (event.data.trigger === "successful-player-take" || event.data.trigger === "successful-host-take"));
        const outcomes = additions.filter((event) => roomEffects.has(event.type) && !(event.type === "SWAP_COMPLETED" && hasIncrease));
        if (outcomes.length) {
          setDirectoryOpen(false);
          setEventQueue((queue) => [...queue, ...outcomes].slice(-24));
        }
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
  const canBrowse = live && !giftBoardOpen && !presentedMoment && !currentEvent && !eventQueue.length && ["opening", "round2", "round3"].includes(snapshot.phase.toLowerCase());
  return (
    <div className={`room-board${lobby ? "" : " room-board--with-rejoin"}${reducedMotion ? " reduce-motion" : ""}`}>
      {!lobby && <BoardTopBar snapshot={snapshot} showPhase={live && presentedMoment?.kind !== "initiative-reset"} directoryOpen={directoryOpen}
        toggleDirectory={canBrowse ? () => setDirectoryOpen((open) => !open) : undefined} />}
      {result ? <BoardResult snapshot={snapshot} />
        : snapshot.archived ? <ArchivedGame presentation />
          : snapshot.roundDivider ? <RoundDivider round={snapshot.roundDivider.nextRound} message={snapshot.roundDivider.message} presentation />
            : lobby ? <BoardLobby snapshot={snapshot} />
              : presentedMoment?.kind === "initiative-reset" ? <InitiativeResetSplash pass={presentedMoment.pass} />
                : canBrowse && directoryOpen ? <BoardDirectory snapshot={snapshot} />
                  : <BoardPlay snapshot={snapshot} moment={presentedMoment ?? (currentEvent && { kind: "event", event: currentEvent })} giftBoardOpen={giftBoardOpen && !presentedMoment} />}
      {!connected && <span className="connection-pill connection-pill--stale" role="status">Showing last known state</span>}
    </div>
  );
}
