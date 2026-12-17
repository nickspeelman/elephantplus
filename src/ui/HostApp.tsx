import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { BoxColor } from "../shared/domain";
import { ApiError, apiRequest, clearCsrf, commandId, downloadJson } from "./api";
import { getRoomTakeStages, type BoardTakeStage } from "./BoardTakeMoment";
import { CloseGameControl } from "./CloseGameControl";
import {
  filterGifts,
  filterPlayers,
  GiftStatusControl,
  PlayerStatusControl,
  type GiftStatusFilter,
  type PlayerStatusFilter,
} from "./DirectoryFilters";
import type { InitiativeResetStage } from "./InitiativeResetSplash";
import { RejoinControl, type RejoinDetails } from "./RejoinControl";
import {
  Busy,
  ConfirmForm,
  GiftRows,
  Notice,
  Panel,
  Person,
  RoundHeading,
  PlayerRows,
  PublicOrder,
  QrJoin,
  RefreshStatus,
  SearchBox,
  Shell,
  useJoinUrl,
} from "./components";
import {
  asArray,
  asRecord,
  compareGiftNames,
  normalizePublicEvent,
  normalizeSnapshot,
  pick,
  playerName,
  publicBoardFromResponse,
  settlementView,
  text,
  tradingOverMessage,
  type GiftView,
  type JsonRecord,
  type NormalizedSnapshot,
} from "./model";
import { ArchivedGame, RoundDivider } from "./RoundDivider";
import { boardRevision, mergePublicBoard, newerPublicBoard, responseBoardRevision, useGameLive, useLiveDrawWeights } from "./liveGame";
import { usePhotoData, useSnapshotWithPhotos, type PhotoData } from "./usePhotos";
import "./host-layout.css";

const LAST_GAME_KEY = "elephant-host-last-game";
const previousGameKey = (gameId: string) => `elephant-host-previous-game-${gameId}`;
const presentationKey = (gameId: string) => `elephant-host-presentation-${gameId}`;
const ROOM_ROLL_DURATION_MS = { roll: 2_000, increase: 2_000 } as const;
type RoomPresentationStage = BoardTakeStage | InitiativeResetStage;

interface RoomPresentation {
  version: number;
  stages: RoomPresentationStage[];
  index: number;
  stageEndsAt?: number;
}

function stageDeadline(stage: RoomPresentationStage | undefined): number | undefined {
  if (stage?.kind === "roll" || stage?.kind === "increase") return Date.now() + ROOM_ROLL_DURATION_MS[stage.kind];
}

function restorePresentation(snapshot: NormalizedSnapshot): RoomPresentation | undefined {
  try {
    const stored = sessionStorage.getItem(presentationKey(snapshot.id));
    const value = stored ? JSON.parse(stored) as RoomPresentation : undefined;
    if (value?.version === snapshot.version && value.stages?.[value.index]) return value;
  } catch { /* The animation is usable without storage. */ }
}

function snapshotFrom(value: unknown): NormalizedSnapshot {
  return normalizeSnapshot(value);
}

function matchesHostSearch(query: string, ...fields: (string | undefined)[]): boolean {
  const term = query.trim().toLocaleLowerCase();
  return !term || fields.some((field) => field?.toLocaleLowerCase().includes(term));
}

function isWrappedGift(gift: GiftView): boolean {
  return gift.holderKind === "wrapped" || /^(?:wrapped|unopened)\b/i.test(gift.state);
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
      <Panel title="New game" subtitle="Create a lobby and share its join link or QR code.">
        <button className="button button--primary button--large" type="button" onClick={create} disabled={busy}>Create a game</button>
      </Panel>
      <Panel title="Resume a game" subtitle="This device remembers your last game ID.">
        <form className="inline-form" onSubmit={resume}>
          <label><span>Game ID</span><input value={resumeId} onChange={(event) => setResumeId(event.target.value)} placeholder="Game ID" /></label>
          <button className="button" disabled={busy || !resumeId.trim()}>Resume</button>
        </form>
      </Panel>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function HostNameEditor({ kind, entries, send }: {
  kind: "player" | "gift";
  entries: ReadonlyArray<{ id: string; name: string }>;
  send: (type: string, payload: JsonRecord) => Promise<void>;
}) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const entry = entries.find((item) => item.id === id);
  const canSave = Boolean(entry && name.trim() && name.trim() !== entry.name);
  if (!entries.length) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || busy) return;
    setBusy(true);
    setSaved(false);
    try {
      const nextName = name.trim();
      await (kind === "player"
        ? send("RENAME_PLAYER", { playerId: id, name: nextName })
        : send("RENAME_GIFT", { giftId: id, name: nextName }));
      setName(nextName);
      setSaved(true);
    } catch { /* The console displays the server error. */ } finally {
      setBusy(false);
    }
  }

  return (
    <details className="host-name-editor">
      <summary>Rename a {kind}</summary>
      <form className="stack-form" onSubmit={submit}>
        <label>
          <span>{kind === "player" ? "Player to rename" : "Gift to rename"}</span>
          <select value={entry?.id ?? ""} disabled={busy} onChange={(event) => {
            const nextId = event.target.value;
            setId(nextId);
            setName(entries.find((item) => item.id === nextId)?.name ?? "");
            setSaved(false);
          }}>
            <option value="">Choose a {kind}</option>
            {entries.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>
          <span>New {kind} name</span>
          <input required maxLength={100} value={name} disabled={busy || !entry} onChange={(event) => {
            setName(event.target.value);
            setSaved(false);
          }} />
        </label>
        <button className="button" type="submit" disabled={!canSave || busy}>{busy ? "Saving…" : "Save name"}</button>
        {saved && <p className="empty-copy" role="status">Name saved.</p>}
      </form>
    </details>
  );
}

