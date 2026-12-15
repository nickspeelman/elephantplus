import type { EventDraft, GameState, Round2GiftCounts } from "../shared/domain";

const opportunityEvent = "ROUND_2_OPPORTUNITIES_CREDITED";
const swapEvent = "ROUND_2_SWAP_COMPLETED";
export const hostActionUndoneEvent = "HOST_ACTION_UNDONE";

export function undoneHostCommandIds(events: ReadonlyArray<{ type: string; data?: unknown }>): Set<string> {
  const undone = new Set<string>();
  for (const { type, data } of events) {
    if (type !== hostActionUndoneEvent || !data || typeof data !== "object") continue;
    const { originalCommandId } = data as { originalCommandId?: unknown };
    if (typeof originalCommandId === "string" && originalCommandId) undone.add(originalCommandId);
  }
  return undone;
}

export async function reconcileRound2Ledger(
  database: D1Database,
  state: GameState,
  uncommittedEvents: EventDraft[],
  ledgerCursor: number,
): Promise<void> {
  if (!uncommittedEvents.some((event) => event.type === "ROUND_2_RECONCILED")) return;
  const recorded = await database.prepare(
    "SELECT command_id, type, data_json FROM events WHERE game_id = ? AND type IN (?, ?, ?) AND sequence <= ? ORDER BY sequence",
  ).bind(state.gameId, opportunityEvent, swapEvent, hostActionUndoneEvent, ledgerCursor)
    .all<{ command_id: string; type: string; data_json: string }>();
  const transactions = [
    ...recorded.results.map(({ command_id, type, data_json }) => ({
      commandId: command_id, type, data: JSON.parse(data_json) as Record<string, unknown>,
    })),
    ...uncommittedEvents,
  ];
  const undone = undoneHostCommandIds(transactions);
  const counts = new Map<string, Round2GiftCounts>(Object.values(state.gifts)
    .filter((gift) => gift.kind === "ordinary")
    .map((gift) => [gift.id, { taken: 0, opportunities: 0 }]));

  for (const { type, data, commandId } of transactions) {
    if (undone.has(commandId)) continue;
    if (type === opportunityEvent) {
      for (const id of data.legalGiftIds as string[]) {
        const count = counts.get(id);
        if (!count) throw new Error("Round 2 history names an unknown opportunity gift.");
        count.opportunities += 1;
      }
    } else if (type === swapEvent) {
      const count = counts.get(data.targetGiftId as string);
      if (!count) throw new Error("Round 2 history names an unknown actively taken gift.");
      count.taken += 1;
    }
  }

  for (const gift of Object.values(state.gifts)) {
    if (gift.kind !== "ordinary") continue;
    const expected = counts.get(gift.id)!;
    if (gift.round2.taken !== expected.taken || gift.round2.opportunities !== expected.opportunities) {
      throw new Error("Round 2 gift demand did not reconcile against the transaction history.");
    }
  }
}
