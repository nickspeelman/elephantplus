import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  formatAge,
  normalizePublicEvent,
  normalizeSnapshot,
  publicBoardFromResponse,
  routeView,
  settlementView,
} from "../src/ui/model";

describe("UI snapshot normalization", () => {
  it("merges the public Round 3 projection with player-private state", () => {
    const snapshot = normalizeSnapshot({
      game: { id: "game-1", code: "IVORY", phase: "round3", version: 19, poolRevision: 3 },
      publicBoard: {
        gameId: "game-1",
        code: "IVORY",
        phase: "round3",
        decisionPlayerId: "p2",
        players: [
          { id: "p1", displayName: "Maya", pronouns: "she/her", giftId: "g1", status: "trading" },
          { id: "p2", displayName: "Lee", pronouns: "they/them", giftId: "g2", status: "trading" },
        ],
        gifts: [
          { id: "g1", kind: "ordinary", name: "Lamp", holder: { kind: "player", playerId: "p1", name: "Maya" }, lockOdds: 31.234 },
          { id: "g2", kind: "box", name: "Mystery Box Red", holder: { kind: "player", playerId: "p2", name: "Lee" } },
        ],
        round3: {
          cycle: 2,
          scheduledPlayerId: "p1",
          decidingPlayerId: "p2",
          weights: [
            { playerId: "p1", weight: 2.25, passStatus: "current-scheduled-turn" },
            { playerId: "p2", weight: 1.5, passStatus: "awaiting-draw" },
          ],
        },
        pool: { status: "open", favoritePlayerIds: ["p2"] },
      },
      player: { playerId: "p1", giftId: "g1" },
      pool: {
        open: true,
        revision: 3,
        slots: [{ id: "pool-p1-0", index: 0, targetPlayerId: "p2", placedAt: "2026-12-10T18:00:00.000Z" }],
        leaderPlayerIds: ["p2"],
      },
    });

    expect(snapshot.id).toBe("game-1");
    expect(snapshot.ownPlayerId).toBe("p1");
    expect(snapshot.decisionPlayerId).toBe("p2");
    expect(snapshot.scheduledPlayerId).toBe("p1");
    expect(snapshot.players[0]).toMatchObject({ giftName: "Lamp", drawWeight: 2.25, scheduledNow: true });
    expect(snapshot.players[1]).toMatchObject({ poolFavorite: true, decidingNow: true });
    expect(snapshot.gifts[1]).toMatchObject({ isBox: true, state: "Mystery Box · always unlocked" });
    expect(snapshot.poolSlots[0]).toMatchObject({ index: 0, targetPlayerId: "p2" });
  });

  it("keeps the public join URL when forwarding a board snapshot", () => {
    expect(publicBoardFromResponse({
      joinUrl: "https://party.example/?view=player&game=IVORY",
      publicBoard: { gameId: "g1", phase: "lobby", players: [] },
      authoritativeState: { secret: true },
    })).toEqual({
      gameId: "g1",
      phase: "lobby",
      players: [],
      joinUrl: "https://party.example/?view=player&game=IVORY",
    });
  });

  it("is tolerant of partial reconnect snapshots", () => {
    const snapshot = normalizeSnapshot({ publicBoard: { gameId: "g1", phase: "round2" } });
    expect(snapshot).toMatchObject({ id: "g1", phase: "round2", players: [], gifts: [], legalActions: [] });
  });

  it("lists wrapped gifts in numeric order during opening", () => {
    const wrapped = (number: number) => ({
      id: `gift-${number}`,
      name: `Wrapped gift ${number}`,
      holder: { kind: "wrapped" },
    });
    const snapshot = normalizeSnapshot({
      publicBoard: {
        phase: "opening",
        gifts: [
          wrapped(10),
          wrapped(4),
          { id: "opened", name: "Lamp", holder: { kind: "player", playerId: "p1" } },
          wrapped(2),
          wrapped(1),
        ],
      },
    });

    expect(snapshot.gifts.filter((gift) => gift.holderKind === "wrapped").map((gift) => gift.name)).toEqual([
      "Wrapped gift 1", "Wrapped gift 2", "Wrapped gift 4", "Wrapped gift 10",
    ]);
    expect(snapshot.gifts.find((gift) => gift.id === "opened")).toMatchObject({ name: "Lamp", holderId: "p1" });
  });

  it("merges public target previews into phone gift rows", () => {
    const snapshot = normalizeSnapshot({
      publicBoard: {
        gameId: "g1",
        phase: "round3",
        players: [{ id: "p1", displayName: "Maya", pronouns: "she/her", giftId: "g1" }],
        gifts: [{ id: "g1", kind: "ordinary", name: "Lamp", holder: { kind: "player", playerId: "p1", name: "Maya" } }],
        round3: {
          legalTargets: [{
            target: { kind: "player", playerId: "p1", giftId: "g1" },
            defensiveOfferProbability: 0.31234,
            takeLockProbabilityIfSwapGoesThrough: 0.22,
            unavailableReason: "Immediate swap-back",
          }],
        },
      },
    });
    expect(snapshot.gifts[0]).toMatchObject({
      defensiveLockOdds: 31.234,
      takeLockOdds: 22,
      unavailableReason: "Immediate swap-back",
    });
  });

  it("recognizes a Round 3 host target from its slot in a saved or older snapshot", () => {
    const snapshot = normalizeSnapshot({
      snapshot: { game: { id: "g1", phase: "round3" }, host: {
        legalTargets: [{ giftId: "lamp", kind: "ordinary", name: "Lamp", holderName: "Host", slotId: "host-removed-seat" }],
      } },
    });
    expect(snapshot.legalTargets).toEqual([expect.objectContaining({
      id: "lamp", holderKind: "host", holderSlotId: "host-removed-seat",
    })]);
  });

  it("derives the public reveal and pool result from canonical settlement fields", () => {
    const snapshot = normalizeSnapshot({
      publicBoard: {
        gameId: "g1",
        phase: "finished",
        players: [
          { id: "p1", displayName: "Maya", pronouns: "she/her" },
          { id: "p2", displayName: "Lee", pronouns: "they/them" },
        ],
        gifts: [
          { id: "host-gift", kind: "ordinary", name: "Lamp", holder: { kind: "host", slotId: "host-a" } },
          { id: "red-box", kind: "box", color: "red", name: "Mystery Box Red", holder: { kind: "player", playerId: "p2", name: "Lee" } },
          { id: "blue-box", kind: "box", color: "blue", name: "Mystery Box Blue", holder: { kind: "host", slotId: "host-b" } },
        ],
        settlement: {
          revealed: true,
          zonkColor: "red",
          zonkHolder: { kind: "player", playerId: "p2" },
          poolWinnerId: "p1",
          prizeGiftId: "host-gift",
        },
      },
    });
    expect(settlementView(snapshot)).toEqual({
      redResult: "Zonk",
      blueResult: "Good prize",
      redHolderName: "Lee",
      blueHolderName: "Host",
      zonkHolderName: "Lee",
      poolWinnerName: "Maya",
      poolMessage: "Maya made the earliest uninterrupted correct pick.",
      prizeMessage: "Maya chose Lamp from the host table.",
    });
  });

  it("normalizes nested public event data and gives every event a stable key", () => {
    expect(normalizePublicEvent({
      id: "evt-9",
      sequence: 9,
      type: "LOCK_ODDS_CHANGED",
      timestamp: "2026-12-10T18:00:00.000Z",
      data: { giftId: "g1", before: 32.5, after: 48.75 },
    })).toMatchObject({
      key: "evt-9",
      sequence: 9,
      type: "LOCK_ODDS_CHANGED",
      giftId: "g1",
      beforeOdds: 32.5,
      afterOdds: 48.75,
    });
  });
});

describe("UI contracts", () => {
  it("routes unknown views to the player phone", () => {
    expect(routeView("?view=host")).toBe("host");
    expect(routeView("?view=board")).toBe("board");
    expect(routeView("?view=something-else")).toBe("player");
  });

  it("renders readable last-check ages", () => {
    expect(formatAge(2_000)).toBe("just now");
    expect(formatAge(18_900)).toBe("18s ago");
    expect(formatAge(125_000)).toBe("2m ago");
  });

  it("keeps the room board API-free", () => {
    const source = readFileSync(new URL("../src/ui/BoardApp.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toContain("apiRequest");
    expect(source).toContain("BroadcastChannel");
    expect(source).toContain("request-snapshot");
  });
});