function RemovePlayerControl({ snapshot, send }: {
  snapshot: NormalizedSnapshot;
  send: (type: string, payload: JsonRecord) => Promise<void>;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [playerId, setPlayerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = snapshot.players.find((player) => player.id === playerId);
  const wrappedToSetAside = snapshot.phase === "opening" && !selected?.giftId
    ? snapshot.gifts.filter((gift) => gift.holderKind === "wrapped")
      .sort((left, right) => right.name.localeCompare(left.name, undefined, { numeric: true }))[0]
    : undefined;

  function open() {
    setPlayerId("");
    setError("");
    dialog.current?.showModal();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      await send("REMOVE_PLAYER", { playerId: selected.id });
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove the player.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="button button--quiet" type="button" onClick={open}>Remove player</button>
      <dialog className="close-game-dialog" ref={dialog} aria-labelledby={titleId} onCancel={(event) => {
        if (busy) event.preventDefault();
      }}>
        <h2 id={titleId}>Remove a player</h2>
        <p>Their seat will close and they’ll leave the turn order.</p>
        <form className="stack-form" onSubmit={submit}>
          <label>
            <span>Player to remove</span>
            <select required value={selected?.id ?? ""} disabled={busy} onChange={(event) => {
              setPlayerId(event.target.value);
              setError("");
            }}>
              <option value="">Choose a player</option>
              {snapshot.players.map((player) => <option key={player.id} value={player.id}>{player.name}</option>)}
            </select>
          </label>
          {selected?.giftName && <p><strong>{selected.giftName}</strong> will move to the host and be available for Round 3 trades.</p>}
          {selected && wrappedToSetAside && <p>Set aside <strong>{wrappedToSetAside.name}</strong> once the seat is removed.</p>}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="close-game-dialog__actions">
            <button className="button button--quiet" type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
            <button className="button button--primary" type="submit" disabled={!selected || busy}>
              {busy ? "Removing…" : selected ? `Remove ${selected.name}` : "Remove selected player"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

function HostLobby({
  snapshot,
  onCommand,
}: {
  snapshot: NormalizedSnapshot;
  onCommand: (type: string, payload?: JsonRecord) => Promise<void>;
}) {
  const joinUrl = useJoinUrl(snapshot);
  const [boxSetup, setBoxSetup] = useState<{ selected?: BoxColor; saved?: BoxColor }>();
  const [boxSetupBusy, setBoxSetupBusy] = useState(false);
  const [boxSetupError, setBoxSetupError] = useState("");
  const [starting, setStarting] = useState(false);
  const boxSetupDirty = boxSetup?.selected !== boxSetup?.saved;

  async function toggleBoxSetup() {
    if (boxSetup) { setBoxSetup(undefined); return; }
    setBoxSetupError("");
    setBoxSetupBusy(true);
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/box-setup`, { method: "POST", role: "host" });
      const contents = asRecord(asRecord(response).contents);
      const saved = (["red", "blue"] as const).find((color) => contents[color] === "zonk");
      setBoxSetup({ selected: saved, saved });
    } catch (reason) {
      setBoxSetupError(reason instanceof Error ? reason.message : "Could not load the box setup.");
    } finally {
      setBoxSetupBusy(false);
    }
  }

  async function saveBoxAssignment(event: FormEvent) {
    event.preventDefault();
    const selected = boxSetup?.selected;
    if (!selected || !boxSetupDirty || boxSetupBusy || starting) return;
    setBoxSetupBusy(true);
    try {
      await onCommand("SET_BOX_ASSIGNMENT", { zonkColor: selected });
      setBoxSetup({ selected, saved: selected });
    } catch { /* The console displays the server error. */ } finally {
      setBoxSetupBusy(false);
    }
  }

  async function startOpening() {
    setStarting(true);
    try { await onCommand("START_OPENING"); } catch { /* The console displays the server error. */ } finally { setStarting(false); }
  }

  return (
    <div className="lobby-layout">
      <Panel className="host-lobby-join"><QrJoin url={joinUrl} code={snapshot.code} /></Panel>
      <Panel
        className="host-lobby-roster"
        title={`Players (${snapshot.players.length})`}
        actions={<button className="button button--primary" type="button" onClick={startOpening} disabled={starting || boxSetupBusy || boxSetupDirty || !snapshot.boxSetupAssigned || snapshot.players.length < 2}>Freeze roster & start Round 1</button>}
      >
        {!snapshot.boxSetupAssigned && <p className="empty-copy">Assign the Mystery Boxes before starting Round 1.</p>}
        <HostNameEditor kind="player" entries={snapshot.players} send={onCommand} />
        <div className="roster-list">
          {snapshot.players.map((player) => (
            <div key={player.id} className="roster-list__row">
              <Person player={player} />
            </div>
          ))}
          {!snapshot.players.length && <p className="empty-copy">Waiting for the first player to scan the code.</p>}
        </div>
      </Panel>
      <Panel
        className="host-lobby-boxes"
        title="Mystery Box setup"
        subtitle={snapshot.boxSetupAssigned ? "Assignment saved. You can change it before Round 1." : "Choose which color holds the zonk."}
        actions={<button type="button" className="button" onClick={() => void toggleBoxSetup()} disabled={boxSetupBusy || starting} aria-expanded={Boolean(boxSetup)}>
          {boxSetup ? "Hide box setup" : "Open private box setup"}
        </button>}
      >
        {boxSetupError && <Notice tone="error">{boxSetupError}</Notice>}
        {boxSetup && (
          <form className="host-box-form" onSubmit={saveBoxAssignment}>
            <fieldset disabled={boxSetupBusy || starting}>
              <legend>Which box holds the zonk?</legend>
              <div className="host-box-choices">
                {(["red", "blue"] as const).map((color) => (
                  <label key={color}>
                    <input type="radio" name="zonk-box-color" value={color} checked={boxSetup.selected === color} onChange={() => setBoxSetup({ ...boxSetup, selected: color })} />
                    <span>{color === "red" ? "Red box" : "Blue box"}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {boxSetup.selected && (
              <div className="host-box-results">
                <span>Red: {boxSetup.selected === "red" ? "Zonk" : "Good prize"}</span>
                <span>Blue: {boxSetup.selected === "blue" ? "Zonk" : "Good prize"}</span>
              </div>
            )}
            <p className="empty-copy">The other box holds the good prize. Pack or label the physical boxes to match and hide this setup from the room.</p>
            <button className="button button--primary" type="submit" disabled={!boxSetup.selected || !boxSetupDirty || boxSetupBusy || starting}>
              {boxSetupBusy ? "Saving…" : "Save box assignment"}
            </button>
          </form>
        )}
      </Panel>
    </div>
  );
}

function HostActionPanel({ snapshot, send, exportGame, presentation, onPresentationStep }: {
  snapshot: NormalizedSnapshot;
  send: (type: string, payload?: JsonRecord) => Promise<void>;
  exportGame: () => Promise<void>;
  presentation?: RoomPresentation;
  onPresentationStep: (skip?: boolean) => void;
}) {
  const [selected, setSelected] = useState<GiftView>();
  const [targetQuery, setTargetQuery] = useState("");
  const [openingGiftId, setOpeningGiftId] = useState("");
  const [openingGiftName, setOpeningGiftName] = useState("");
  const [busy, setBusy] = useState(false);
  const openingGiftSelect = useRef<HTMLSelectElement>(null);
  const lastOpener = useRef<string | undefined>(undefined);
  const phase = snapshot.phase.toLowerCase();
  const currentStage = presentation?.stages[presentation.index];
  const nextStage = presentation?.stages[presentation.index + 1];
  const rolling = currentStage?.kind === "roll";
  const rollingIncrease = currentStage?.kind === "increase" && presentation?.stageEndsAt !== undefined;
  const splash = currentStage?.kind === "initiative-reset" ? currentStage : undefined;
  const stepLabel = splash ? `Begin pass ${splash.pass}` : nextStage?.kind === "initiative-reset" ? `Show pass ${nextStage.pass}`
    : nextStage?.kind === "increase" ? "Show lock odds change"
      : nextStage?.kind === "odds" ? "Show new odds" : nextStage?.kind === "locked" ? "Show lock" : undefined;
  const animationPrompt = rolling ? `Rolling for a defensive lock on ${currentStage.giftName}…`
    : currentStage?.kind === "roll-result" && nextStage?.kind === "increase" ? "No defensive lock. The swap goes through."
      : currentStage?.kind === "swap-allowed" ? `${currentStage.defenderName} allowed the swap.`
        : currentStage?.kind === "host-trade" ? "Host trade complete. The turn ends here."
          : currentStage?.kind === "increase" ? `Lock odds for ${currentStage.giftName}` : undefined;
  const pending = snapshot.pendingDefense;
  const decisionId = (pending && text(pick(pending, "defenderId", "playerId", "holderId"))) || snapshot.decisionPlayerId;
  const decision = snapshot.players.find((player) => player.id === decisionId);
  const scheduled = snapshot.players.find((player) => player.id === snapshot.scheduledPlayerId);
  const allows = (type: string) => !snapshot.legalActions.length || snapshot.legalActions.includes(type);
  const resumeOnly = snapshot.legalActions.length === 1 && snapshot.legalActions[0] === "RESUME_GAME";
  const callOn = resumeOnly || animationPrompt ? undefined : decision;
  const openerId = phase === "opening" ? callOn?.id : undefined;
  const spokenName = callOn && `${callOn.name} (${callOn.pronouns}), `;
  const prompt = animationPrompt ?? (spokenName && snapshot.prompt.startsWith(spokenName)
      ? `${snapshot.prompt.charAt(spokenName.length).toUpperCase()}${snapshot.prompt.slice(spokenName.length + 1)}`
      : snapshot.prompt);
  const giftsById = new Map(snapshot.gifts.map((gift) => [gift.id, gift]));
  const legalTargets = snapshot.legalTargets.map((target) => ({ ...target, photoUrl: giftsById.get(target.id)?.photoUrl ?? target.photoUrl }));
  const visibleTargets = legalTargets.filter((gift) => matchesHostSearch(targetQuery, gift.name, gift.holderName)).sort(compareGiftNames);
  const hostTargets = visibleTargets.filter((gift) => gift.holderKind === "host");
  const playerTargets = visibleTargets.filter((gift) => gift.holderKind !== "host");
  const selectedHostGift = selected?.holderKind === "host";
  const actingPlayerHasBox = phase === "round3" && decisionId !== undefined
    && snapshot.gifts.some((gift) => gift.isBox && gift.holderId === decisionId);
  const isSwap = phase === "round2" && allows("ROUND_2_SWAP");
  const isTake = phase === "round3" && allows("ROUND_3_TAKE");
  const reveal = snapshot.revealed ? settlementView(snapshot) : undefined;

  useEffect(() => {
    setSelected(undefined);
    setTargetQuery("");
  }, [snapshot.version, snapshot.decisionPlayerId]);
  useEffect(() => {
    if (!openerId || busy || lastOpener.current === openerId) return;
    lastOpener.current = openerId;
    setOpeningGiftId("");
    setOpeningGiftName("");
    openingGiftSelect.current?.focus();
  }, [openerId, busy]);

  async function act(type: string, payload?: JsonRecord) {
    setBusy(true);
    try { await send(type, payload); } catch { /* The console displays the server error. */ } finally { setBusy(false); }
  }

  const openingAvailable = snapshot.gifts.filter(isWrappedGift).sort(compareGiftNames);
  const hostPrizes = snapshot.gifts.filter((gift) => gift.holderSlotId === "host-a" || gift.holderSlotId === "host-b").sort(compareGiftNames);
  return (
    <Panel className="host-action-panel">
      <header className="host-prompt" aria-live="polite" aria-atomic="true">
        <p className="eyebrow">{rolling || pending ? "Defensive lock" : animationPrompt ? "Swap result" : callOn ? "Call on" : "Up next"}</p>
        {callOn && <Person player={callOn} prominent />}
        <h2>{prompt}</h2>
        {phase === "reveal" && <p>{tradingOverMessage}</p>}
        {reveal && (
          <dl className="host-turn-context">
            <div><dt>Red Mystery Box</dt><dd>{reveal.redResult} · {reveal.redHolderName}</dd></div>
            <div><dt>Blue Mystery Box</dt><dd>{reveal.blueResult} · {reveal.blueHolderName}</dd></div>
          </dl>
        )}
        {(phase === "opening" || phase === "round2" || phase === "round3") && (
          <dl className="host-turn-context">
            {scheduled && <div><dt>Current turn</dt><dd>{scheduled.name}</dd></div>}
            {phase === "round3" ? (
              <div><dt>Next draw</dt><dd>{snapshot.players.filter((player) => player.passStatus === "awaiting-draw").length} eligible</dd></div>
            ) : snapshot.nextScheduledPlayerId && (
              <div><dt>Next turn</dt><dd>{playerName(snapshot, snapshot.nextScheduledPlayerId)}</dd></div>
            )}
          </dl>
        )}
      </header>

      <div className="host-answer">
        {rolling ? null : rollingIncrease ? (
          <p className="host-presentation-status" role="status">Rolling the odds increase…</p>
        ) : presentation && stepLabel ? (
          <div className="host-presentation">
            <p className="eyebrow">{splash ? "Room board · Initiative reset" : `Room animation · ${presentation.index + 1} of ${presentation.stages.length}`}</p>
            <div className="decision-buttons">
              <button className="button button--primary button--large" type="button" onClick={() => onPresentationStep()}>{stepLabel}</button>
              {!splash && <button className="button button--quiet" type="button" onClick={() => onPresentationStep(true)}>Skip animation</button>}
            </div>
          </div>
        ) : resumeOnly ? (
          <button className="button button--primary button--large" type="button" onClick={() => act("RESUME_GAME")} disabled={busy}>Resume active clock</button>
        ) : pending ? (
          <div className="decision-buttons">
            <button className="button button--primary button--large" type="button" onClick={() => act("RESOLVE_DEFENSE", { choice: "lock" })} disabled={busy}>Lock</button>
            <button className="button button--large" type="button" onClick={() => act("RESOLVE_DEFENSE", { choice: "allow" })} disabled={busy}>Allow swap</button>
          </div>
        ) : phase.includes("opening") ? (
          <form className="opening-controls" onSubmit={(event) => {
            event.preventDefault();
            if (!busy && openingGiftId && openingGiftName.trim()) {
              void act("CONFIRM_OPENING", { giftId: openingGiftId, revealedName: openingGiftName.trim() });
            }
          }}>
            <label>
              <span>Wrapped gift</span>
              <select ref={openingGiftSelect} required value={openingGiftId} disabled={busy} onChange={(event) => setOpeningGiftId(event.target.value)}>
                <option value="">Choose a wrapped gift</option>
                {openingAvailable.map((gift) => <option key={gift.id} value={gift.id}>{gift.name}</option>)}
              </select>
            </label>
            <label>
              <span>Revealed gift name</span>
              <input required value={openingGiftName} disabled={busy} placeholder="e.g. Brass reading lamp" onChange={(event) => setOpeningGiftName(event.target.value)} />
            </label>
            <button className="button button--primary button--large" disabled={busy || !openingGiftId || !openingGiftName.trim()} type="submit">{busy ? "Saving…" : "Save opening"}</button>
          </form>
        ) : phase === "round3" && allows("DRAW_ROUND_3") ? (
          <button className="button button--primary button--large" type="button" onClick={() => act("DRAW_ROUND_3")} disabled={busy}>Draw next scheduled player</button>
        ) : phase === "round2" || phase === "round3" ? (
          <div className="host-decision-workspace">
            <div className="decision-buttons">
              {isSwap && <button className="button button--primary button--large" type="button" onClick={() => act("ROUND_2_SWAP", { targetGiftId: selected?.id })} disabled={busy || !selected}>Swap</button>}
              {isTake && <button className="button button--primary button--large" type="button" onClick={() => act("ROUND_3_TAKE", { targetGiftId: selected?.id })} disabled={busy || !selected}>{selectedHostGift ? "Trade with host" : "Take"}</button>}
              {phase === "round2" && allows("ROUND_2_PASS") && <button className={`button button--large${isSwap ? "" : " button--primary"}`} type="button" onClick={() => act("ROUND_2_PASS")} disabled={busy}>Pass</button>}
              {phase === "round3" && allows("PASS_AND_LOCK") && <button className="button button--large" type="button" onClick={() => act("PASS_AND_LOCK")} disabled={busy}>Pass and lock</button>}
              {phase === "round3" && allows("PASS_AND_PLAY") && <button className={`button button--large${isTake || allows("PASS_AND_LOCK") ? "" : " button--primary"}`} type="button" onClick={() => act("PASS_AND_PLAY")} disabled={busy}>Pass and play</button>}
            </div>
            {actingPlayerHasBox && <p className="host-targets__hint">A Mystery Box stays in play. Its holder can trade with another player or pass and play.</p>}
            {(isSwap || isTake) && (
              <div className="host-targets">
                <div className="host-targets__header">
                  <h3>{selected ? `Selected: ${selected.name}` : `Choose a gift to ${isSwap ? "swap for" : "take"}`}</h3>
                  {legalTargets.length > 5 && <SearchBox value={targetQuery} onChange={setTargetQuery} placeholder="Find an eligible gift" />}
                </div>
                {hostTargets.length > 0 && (
                  <section className="host-table-targets" aria-label="Host table">
                    <h4>Host table</h4>
                    <p className="host-targets__hint">Trading with the host ends the current turn. An ordinary gift taken from the host gains lock odds and can trigger a take lock. Unlocked gifts keep the turn’s full gains.</p>
                    <GiftRows gifts={hostTargets} phase={snapshot.phase} selectable selected={selected?.id} onSelect={setSelected} />
                  </section>
                )}
                {playerTargets.length > 0 && (
                  <section className="host-player-targets" aria-label="Player gifts">
                    {hostTargets.length > 0 && <h4>Players’ gifts</h4>}
                    <div className="host-scroll host-scroll--targets"><GiftRows gifts={playerTargets} phase={snapshot.phase} selectable selected={selected?.id} onSelect={setSelected} /></div>
                  </section>
                )}
                {!visibleTargets.length && <p className="empty-copy">No eligible gifts match your search.</p>}
              </div>
            )}
          </div>
        ) : phase.includes("reveal") || phase.includes("settlement") ? (
          <div className="decision-buttons">
            {!snapshot.revealed && <button className="button button--primary button--large" type="button" onClick={() => act("REVEAL_BOXES")} disabled={busy}>Reveal Red and Blue</button>}
            {snapshot.revealed && allows("CHOOSE_HOST_PRIZE") && hostPrizes.map((gift) => (
              <button className="button button--large" type="button" key={gift.holderSlotId} onClick={() => act("CHOOSE_HOST_PRIZE", { slotId: gift.holderSlotId })} disabled={busy}>
                Award {gift.name}
              </button>
            ))}
            {snapshot.revealed && allows("RECORD_FALLBACK") && (
              <ConfirmForm label="Fallback prize disposition" placeholder="Record what the host awarded" onSubmit={(disposition) => send("RECORD_FALLBACK", { disposition })} />
            )}
          </div>
        ) : phase.includes("finished") ? (
          <button className="button button--primary button--large" type="button" onClick={() => void exportGame()}>Export game history</button>
        ) : (
          <button className="button button--primary" type="button" onClick={() => act("START_OPENING")} disabled={busy}>Start Round 1</button>
        )}
      </div>
    </Panel>
  );
}

function HostRoundDivider({ snapshot, send }: {
  snapshot: NormalizedSnapshot;
  send: (type: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const divider = snapshot.roundDivider;
  if (!divider) return null;
  const paused = snapshot.legalActions.includes("RESUME_GAME") && !snapshot.legalActions.includes(divider.hostAction);
  const action = paused ? "RESUME_GAME" : divider.hostAction;

  async function begin() {
    setBusy(true);
    try { await send(action); } catch { /* The console displays the server error. */ } finally { setBusy(false); }
  }

  return (
    <RoundDivider round={divider.nextRound} message={divider.message}>
      <button className="button button--primary button--large" type="button" onClick={begin} disabled={busy || !snapshot.legalActions.includes(action)}>
        {paused ? "Resume active clock" : `Begin Round ${divider.nextRound}`}
      </button>
    </RoundDivider>
  );
}

const HOST_TABS = [
  { id: "players", label: "Players" },
  { id: "gifts", label: "Gifts" },
  { id: "order", label: "Turn order" },
  { id: "history", label: "History" },
  { id: "tools", label: "Tools" },
] as const;

type HostTab = typeof HOST_TABS[number]["id"];

function HostGame({
  snapshot,
  send,
  exportGame,
  presentation,
  onPresentationStep,
}: {
  snapshot: NormalizedSnapshot;
  send: (type: string, payload?: JsonRecord) => Promise<void>;
  exportGame: () => Promise<void>;
  presentation?: RoomPresentation;
  onPresentationStep: (skip?: boolean) => void;
}) {
  const tabId = useId();
  const [tab, setTab] = useState<HostTab>("players");
  const tabButtons = useRef<Partial<Record<HostTab, HTMLButtonElement>>>({});
  const [playerQuery, setPlayerQuery] = useState("");
  const [giftQuery, setGiftQuery] = useState("");
  const [giftStatus, setGiftStatus] = useState<GiftStatusFilter>("both");
  const [playerStatus, setPlayerStatus] = useState<PlayerStatusFilter>("both");
  const hasPublicOrder = ["opening", "round2"].includes(snapshot.phase.toLowerCase());
  const canPause = snapshot.legalActions.includes("PAUSE_GAME");
  const tabs = HOST_TABS.filter(({ id }) => (id !== "order" || hasPublicOrder) && (id !== "tools" || canPause));
  const activeTab = tabs.some(({ id }) => id === tab) ? tab : "players";
  const playerResults = filterPlayers(snapshot.players, snapshot.phase, playerStatus)
    .filter((player) => matchesHostSearch(playerQuery, player.name, player.pronouns, player.giftName));
  const giftResults = filterGifts(snapshot.gifts, snapshot.phase, giftStatus)
    .filter((gift) => matchesHostSearch(giftQuery, gift.name, gift.holderName))
    .sort(compareGiftNames);
  const renameableGifts = snapshot.gifts.filter((gift) => !gift.isBox && !isWrappedGift(gift)).sort(compareGiftNames);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = tabs.length;
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft": nextIndex = (index + count - 1) % count; break;
      case "ArrowRight": nextIndex = (index + 1) % count; break;
      case "Home": nextIndex = 0; break;
      case "End": nextIndex = count - 1; break;
      default: return;
    }
    event.preventDefault();
    const nextTab = tabs[nextIndex]!.id;
    tabButtons.current[nextTab]?.focus();
    setTab(nextTab);
  }

  return (
    <div className="host-workspace">
      <HostActionPanel snapshot={snapshot} send={send} exportGame={exportGame} presentation={presentation} onPresentationStep={onPresentationStep} />
      <aside className="host-sidebar" aria-label="Game information">
        <Panel className="host-reference">
          <div className="host-tabs" role="tablist" aria-label="Game information">
            {tabs.map(({ id, label }, index) => (
              <button
                key={id}
                ref={(button) => { if (button) tabButtons.current[id] = button; }}
                className="host-tab"
                type="button"
                role="tab"
                id={`${tabId}-${id}`}
                aria-selected={activeTab === id}
                aria-controls={`${tabId}-${id}-panel`}
                tabIndex={activeTab === id ? 0 : -1}
                onClick={() => setTab(id)}
                onKeyDown={(event) => moveTab(event, index)}
              >{label}</button>
            ))}
          </div>
          <div className="host-tab-panel" role="tabpanel" id={`${tabId}-players-panel`} aria-labelledby={`${tabId}-players`} hidden={activeTab !== "players"}>
            <SearchBox value={playerQuery} onChange={setPlayerQuery} placeholder="Find a player" />
            <PlayerStatusControl phase={snapshot.phase} value={playerStatus} onChange={setPlayerStatus} />
            <HostNameEditor kind="player" entries={snapshot.players} send={send} />
            <div className="host-scroll host-scroll--reference">
              {playerResults.length ? (
                <PlayerRows players={playerResults} drawRoster={snapshot.players} showDrawWeight phase={snapshot.phase} onGiftSelect={(player) => {
                  setGiftQuery(player.giftName ?? "");
                  setGiftStatus("both");
                  setTab("gifts");
                  tabButtons.current.gifts?.focus();
                }} />
              ) : <p className="empty-copy">No players match these filters.</p>}
            </div>
          </div>
          <div className="host-tab-panel" role="tabpanel" id={`${tabId}-gifts-panel`} aria-labelledby={`${tabId}-gifts`} hidden={activeTab !== "gifts"}>
            <SearchBox value={giftQuery} onChange={setGiftQuery} placeholder="Find a gift or holder" />
            <GiftStatusControl value={giftStatus} onChange={setGiftStatus} />
            <HostNameEditor kind="gift" entries={renameableGifts} send={send} />
            <div className="host-scroll host-scroll--reference">
              {giftResults.length ? (
                <GiftRows gifts={giftResults} phase={snapshot.phase} onHolderSelect={(gift) => {
                  setPlayerQuery(gift.holderName);
                  setPlayerStatus("both");
                  setTab("players");
                  tabButtons.current.players?.focus();
                }} />
              ) : <p className="empty-copy">No gifts match these filters.</p>}
            </div>
          </div>
          {hasPublicOrder && (
            <div className="host-tab-panel host-scroll host-scroll--reference" role="tabpanel" id={`${tabId}-order-panel`} aria-labelledby={`${tabId}-order`} tabIndex={0} hidden={activeTab !== "order"}>
              <PublicOrder snapshot={snapshot} />
            </div>
          )}
          <div className="host-tab-panel host-scroll host-scroll--reference" role="tabpanel" id={`${tabId}-history-panel`} aria-labelledby={`${tabId}-history`} tabIndex={0} hidden={activeTab !== "history"}>
            <ol className="event-list">
              {snapshot.recentEvents.slice(-8).reverse().map((event, index) => (
                <li key={text(pick(event, "id", "eventId"), String(index))}>
                  <strong>{text(pick(event, "label", "type"), "Game updated").replace(/_/g, " ").toLowerCase()}</strong>
                  <span>{text(pick(event, "summary", "message"))}</span>
                </li>
              ))}
              {!snapshot.recentEvents.length && <li className="muted">Committed actions will appear here.</li>}
            </ol>
          </div>
          {canPause && (
            <div className="host-tab-panel" role="tabpanel" id={`${tabId}-tools-panel`} aria-labelledby={`${tabId}-tools`} hidden={activeTab !== "tools"}>
              <div className="tool-buttons">
                <button className="button button--quiet" type="button" onClick={() => void send("PAUSE_GAME").catch(() => undefined)}>Pause active clock</button>
              </div>
            </div>
          )}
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
  const [undoing, setUndoing] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastChecked, setLastChecked] = useState<number>();
  const [presentation, setPresentation] = useState<RoomPresentation>();
  const [giftBoardOpen, setGiftBoardOpen] = useState(false);
  const giftBoardOpenRef = useRef(false);
  const presentationRef = useRef<RoomPresentation | undefined>(undefined);
  const channelRef = useRef<BroadcastChannel | undefined>(undefined);
  const sourceRef = useRef<unknown>(undefined);
  const boardSourceRef = useRef<unknown>(undefined);
  const snapshotRef = useRef<NormalizedSnapshot | undefined>(undefined);
  const loadingSnapshot = useRef<{ gameId: string; request: Promise<unknown> } | undefined>(undefined);
  const requestedBoard = useRef<JsonRecord | undefined>(undefined);
  const actionRef = useRef<{ key: string; id: string } | undefined>(undefined);
  const replacementRef = useRef<{ gameId: string; id: string } | undefined>(undefined);
  const gameId = snapshot?.id;
  const previousGameId = gameId ? localStorage.getItem(previousGameKey(gameId)) : null;

  const showGiftBoard = useCallback((open: boolean) => {
    giftBoardOpenRef.current = open;
    setGiftBoardOpen(open);
  }, []);

  const savePresentation = useCallback((id: string, value: RoomPresentation | undefined) => {
    presentationRef.current = value;
    setPresentation(value);
    try {
      if (value) sessionStorage.setItem(presentationKey(id), JSON.stringify(value));
      else sessionStorage.removeItem(presentationKey(id));
    } catch { /* Keep the current animation in memory. */ }
  }, []);

  const accept = useCallback((value: unknown, clearPresentation = false) => {
    const next = snapshotFrom(value);
    const previous = snapshotRef.current;
    const revision = responseBoardRevision(value);
    const previousRevision = responseBoardRevision(sourceRef.current);
    if (previous?.id === next.id && (
      (previous.archived && !next.archived) || next.version < previous.version || next.poolRevision < previous.poolRevision
      || (revision !== undefined && previousRevision !== undefined && revision < previousRevision)
    )) return;
    if (previous?.id !== next.id || previous.version !== next.version || next.archived !== previous.archived) {
      showGiftBoard(false);
      const events = asArray(pick(asRecord(value), "publicEvents", "events")).map(normalizePublicEvent);
      const stages: RoomPresentationStage[] = getRoomTakeStages(next, events);
      if (next.phase === "round3" && previous?.id === next.id && previous.round3Cycle
        && next.round3Cycle && next.round3Cycle > previous.round3Cycle) {
        stages.push({ kind: "initiative-reset", key: `pass:${next.round3Cycle}`, pass: next.round3Cycle });
      }
      const current = clearPresentation ? undefined : stages.length ? {
        version: next.version,
        stages,
        index: 0,
        stageEndsAt: stageDeadline(stages[0]),
      } : restorePresentation(next);
      savePresentation(next.id, next.archived ? undefined : current);
    }
    snapshotRef.current = next;
    setSource(value);
    sourceRef.current = value;
    setSnapshot(next);
    setLastChecked(Date.now());
    setAuthenticated(true);
    if (next.id) localStorage.setItem(LAST_GAME_KEY, next.id);
  }, [savePresentation, showGiftBoard]);

  const advancePresentation = useCallback((skip = false) => {
    const current = presentationRef.current;
    const game = snapshotRef.current;
    if (!current || !game) return;
    const index = skip ? current.stages.findIndex((stage, position) => position > current.index && stage.kind === "initiative-reset") : current.index + 1;
    savePresentation(game.id, index < 0 || index >= current.stages.length ? undefined : {
      ...current,
      index,
      stageEndsAt: stageDeadline(current.stages[index]),
    });
  }, [savePresentation]);

  useEffect(() => {
    if (!presentation) return;
    const stage = presentation.stages[presentation.index];
    if (stage?.kind !== "roll" && (stage?.kind !== "increase" || presentation.stageEndsAt === undefined)) return;
    const remaining = presentation.stageEndsAt === undefined ? ROOM_ROLL_DURATION_MS[stage.kind] : presentation.stageEndsAt - Date.now();
    const timer = window.setTimeout(() => {
      const game = snapshotRef.current;
      if (presentationRef.current !== presentation || !game) return;
      if (stage.kind === "roll") advancePresentation();
      else savePresentation(game.id, { ...presentation, stageEndsAt: undefined });
    }, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [presentation, advancePresentation, savePresentation]);

  const load = useCallback(async (id: string) => {
    if (loadingSnapshot.current?.gameId === id) return loadingSnapshot.current.request;
    const requestedFrom = snapshotRef.current?.id;
    if (requestedFrom && requestedFrom !== id) return;
    setRefreshing(true);
    const request = apiRequest(`/api/host/games/${encodeURIComponent(id)}/snapshot`, { role: "host" })
      .then((response) => {
        if (snapshotRef.current?.id === requestedFrom) accept(response);
        return sourceRef.current;
      }).finally(() => {
        if (loadingSnapshot.current?.request === request) {
          loadingSnapshot.current = undefined;
          setRefreshing(false);
        }
      });
    loadingSnapshot.current = { gameId: id, request };
    return request;
  }, [accept]);

  const refreshPublic = useCallback(() => gameId ? load(gameId) : Promise.resolve(), [gameId, load]);
  const livePath = gameId && authenticated && !snapshot?.archived ? `/api/host/games/${encodeURIComponent(gameId)}/live` : undefined;
  const live = useGameLive({ path: livePath, source, refresh: refreshPublic, fetchOnStart: false, visibleOnly: false });
  const liveBoard = newerPublicBoard(source, live.frame);
  const mergeableBoard = liveBoard && !liveBoard.archived && liveBoard.version === snapshot?.version ? liveBoard : undefined;
  const boardSource = useMemo(() => mergeableBoard ? mergePublicBoard(source, mergeableBoard) : source, [source, mergeableBoard]);
  const currentSnapshot = useMemo(() => mergeableBoard ? snapshotFrom(boardSource) : snapshot, [snapshot, boardSource, mergeableBoard]);
  const photoData = usePhotoData(currentSnapshot, "host");
  const photoDataRef = useRef<PhotoData>({});
  const withPhotos = useSnapshotWithPhotos(currentSnapshot, photoData);
  const displaySnapshot = useLiveDrawWeights(withPhotos, live.frame);
  const boardPhotoData = useMemo(() => {
    const keys = new Set([
      ...(currentSnapshot?.players ?? []).map((player) => `player:${player.id}`),
      ...(currentSnapshot?.gifts ?? []).map((gift) => `gift:${gift.id}`),
    ]);
    return Object.fromEntries(Object.entries(photoData).filter(([key]) => keys.has(key)));
  }, [currentSnapshot, photoData]);

  useEffect(() => { photoDataRef.current = boardPhotoData; boardSourceRef.current = boardSource; }, [boardPhotoData, boardSource]);

  useEffect(() => {
    if (!liveBoard || liveBoard === mergeableBoard || sending || requestedBoard.current === liveBoard) return;
    requestedBoard.current = liveBoard;
    const revision = boardRevision(liveBoard) ?? 0;
    const pending = loadingSnapshot.current?.request;
    void (async () => {
      await pending?.catch(() => undefined);
      if (snapshotRef.current?.id === gameId && (responseBoardRevision(sourceRef.current) ?? -1) < revision) {
        await refreshPublic().catch(() => undefined);
      }
    })();
  }, [liveBoard, mergeableBoard, sending, refreshPublic, gameId]);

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
      if (snapshotRef.current?.id !== gameId) return;
      const message = asRecord(event.data);
      if (message.type === "request-snapshot") {
        channel.postMessage({
          type: "snapshot",
          gameId,
          replacement: true,
          snapshot: { ...asRecord(publicBoardFromResponse(boardSourceRef.current)), photoData: photoDataRef.current },
          giftBoardOpen: giftBoardOpenRef.current,
          takeStage: presentationRef.current?.stages[presentationRef.current.index],
          takeStageEndsAt: presentationRef.current?.stageEndsAt,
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
      snapshot: { ...asRecord(publicBoardFromResponse(boardSource)), photoData: boardPhotoData },
      giftBoardOpen,
      takeStage: presentation?.stages[presentation.index],
      takeStageEndsAt: presentation?.stageEndsAt,
    });
    const root = asRecord(source);
    const publicEvents = asArray(pick(root, "publicEvents", "events"));
    if (publicEvents.length) channelRef.current.postMessage({ type: "events", gameId, version: snapshot?.version, events: publicEvents });
  }, [gameId, source, boardSource, snapshot?.version, snapshot?.poolRevision, boardPhotoData, presentation, giftBoardOpen]);

  async function send(type: string, payload: JsonRecord = {}) {
    if (!snapshot?.id) return;
    setError("");
    const key = JSON.stringify([snapshot.id, snapshot.version, type, payload]);
    if (actionRef.current?.key !== key) actionRef.current = { key, id: commandId() };
    const attempt = actionRef.current;
    setSending(true);
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/commands`, {
        method: "POST",
        role: "host",
        body: { commandId: attempt.id, expectedGameVersion: snapshot.version, type, payload },
      });
      if (actionRef.current === attempt) actionRef.current = undefined;
      if (snapshotRef.current?.id === snapshot.id) accept(response, type === "UNDO_LAST_HOST_ACTION");
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500 && actionRef.current === attempt) actionRef.current = undefined;
      if (snapshotRef.current?.id === snapshot.id) {
        if (reason instanceof ApiError && reason.status === 409) await load(snapshot.id).catch(() => undefined);
        if (snapshotRef.current?.id === snapshot.id) setError(reason instanceof Error ? reason.message : "The action could not be recorded.");
      }
      throw reason;
    } finally { setSending(false); }
  }

  async function closeAndOpenNewGame(confirmation: string) {
    const currentGame = snapshotRef.current;
    if (!currentGame?.id) throw new Error("Choose a game first.");
    const currentGameId = currentGame.id;
    if (replacementRef.current?.gameId !== currentGameId) replacementRef.current = { gameId: currentGameId, id: commandId() };
    const path = currentGame.archived ? "/api/host/games" : `/api/host/games/${encodeURIComponent(currentGameId)}/close-and-new`;
    const result = await apiRequest(path, {
      method: "POST",
      role: "host",
      body: { commandId: replacementRef.current.id, confirmation },
    });
    const next = snapshotFrom(result);
    if (!next.id || next.id === currentGameId || next.phase !== "lobby") throw new Error("The new lobby could not be confirmed. Try again.");
    if (snapshotRef.current?.id !== currentGameId) return;

    localStorage.setItem(previousGameKey(next.id), currentGameId);
    channelRef.current?.postMessage({
      type: "game-replaced",
      gameId: currentGameId,
      nextGameId: next.id,
      snapshot: publicBoardFromResponse(result),
    });
    replacementRef.current = undefined;
    actionRef.current = undefined;
    savePresentation(currentGameId, undefined);
    setError("");
    accept(result);
  }

  async function recovery(playerId: string): Promise<RejoinDetails> {
    if (!snapshot?.id) throw new Error("No active game.");
    const response = await apiRequest(`/api/host/games/${encodeURIComponent(snapshot.id)}/players/${encodeURIComponent(playerId)}/recovery-links`, {
      method: "POST",
      role: "host",
      body: { commandId: commandId() },
    });
    const record = asRecord(response);
    const url = text(pick(record, "recoveryUrl", "url"));
    if (!url) throw new Error("The server did not return a rejoin link.");
    return { url, code: text(pick(record, "recoveryCode")) || undefined };
  }

  async function exportGame(id = snapshot?.id) {
    if (!id) return;
    setError("");
    try {
      const response = await apiRequest(`/api/host/games/${encodeURIComponent(id)}/export`, { role: "host" });
      const code = text(asRecord(asRecord(response).game).code, id);
      downloadJson(`elephant-plus-${code}.json`, response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not export the game history.");
    }
  }

  async function signOut() {
    const game = snapshotRef.current?.id;
    const path = game ? `/api/host/logout?game=${encodeURIComponent(game)}` : "/api/host/logout";
    try { await apiRequest(path, { method: "POST", role: "host", body: {} }); } finally {
      clearCsrf("host");
      setAuthenticated(false);
      setSnapshot(undefined);
      setSource(undefined);
      if (snapshotRef.current) savePresentation(snapshotRef.current.id, undefined);
      snapshotRef.current = undefined;
      sourceRef.current = undefined;
      actionRef.current = undefined;
      replacementRef.current = undefined;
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
  const removalAvailable = snapshot && !snapshot.archived && !snapshot.legalActions.includes("RESUME_GAME") && (
    ((snapshot.phase === "lobby" || snapshot.phase === "round3") && snapshot.players.length > 0)
    || ((snapshot.phase === "opening" || snapshot.phase === "round2") && snapshot.players.length > 1)
  );
  const hostState = asRecord(pick(snapshot?.raw ?? {}, "host", "console"));
  const undoAvailable = hostState.canUndo === true;
  const undoLabel = text(hostState.undoLabel);

  async function undoLastAction() {
    if (undoing || !undoAvailable) return;
    setUndoing(true);
    try {
      await send("UNDO_LAST_HOST_ACTION");
    } catch { /* The console displays the server error. */ } finally {
      setUndoing(false);
    }
  }

  return (
    <div className="host-view">
      <Shell
        wide
        eyebrow="Host console"
        actions={(
          <>
            {snapshot && live.status && <RefreshStatus liveStatus={live.status} lastChecked={Math.max(lastChecked ?? 0, live.lastSync ?? 0) || undefined}
              onRefresh={() => void refreshPublic().catch(() => undefined)} refreshing={refreshing} />}
            {snapshot && <button className="button button--quiet" type="button" onClick={() => window.open(boardUrl, "elephant-room-board")}>Open room board</button>}
            {snapshot && !snapshot.archived && !snapshot.roundDivider && !presentation && ["opening", "round2", "round3"].includes(snapshot.phase) && (
              <button className="button button--quiet" type="button" onClick={() => showGiftBoard(!giftBoardOpen)}>
                {giftBoardOpen ? "Close gift board" : "Open gift board"}
              </button>
            )}
            {snapshot && !snapshot.archived && snapshot.players.length > 0 && <RejoinControl key={`rejoin-${snapshot.id}`} players={snapshot.players} issue={recovery} />}
            {removalAvailable && <RemovePlayerControl key={snapshot.id} snapshot={snapshot} send={send} />}
            {snapshot && !snapshot.archived && (
              <button className="button button--quiet" type="button" onClick={() => void undoLastAction()} disabled={undoing || !undoAvailable}
                title={undoAvailable ? (undoLabel ? `Undo ${undoLabel}` : undefined) : "No game action to undo"}>
                {undoing ? "Undoing…" : "Undo last action"}
              </button>
            )}
            {snapshot && <CloseGameControl onConfirm={closeAndOpenNewGame} />}
            <button className="text-button" type="button" onClick={signOut}>Sign out</button>
          </>
        )}
      >
        {displaySnapshot && !displaySnapshot.roundDivider && !displaySnapshot.archived && <RoundHeading phase={displaySnapshot.phase} />}
        {error && <Notice tone="error">{error}</Notice>}
        {!displaySnapshot ? <GameChooser onGame={accept} /> : displaySnapshot.archived ? (
          <>
            <ArchivedGame />
            <button className="button button--primary" type="button" onClick={() => void exportGame()}>Export game history</button>
          </>
        ) : displaySnapshot.roundDivider ? <HostRoundDivider snapshot={displaySnapshot} send={send} /> : displaySnapshot.phase.toLowerCase() === "lobby" ? (
          <>
            {previousGameId && <button className="text-button host-previous-game" type="button" onClick={() => void exportGame(previousGameId)}>Export previous game history</button>}
            <HostLobby key={displaySnapshot.id} snapshot={displaySnapshot} onCommand={send} />
          </>
        ) : <HostGame key={displaySnapshot.id} snapshot={displaySnapshot} send={send} exportGame={exportGame} presentation={presentation} onPresentationStep={advancePresentation} />}
      </Shell>
    </div>
  );
}
