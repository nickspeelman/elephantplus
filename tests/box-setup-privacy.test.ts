import { describe, expect, it } from "vitest";
import { applyGameCommand, createGame, joinPlayer, SequenceIds, SequenceRandom, TestClock } from "../src/engine";
import { hostSnapshot, playerSnapshot } from "../src/worker/projection";

describe("manual Mystery Box setup privacy", () => {
  it("exposes only assignment status in normal host snapshots", () => {
    const now = "2026-12-14T18:00:00.000Z";
    const context = {
      clock: new TestClock(now),
      ids: new SequenceIds(),
      random: new SequenceRandom(),
    };
    const created = createGame({ gameId: "manual-box-game", code: "MANUAL", commandId: "create" }, context);
    const joined = joinPlayer(created.state, {
      commandId: "join",
      displayName: "Maya",
      pronouns: "she/her",
    }, context);
    const playerId = joined.state.playerOrder[0]!;
    const project = (state: typeof created.state) => hostSnapshot(state, now, {
      joinUrl: "https://play.example.test/?game=MANUAL",
      recentEvents: [],
      photoRevisions: [],
    });
    const projectPlayer = (state: typeof created.state) => playerSnapshot(state, playerId, now, {
      joinUrl: "https://play.example.test/?game=MANUAL",
      photoRevisions: [],
      feedbackSubmitted: false,
    });

    expect(joined.state.boxContents).toBeUndefined();
    const before = project(joined.state);
    const beforeHost = before.host as Record<string, unknown>;
    expect(beforeHost.boxSetupAssigned).toBe(false);
    expect(beforeHost.legalActions).toEqual(["SET_BOX_ASSIGNMENT"]);
    const beforePublicPrompt = (before.publicBoard as Record<string, unknown>).prompt;
    const beforePlayerPrompt = (projectPlayer(joined.state).publicBoard as Record<string, unknown>).prompt;

    const assigned = applyGameCommand(joined.state, {
      type: "SET_BOX_ASSIGNMENT",
      commandId: "assign",
      expectedVersion: joined.state.version,
      zonkColor: "red",
    }, context);
    expect(assigned.events.find((event) => event.type === "BOX_ASSIGNMENT_SET")?.visibility).toBe("secret");
    expect(assigned.state.boxContents).toEqual({ red: "zonk", blue: "good" });

    const snapshot = project(assigned.state);
    const assignedHost = snapshot.host as Record<string, unknown>;
    expect(assignedHost.boxSetupAssigned).toBe(true);
    expect(assignedHost.legalActions).toContain("SET_BOX_ASSIGNMENT");
    const afterPublicPrompt = (snapshot.publicBoard as Record<string, unknown>).prompt;
    const afterPlayerPrompt = (projectPlayer(assigned.state).publicBoard as Record<string, unknown>).prompt;
    expect(afterPublicPrompt).toBe(beforePublicPrompt);
    expect(afterPlayerPrompt).toBe(beforePlayerPrompt);
    expect(String(afterPublicPrompt)).not.toMatch(/zonk|setup|assign/iu);
    expect(String(afterPlayerPrompt)).not.toMatch(/zonk|setup|assign/iu);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('"zonk"');
    expect(serialized).not.toContain('"good"');
    expect(serialized).not.toContain("BOX_ASSIGNMENT_SET");
  });
});
