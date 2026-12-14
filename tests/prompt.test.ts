import { expect, it } from "vitest";
import { applyGameCommand, createGame, giftOfPlayer, joinPlayer, SequenceIds, SequenceRandom, TestClock, type GameCommand } from "../src/engine";
import { hostSnapshot } from "../src/worker/projection";

it("calls on Lee for the committed Lamp defense, and resumes it after a reload", () => {
  const now = "2026-12-10T18:00:00.000Z";
  const context = { clock: new TestClock(now), ids: new SequenceIds(), random: new SequenceRandom([], 0.99) };
  let state = createGame({ gameId: "game", code: "REHEARSE", commandId: "create" }, context).state;
  const names = [["Maya", "she/her"], ["Lee", "they/them"], ["Jo", "he/him"]];
  for (const [displayName, pronouns] of names) {
    state = joinPlayer(state, { commandId: `join-${displayName}`, displayName, pronouns }, context).state;
  }
  const [maya, lee] = state.playerOrder;
  let commandNumber = 0;
  const run = (type: GameCommand["type"], options: Record<string, unknown> = {}) => {
    const result = applyGameCommand(state, {
      commandId: `command-${++commandNumber}`, expectedVersion: state.version, type, ...options,
    } as GameCommand, context);
    state = result.state;
    return result;
  };
  run("SET_BOX_ASSIGNMENT", { zonkColor: "red" });
  run("START_OPENING");
  for (const revealedName of ["Puzzle", "Lamp", "Blanket"]) {
    run("CALL_OPENING");
    const giftId = Object.keys(state.holderByGift).find((id) => state.holderByGift[id]?.kind === "wrapped");
    run("CONFIRM_OPENING", { giftId, revealedName });
  }
  run("START_ROUND_2");
  for (let remaining = 3; String(state.phase) === "round2" && remaining > 0; remaining -= 1) run("ROUND_2_PASS");
  const divider = hostSnapshot(state, now, { joinUrl: "https://rehearsal.example.org", recentEvents: [], photoRevisions: [] });
  expect(divider).toMatchObject({
    host: {
      prompt: "Round 2 is complete. Begin Round 3 when the room is ready.",
      legalActions: ["START_ROUND_3", "PAUSE_GAME"],
    },
    publicBoard: {
      roundDivider: { completedRound: 2, nextRound: 3, hostAction: "START_ROUND_3" },
    },
  });
  run("START_ROUND_3");
  context.random = new SequenceRandom([0, 0, 0.5], 0.5);
  run("DRAW_ROUND_3");
  expect(state.round3?.scheduledPlayerId).toBe(maya);

  const project = () => hostSnapshot(state, now, { joinUrl: "https://rehearsal.example.org", recentEvents: [], photoRevisions: [] });
  expect(project().publicBoard).toMatchObject({
    gifts: expect.arrayContaining(["Red", "Blue"].map((color) => expect.objectContaining({
      name: `Mystery Box ${color}`,
      defensiveLockOdds: 0,
      takeLockOdds: 0,
      unavailableReason: undefined,
    }))),
  });

  const attempted = run("ROUND_3_TAKE", { target: { kind: "player", playerId: lee } });
  expect(attempted.events.filter((event) => event.type === "DEFENSE_ROLLED")).toHaveLength(1);
  expect(state.round3?.turn?.pendingDefense?.roll).toBe(0);

  const offered = project();
  expect(offered.host).toMatchObject({ decisionPlayerId: lee, prompt: "Lee (they/them), lock Lamp or allow the swap?" });
  expect(offered.publicBoard).toMatchObject({
    decisionPlayerId: lee,
    scheduledPlayerId: maya,
    prompt: "Lee (they/them), lock Lamp or allow the swap?",
    gifts: expect.arrayContaining([expect.objectContaining({
      name: "Lamp",
      defensiveOfferPending: true,
      defensiveLockOdds: state.round3?.turn?.pendingDefense?.defenseOdds,
      takeLockOdds: state.round3?.turn?.pendingDefense?.takeLockProbabilityIfSwapGoesThrough,
    })]),
  });
  state = JSON.parse(JSON.stringify(state)) as typeof state;
  expect(project()).toEqual(offered);
  const saved = structuredClone(state);

  const blocked = run("RESOLVE_DEFENSE", { choice: "lock" });
  expect(blocked.events.some((event) => event.type === "DEFENSE_ROLLED")).toBe(false);
  expect(project().host).toMatchObject({ decisionPlayerId: maya });
  const lamp = giftOfPlayer(state, lee);
  expect(state.gifts[lamp!]).toMatchObject({ name: "Lamp", lock: { cause: "defensive" } });

  state = saved;
  const allowed = run("RESOLVE_DEFENSE", { choice: "allow" });
  expect(allowed.events.some((event) => event.type === "DEFENSE_ROLLED")).toBe(false);
  expect(giftOfPlayer(state, maya)).toBe(lamp);
  expect(project().host).toMatchObject({ decisionPlayerId: lee });
  expect(state.round3?.pending).toContain(lee);
});
