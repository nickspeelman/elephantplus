import { describe, expect, it } from "vitest";
import {
  applyGameCommand,
  buildReplayProjection,
  createGame,
  joinPlayer,
  replayEvents,
  SequenceIds,
  SequenceRandom,
  TestClock,
  type EventDraft,
  type GameCommand,
} from "../src/engine";
import { playerSnapshot } from "../src/worker/projection";

type CommandInput<T = GameCommand> = T extends GameCommand ? Omit<T, "commandId" | "expectedVersion"> : never;

function gameFixture() {
  const at = "2026-12-14T18:00:00.000Z";
  const context = { clock: new TestClock(at), ids: new SequenceIds(), random: new SequenceRandom([], 0.99) };
  const created = createGame({ gameId: "name-corrections", code: "NAMES", commandId: "create" }, context);
  const maya = joinPlayer(created.state, { commandId: "join-maya", displayName: "Maya", pronouns: "she/her" }, context);
  const lee = joinPlayer(maya.state, { commandId: "join-lee", displayName: "Lee", pronouns: "they/them" }, context);
  let state = lee.state;
  let commandNumber = 0;
  const events: EventDraft[] = [...created.events, ...maya.events, ...lee.events];
  return {
    at,
    events,
    mayaId: state.playerOrder[0]!,
    leeId: state.playerOrder[1]!,
    get state() { return state; },
    run(command: CommandInput) {
      const input = { ...command, commandId: `command-${++commandNumber}`, expectedVersion: state.version };
      const result = applyGameCommand(state, input, context);
      state = result.state;
      events.push(...result.events);
      return result;
    },
  };
}

describe("host name corrections", () => {
  it("corrects the display name for the same seat and reserves its normalized name", () => {
    const game = gameFixture();
    const { mayaId, leeId } = game;
    const updated = game.run({ type: "RENAME_PLAYER", playerId: mayaId, name: "  Maja  " });
    expect(updated.state.players[mayaId]).toMatchObject({ id: mayaId, displayName: "Maja", normalizedName: "maja", pronouns: "she/her" });
    expect(updated.state.playerOrder).toEqual([mayaId, leeId]);
    expect(updated.events[0]).toMatchObject({ type: "PLAYER_RENAMED", data: { playerId: mayaId }, visibility: "host", principal: { role: "host" } });
    expect(JSON.stringify(updated.events)).not.toMatch(/Maja|Maya|she\/her/u);
    expect(() => game.run({ type: "RENAME_PLAYER", playerId: leeId, name: "ＭＡＪＡ" }))
      .toThrowError(expect.objectContaining({ code: "DUPLICATE_NAME" }));
    game.run({ type: "RENAME_PLAYER", playerId: leeId, name: "Maya" });
    expect(game.state.players[leeId]?.displayName).toBe("Maya");
    expect(replayEvents(game.events)).toEqual(buildReplayProjection(game.state));
  });

  it("corrects an opened gift without moving it or affecting the current opener", () => {
    const game = gameFixture();
    game.run({ type: "SET_BOX_ASSIGNMENT", zonkColor: "red" });
    game.run({ type: "START_OPENING" });
    const wrappedGiftId = Object.keys(game.state.holderByGift).find(id => game.state.holderByGift[id]?.kind === "wrapped")!;
    const boxId = Object.values(game.state.gifts).find(gift => gift.kind === "box")!.id;
    for (const giftId of [wrappedGiftId, boxId]) {
      expect(() => game.run({ type: "RENAME_GIFT", giftId, name: "Lamp" }))
        .toThrowError(expect.objectContaining({ code: "GIFT_NOT_OPENED" }));
    }
    game.run({ type: "CONFIRM_OPENING", giftId: wrappedGiftId, revealedName: "Lmap" });
    game.run({ type: "PAUSE_GAME" });
    const opening = structuredClone(game.state.opening);
    const holder = structuredClone(game.state.holderByGift[wrappedGiftId]);
    const result = game.run({ type: "RENAME_GIFT", giftId: wrappedGiftId, name: "  Lamp  " });
    expect(result.events[0]).toMatchObject({ type: "GIFT_RENAMED", data: { giftId: wrappedGiftId }, visibility: "host" });
    expect(game.state.gifts[wrappedGiftId]).toMatchObject({ id: wrappedGiftId, name: "Lamp" });
    expect(game.state.opening).toEqual(opening);
    expect(game.state.holderByGift[wrappedGiftId]).toEqual(holder);
    expect(game.state.pausedAt).toBe(game.at);
    const snapshot = playerSnapshot(game.state, game.leeId, game.at, { joinUrl: "https://example.test", photoRevisions: [], feedbackSubmitted: false });
    expect(snapshot.gifts).toEqual(expect.arrayContaining([expect.objectContaining({ id: wrappedGiftId, name: "Lamp" })]));
    expect(replayEvents(game.events)).toEqual(buildReplayProjection(game.state));
  });
});
