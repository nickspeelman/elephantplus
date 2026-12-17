import { useEffect, useState } from "react";
import { text, type NormalizedSnapshot, type PublicEventView } from "./model";
import "./board-take-moment.css";

interface TakeStageBase {
  key: string;
  giftName: string;
}

interface IncreaseRange {
  min: number;
  max: number;
}

export type BoardTakeStage = TakeStageBase & (
  | { kind: "roll"; oddsPercent: number }
  | { kind: "roll-result" }
  | { kind: "offer"; defenderName: string }
  | { kind: "swap-allowed"; defenderName: string }
  | { kind: "host-trade" }
  | { kind: "increase"; beforePercent: number; afterPercent: number; increasePoints?: number; increaseRange?: IncreaseRange }
  | { kind: "odds"; afterPercent: number }
  | { kind: "locked"; cause: "take" | "defensive" | "cycle" | "pass"; holderName: string }
);

type TakeIncreaseStage = Extract<BoardTakeStage, { kind: "increase" }>;

const lockTitles = {
  take: "Take lock",
  defensive: "Defensive lock",
  cycle: "Cycle lock",
  pass: "Pass and lock",
} as const;

export function getRoomTakeStages(snapshot: NormalizedSnapshot, events: readonly PublicEventView[]): BoardTakeStage[] {
  const stages: BoardTakeStage[] = [];
  const names = new Map(snapshot.players.map(player => [player.id, player.name]));
  const gifts = new Map(snapshot.gifts.map(gift => [gift.id, gift]));
  for (const event of events) {
    const giftId = event.giftId || text(event.data.giftId) || text(event.data.targetGiftId);
    const gift = gifts.get(giftId);
    if (!giftId || gift?.isBox) continue;
    const giftName = gift?.name ?? "Gift";
    const { key, data } = event;
    switch (event.type) {
      case "DEFENSE_ROLLED": {
        if (typeof data.hit !== "boolean" || typeof data.probability !== "number" || !Number.isFinite(data.probability)) break;
        stages.push({ kind: "roll", key, giftName, oddsPercent: data.probability * 100 });
        if (!data.hit) {
          stages.push({ kind: "roll-result", key: `${key}:result`, giftName });
        }
        break;
      }
      case "DEFENSIVE_DECISION_OFFERED":
        stages.push({ kind: "offer", key, giftName, defenderName: names.get(text(data.defenderId)) ?? "The holder" });
        break;
      case "DEFENSIVE_DECISION_RESOLVED":
        if (data.choice === "allow") {
          stages.push({ kind: "swap-allowed", key, giftName, defenderName: names.get(text(data.defenderId)) ?? "The holder" });
        }
        break;
      case "LOCK_ODDS_CHANGED": {
        const hostTrade = data.trigger === "successful-host-take";
        if ((data.trigger === "successful-player-take" || hostTrade) && event.beforeOdds !== undefined && event.afterOdds !== undefined) {
          if (hostTrade) stages.push({ kind: "host-trade", key: `${key}:trade`, giftName });
          const increasePoints = typeof data.increase === "number" && Number.isFinite(data.increase)
            ? data.increase : undefined;
          const increase = increasePoints ?? event.afterOdds - event.beforeOdds;
          const sample = data.sample;
          const scale = typeof sample === "number" && sample >= 0 && sample < 1 ? increase / (0.5 + sample) : 0;
          const max = 1.5 * scale;
          stages.push({
            kind: "increase",
            key,
            giftName,
            beforePercent: event.beforeOdds,
            afterPercent: event.afterOdds,
            ...(increasePoints !== undefined && { increasePoints }),
            ...(scale > 0 && Number.isFinite(max) && { increaseRange: { min: 0.5 * scale, max } }),
          });
          stages.push({ kind: "odds", key: `${key}:result`, giftName, afterPercent: event.afterOdds });
        }
        break;
      }
      case "GIFT_LOCKED": {
        const cause = data.cause;
        if (cause === "take" || cause === "defensive" || cause === "cycle" || cause === "pass") {
          stages.push({ kind: "locked", key, giftName, cause, holderName: names.get(text(data.playerId)) ?? "The holder" });
        }
        break;
      }
    }
  }
  return stages;
}

function displayPercent(value: number): string {
  return Math.min(100, Math.max(0, value)).toFixed(1) + "%";
}

const oddsFrameMs = 100;
const previewFractions = [0.15, 0.79, 0.34, 0.92, 0.52, 0.07, 0.65, 0.41, 0.87, 0.24];

