import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeSnapshot } from "../src/ui/model";

describe("round divider and closed-game UI contracts", () => {
  it("normalizes the authoritative public divider object", () => {
    const snapshot = normalizeSnapshot({
      publicBoard: {
        gameId: "g1",
        phase: "round2",
        roundDivider: {
          completedRound: 2,
          nextRound: 3,
          title: "Round 2 complete",
          message: "Catch your breath. Round 3 is next.",
          hostAction: "START_ROUND_3",
        },
      },
    });

    expect(snapshot.roundDivider).toEqual({
      completedRound: 2,
      nextRound: 3,
      title: "Round 2 complete",
      message: "Catch your breath. Round 3 is next.",
      hostAction: "START_ROUND_3",
    });
  });

  it("normalizes archive state without changing the canonical phase", () => {
    const snapshot = normalizeSnapshot({
      game: { id: "g1", phase: "round2", archived: true, archivedAt: "2026-12-14T18:00:00.000Z" },
      publicBoard: { gameId: "g1", phase: "round2", archived: true },
    });

    expect(snapshot).toMatchObject({
      id: "g1",
      phase: "round2",
      archived: true,
      archivedAt: "2026-12-14T18:00:00.000Z",
    });
  });

  it("keeps the board API-free and able to follow a replacement game locally", () => {
    const source = readFileSync(new URL("../src/ui/BoardApp.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("apiRequest");
    expect(source).toContain('message.type === "game-replaced"');
    expect(source).toContain("setGameId(nextGameId)");
    expect(source).toContain("window.history.replaceState");
  });
});

