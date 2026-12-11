import type { EventDraft, GameState, Round2GiftCounts } from "../shared/domain";

const opportunityEvent = "ROUND_2_OPPORTUNITIES_CREDITED";
const swapEvent = "ROUND_2_SWAP_COMPLETED";

export async function reconcileRound2Ledger(
  database: D1Database,
  state: GameState,
  uncommittedEvents: EventDraft[],
  ledgerCursor: number,
): Promise<void> {
  if (!uncommittedEvents.some((event) => event.type === "ROUND_2_RECONCILED")) return;
  const recorded = await database.prepare(
    "SELECT type, data_json FROM events WHERE game_id = ? AND type IN (?, ?) AND sequence <= ? ORDER BY sequence",
  ).bind(state.gameId, opportunityEvent, swapEvent, ledgerCursor).all<{ type: string; data_json: string }>();
  const transactions = [
    ...recorded.results.map((event) => ({ type: event.type, data: JSON.parse(event.data_json) as Record<string, unknown> })),
    ...uncommittedEvents.filter((event) => event.type === opportunityEvent || event.type === swapEvent),
  ];
  const counts = new Map<string, Round2GiftCounts>(Object.values(state.gifts)
    .filter((gift) => gift.kind === "ordinary")
    .map((gift) => [gift.id, { taken: 0, opportunities: 0 }]));

  for (const { type, data } of transactions) {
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