function displayedPreview(range: IncreaseRange, now: number, committedPoints: number): string | undefined {
  const first = Math.ceil(range.min * 10);
  const last = Math.floor(range.max * 10);
  if (first >= last) return undefined;
  const frame = Math.floor(now / oddsFrameMs) % previewFractions.length;
  let preview = first + Math.floor(previewFractions[frame]! * (last - first + 1));
  if ((preview / 10).toFixed(1) === committedPoints.toFixed(1)) {
    preview += preview === last ? -1 : 1;
  }
  return (preview / 10).toFixed(1);
}

function IncreaseCopy({ stage, animationEndsAt }: { stage: TakeIncreaseStage; animationEndsAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  const range = stage.increaseRange;
  const deadline = typeof animationEndsAt === "number" && Number.isFinite(animationEndsAt) ? animationEndsAt : undefined;
  useEffect(() => {
    if (deadline === undefined) return;
    const current = Date.now();
    setNow(current);
    if (current >= deadline) return;
    const cycle = window.setInterval(() => setNow(Date.now()), oddsFrameMs);
    const settle = window.setTimeout(() => {
      window.clearInterval(cycle);
      setNow(Math.max(deadline, Date.now()));
    }, deadline - current);
    return () => {
      window.clearInterval(cycle);
      window.clearTimeout(settle);
    };
  }, [deadline]);

  const rolling = deadline !== undefined && now < deadline;
  const increase = stage.increasePoints ?? stage.afterPercent - stage.beforePercent;
  const preview = rolling && range ? displayedPreview(range, now, increase) : undefined;
  return (
    <>
      <p className="board-take__gift">{stage.giftName}</p>
      <div className="board-take__numbers">
        <strong className="board-take__title">{rolling ? "Rolling the odds increase" : "Lock odds"}</strong>
        {rolling ? (
          <span className="board-take__increase board-take__increase-preview" aria-hidden="true" data-room-odds-roll="rolling">
            {preview === undefined
              ? <span className="board-take__increase-pulse"><span /><span /><span /></span>
              : <>+{preview} percentage points</>}
          </span>
        ) : (
          <span className="board-take__increase" data-room-odds-roll="settled">{increase > 0 ? "+" : ""}{increase.toFixed(1)} percentage points</span>
        )}
      </div>
    </>
  );
}

function StageCopy({ stage, animationEndsAt }: { stage: BoardTakeStage; animationEndsAt?: number }) {
  switch (stage.kind) {
    case "roll":
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <strong className="board-take__title">Checking for a defensive lock</strong>
          <p className="board-take__detail">{displayPercent(stage.oddsPercent)} defensive lock odds</p>
        </>
      );
    case "roll-result":
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <strong className="board-take__title">No defensive lock</strong>
          <p className="board-take__detail">The swap goes through.</p>
        </>
      );
    case "offer":
      return (
        <>
          <strong className="board-take__title">{stage.defenderName} can lock {stage.giftName}</strong>
          <p className="board-take__detail">Lock or allow the swap?</p>
        </>
      );
    case "swap-allowed":
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <strong className="board-take__title">Swap allowed</strong>
          <p className="board-take__detail">{stage.defenderName} allowed the swap.</p>
        </>
      );
    case "host-trade":
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <strong className="board-take__title">Host trade complete</strong>
          <p className="board-take__detail">The turn ends here.</p>
        </>
      );
    case "increase":
      return <IncreaseCopy stage={stage} animationEndsAt={animationEndsAt} />;
    case "odds":
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <div className="board-take__numbers">
            <strong className="board-take__title">New lock odds</strong>
            <strong className="board-take__odds">{displayPercent(stage.afterPercent)}</strong>
          </div>
        </>
      );
    case "locked":
      return (
        <>
          <strong className="board-take__title">{lockTitles[stage.cause]}</strong>
          <p className="board-take__detail">{stage.holderName} keeps {stage.giftName}</p>
        </>
      );
  }
}

export function BoardTakeMoment({ stage, animationEndsAt }: { stage: BoardTakeStage; animationEndsAt?: number }) {
  const closed = stage.kind === "locked";
  return (
    <div className={`board-take board-take--${stage.kind}`} role="status" aria-atomic="true" data-room-stage={stage.kind}>
      <span className={`board-take__icon${closed ? " board-take__icon--closed" : ""}`} aria-hidden="true">
        <span className="board-take__shackle" />
        <span className="board-take__body" />
      </span>
      <div className="board-take__copy"><StageCopy stage={stage} animationEndsAt={animationEndsAt} /></div>
    </div>
  );
}
