import type { EventDraft, GameCommand, GameState, HostUndoFrame } from "../shared/domain";
import type { GameRow } from "./types";

const undoLabels: Partial<Record<GameCommand["type"], string>> = {
  CONFIRM_OPENING: "gift opening",
  ROUND_2_SWAP: "swap",
  ROUND_2_PASS: "pass",
  ROUND_3_TAKE: "take",
  RESOLVE_DEFENSE: "defensive lock decision",
  PASS_AND_LOCK: "pass and lock",
  PASS_AND_PLAY: "pass and play",
};

export function recordUndoFrame(command: GameCommand, before: GameState, events: EventDraft[]): HostUndoFrame | undefined {
  const actionLabel = undoLabels[command.type];
  if (!actionLabel) return undefined;
  return {
    originalCommandId: command.commandId,
    actionLabel,
    before,
    invalidatedPicks: events.flatMap(({ type, data }) => (
      type === "POOL_PICK_INVALIDATED" && typeof data.slotId === "string" && typeof data.editSequence === "number"
        ? [{ slotId: data.slotId, editSequence: data.editSequence }]
        : []
    )),
  };
}

export function currentUndoFrame(row: GameRow, state: GameState): HostUndoFrame | undefined {
  if (row.archived_at || !row.host_undo_json || state.settlement?.revealed) return undefined;
  const frame = JSON.parse(row.host_undo_json) as HostUndoFrame;
  return frame.before.version + 1 === state.version ? frame : undefined;
}
