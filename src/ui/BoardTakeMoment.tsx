import type { CSSProperties } from "react";
import { text, type NormalizedSnapshot, type PublicEventView } from "./model";
import "./board-take-moment.css";

interface TakeStageBase {
  key: string;
  giftName: string;
}

export type BoardTakeStage = TakeStageBase & (
  | { kind: "roll"; oddsPercent: number }
  | { kind: "roll-result" }
  | { kind: "offer"; defenderName: string }
  | { kind: "increase"; beforePercent: number; afterPercent: number }
  | { kind: "odds"; afterPercent: number }
  | { kind: "locked"; cause: "take" | "defensive" | "cycle" | "pass"; holderName: string }
);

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
        if (!data.hit) stages.push({ kind: "roll-result", key: `${key}:result`, giftName });
        break;
      }
      case "DEFENSIVE_DECISION_OFFERED":
        stages.push({ kind: "offer", key, giftName, defenderName: names.get(text(data.defenderId)) ?? "The holder" });
        break;
      case "LOCK_ODDS_CHANGED":
        if (data.trigger === "successful-player-take" && event.beforeOdds !== undefined && event.afterOdds !== undefined) {
          stages.push({ kind: "increase", key, giftName, beforePercent: event.beforeOdds, afterPercent: event.afterOdds });
          stages.push({ kind: "odds", key: `${key}:result`, giftName, afterPercent: event.afterOdds });
        }
        break;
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

function StageCopy({ stage }: { stage: BoardTakeStage }) {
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
    case "increase": {
      const points = (stage.afterPercent - stage.beforePercent).toFixed(1);
      const meterStyle = {
        "--board-take-from": Math.min(100, Math.max(0, stage.beforePercent)) / 100,
        "--board-take-to": Math.min(100, Math.max(0, stage.afterPercent)) / 100,
      } as CSSProperties;
      return (
        <>
          <p className="board-take__gift">{stage.giftName}</p>
          <div className="board-take__numbers">
            <strong className="board-take__title">Lock odds</strong>
            <span className="board-take__increase">+{points} percentage points</span>
          </div>
          <div className="board-take__meter" style={meterStyle} aria-hidden="true"><span /></div>
        </>
      );
    }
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

export function BoardTakeMoment({ stage }: { stage: BoardTakeStage }) {
  const closed = stage.kind === "locked";
  return (
    <div className={`board-take board-take--${stage.kind}`} role="status" aria-atomic="true" data-room-stage={stage.kind}>
      <span className={`board-take__icon${closed ? " board-take__icon--closed" : ""}`} aria-hidden="true">
        <span className="board-take__shackle" />
        <span className="board-take__body" />
      </span>
      <div className="board-take__copy"><StageCopy stage={stage} /></div>
    </div>
  );
}
