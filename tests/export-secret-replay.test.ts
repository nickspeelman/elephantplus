import { describe, expect, it } from "vitest";
import {
  applyGameCommand,
  buildReplayProjection,
  buildSecretReplayProjection,
  createGame,
  SequenceIds,
  SequenceRandom,
  TestClock,
  type EventDraft,
} from "../src/engine";
import { verifyExportLedger } from "../src/worker/replay";

function exportedEvent(event: EventDraft, index: number): Record<string, unknown> {
  return {
    eventId: `event-${index + 1}`,
    sessionSequence: index + 1,
    timestamp: event.at,
    type: event.type,
    visibility: event.visibility,
    commandId: event.commandId,
    phase: event.phase,
    cycle: event.cycle,
    scheduledPlayerId: event.scheduledPlayerId,
    chainId: event.chainId,
    decisionId: event.decisionId,
    decidingPlayerId: event.decidingPlayerId,
    principal: event.principal,
    affectedPlayerIds: event.affectedPlayerIds ?? [],
    affectedGiftIds: event.affectedGiftIds ?? [],
    privatePlayerId: event.privatePlayerId,
    causationEventId: event.causationId,
    data: structuredClone(event.data),
  };
}

describe("export secret replay witness", () => {
  it("detects a tampered pre-reveal manual box assignment", () => {
    const context = {
      clock: new TestClock("2026-12-14T18:00:00.000Z"),
      ids: new SequenceIds(),
      random: new SequenceRandom(),
    };
    const created = createGame({ gameId: "game", code: "SECRET", commandId: "create" }, context);
    const assigned = applyGameCommand(created.state, {
      type: "SET_BOX_ASSIGNMENT",
      commandId: "assign",
      expectedVersion: created.state.version,
      zonkColor: "red",
    }, context);
    const drafts = [...created.events, ...assigned.events];
    const payload = {
      game: { finalLedgerSequence: drafts.length },
      events: drafts.map(exportedEvent),
      finalState: structuredClone(assigned.state),
      replayProjection: buildReplayProjection(assigned.state),
      secretReplayProjection: buildSecretReplayProjection(assigned.state),
    };

    expect(verifyExportLedger(payload).secretProjection).toEqual({
      boxContents: { red: "zonk", blue: "good" },
    });

    const tampered = structuredClone(payload);
    const assignment = tampered.events.find((event) => event.type === "BOX_ASSIGNMENT_SET")!;
    (assignment.data as Record<string, unknown>).zonkColor = "blue";
    expect(() => verifyExportLedger(tampered)).toThrow("did not reproduce the Mystery Box assignment");
  });
});
