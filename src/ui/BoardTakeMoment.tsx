import type { CSSProperties } from "react";
import { text, type NormalizedSnapshot, type PublicEventView } from "./model";
import "./board-take-moment.css";

interface TakeStageBase {
  key: string;
  durationMs: number;
  giftName: string;
}

export type BoardTakeStage = TakeStageBase & (
  | { kind: "roll"; hit: boolean; oddsPercent: number }
  | { kind: "offer"; defenderName: string }
  | { kind: "increase"; beforePercent: number; afterPercent: number }
  | { kind: "locked"; cause: "take" | "defensive"; holderName: string }
);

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
        stages.push({ kind: "roll", key, durationMs: 1_150, giftName, hit: data.hit, oddsPercent: data.probability * 100 });
        break;
      }
      case "DEFENSIVE_DECISION_OFFERED":
        stages.push({ kind: "offer", key, durationMs: 1_050, giftName, defenderName: names.get(text(data.defenderId)) ?? "The holder" });
        break;
      case "LOCK_ODDS_CHANGED":
        if (data.trigger === "successful-player-take" && event.beforeOdds !== undefined && event.afterOdds !== undefined) {
          stages.push({ kind: "increase", key, durationMs: 1_150, giftName, beforePercent: event.beforeOdds, afterPercent: event.afterOdds });
        }
        break;
      case "GIFT_LOCKED": {
        const cause = data.cause;
        if (cause === "take" || cause === "defensive") {
          stages.push({ kind: "locked", key, durationMs: 1_100, giftName, cause, holderName: names.get(text(data.playerId)) ?? "The holder" });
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
          <div className="board-take__roll-copy">
            <strong className="board-take__title board-take__checking" aria-hidden="true">Checking for a defensive lock</strong>
            <strong className="board-take__title board-take__roll-result">{stage.hit ? "Defensive lock offered" : "No defensive lock"}</strong>
          </div>
          <p className="board-take__detail">{displayPercent(stage.oddsPercent)} defensive lock odds</p>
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
            <strong className="board-take__odds">{displayPercent(stage.afterPercent)}</strong>
          </div>
          <div className="board-take__meter" style={meterStyle} aria-hidden="true"><span /></div>
        </>
      );
    }
    case "locked":
      return (
        <>
          <strong className="board-take__title">{stage.cause === "take" ? "Take lock" : "Defensive lock"}</strong>
          <p className="board-take__detail">{stage.holderName} keeps {stage.giftName}</p>
        </>
      );
  }
}

export function BoardTakeMoment({ stage }: { stage: BoardTakeStage }) {
  const closed = stage.kind === "locked" || (stage.kind === "roll" && stage.hit);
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
