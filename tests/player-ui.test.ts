import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeSnapshot } from "../src/ui/model";
import { playerFeedbackOpen, playerTurnSummary } from "../src/ui/PlayerApp";

describe("player phone UI contracts", () => {
  it("opens the Game over experience only when feedback is legal", () => {
    const beforeReveal = normalizeSnapshot({
      game: { id: "g1", phase: "reveal" },
      feedbackOpen: false,
      publicBoard: { gameId: "g1", phase: "reveal", settlement: { revealed: false } },
      player: { playerId: "p1", feedbackOpen: false },
    });
    const afterReveal = normalizeSnapshot({
      game: { id: "g1", phase: "reveal" },
      feedbackOpen: true,
      publicBoard: { gameId: "g1", phase: "reveal", settlement: { revealed: true } },
      player: { playerId: "p1", feedbackOpen: true },
    });

    expect(playerFeedbackOpen(beforeReveal)).toBe(false);
    expect(playerFeedbackOpen(afterReveal)).toBe(true);
  });

  it("keeps a reveal fallback for compatible snapshots", () => {
    const snapshot = normalizeSnapshot({
      publicBoard: { gameId: "g1", phase: "finished", settlement: { revealed: true } },
      player: { playerId: "p1" },
    });
    expect(playerFeedbackOpen(snapshot)).toBe(true);
  });

  it("keeps feedback available for a closed exchange while respecting unrevealed outcomes", () => {
    const interrupted = normalizeSnapshot({
      game: { id: "g1", phase: "round2", archived: true },
      publicBoard: { gameId: "g1", phase: "round2", archived: true, settlement: { revealed: false } },
      player: { playerId: "p1", feedbackOpen: true },
    });
    const cancelledLobby = normalizeSnapshot({
      game: { id: "g2", phase: "lobby", archived: true },
      publicBoard: { gameId: "g2", phase: "lobby", archived: true },
      player: { playerId: "p2", feedbackOpen: false },
    });

    expect(interrupted.archived).toBe(true);
    expect(interrupted.revealed).toBe(false);
    expect(playerFeedbackOpen(interrupted)).toBe(true);
    expect(playerFeedbackOpen(cancelledLobby)).toBe(false);
  });

  it("keeps gift capture rear-facing and the tablist keyboard-operable", () => {
    const source = readFileSync(new URL("../src/ui/PlayerApp.tsx", import.meta.url), "utf8");
    expect(source).toContain('facing="environment"');
    expect(source).toContain('event.key === "ArrowRight"');
    expect(source).toContain('event.key === "Home"');
    expect(source).toContain('tabIndex={activeSection === section.id ? 0 : -1}');
    expect(source).toContain('label="Explain your turn timing"');
  });

  it("keeps scheduled calls separate from acting inside a Round 2 chain", () => {
    const snapshot = normalizeSnapshot({
      game: { id: "g1", phase: "round2" },
      publicBoard: {
        gameId: "g1",
        phase: "round2",
        decisionPlayerId: "p2",
        initiative: { order: ["p1", "p2", "p3"], index: 0, scheduledPlayerId: "p1" },
        players: [
          { id: "p1", displayName: "Maya", pronouns: "she/her" },
          { id: "p2", displayName: "Lee", pronouns: "they/them" },
          { id: "p3", displayName: "Jo", pronouns: "he/him" },
        ],
      },
      player: { playerId: "p2" },
    });

    expect(snapshot.decisionPlayerId).toBe("p2");
    expect(playerTurnSummary(snapshot, "p2")).toMatchObject({ headline: "1 scheduled call away" });
  });

  it("computes the exact current Round 3 draw share from awaiting weights", () => {
    const snapshot = normalizeSnapshot({
      game: { id: "g1", phase: "round3" },
      publicBoard: {
        gameId: "g1",
        phase: "round3",
        players: [
          { id: "p1", displayName: "Maya", pronouns: "she/her", drawStatus: "awaiting-draw", drawWeight: 2, drawRank: 1 },
          { id: "p2", displayName: "Lee", pronouns: "they/them", drawStatus: "awaiting-draw", drawWeight: 1, drawRank: 2 },
          { id: "p3", displayName: "Jo", pronouns: "he/him", drawStatus: "already-drawn-this-pass", drawWeight: 9 },
        ],
      },
      player: { playerId: "p1" },
    });

    expect(playerTurnSummary(snapshot, "p1")).toEqual({
      headline: "66.7% draw share",
      detail: "At last check: 2.00× draw weight · #1 of 2. Actual odds update until the chain ends; the draw is random.",
    });
  });
});

