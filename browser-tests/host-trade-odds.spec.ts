import { expect, test, type Page } from "@playwright/test";
import {
  applyGameCommand,
  createGame,
  giftInHostSlot,
  joinPlayer,
  SequenceIds,
  SequenceRandom,
  TestClock,
  type EventDraft,
  type GameCommand,
} from "../src/engine";
import { hostSnapshot } from "../src/worker/projection";

const gameId = "host-trade-odds";
const startTime = "2026-12-15T18:00:00.000Z";

function fixture(endsExchange: boolean) {
  const clock = new TestClock(startTime);
  const context = { clock, random: new SequenceRandom([], 0.5), ids: new SequenceIds() };
  let { state } = createGame({ gameId, code: "TRADE", commandId: "create" }, context);
  let cursor = 0;

  function run(type: GameCommand["type"], values: Record<string, unknown> = {}) {
    clock.advance(1_000);
    const command = { type, commandId: `command-${state.version}`, expectedVersion: state.version, ...values } as GameCommand;
    const result = applyGameCommand(state, command, context);
    state = result.state;
    return result.events;
  }

  for (const name of ["Maya", "Lee"]) {
    state = joinPlayer(state, { commandId: `join-${name}`, displayName: name, pronouns: "they/them" }, context).state;
  }
  run("SET_BOX_ASSIGNMENT", { zonkColor: "red" });
  run("START_OPENING");
  for (const [index, gift] of Object.values(state.gifts).filter(gift => gift.kind === "ordinary").entries()) {
    run("CONFIRM_OPENING", { giftId: gift.id, revealedName: `Lamp ${index + 1}` });
  }
  run("START_ROUND_2");
  while (state.round2?.turn) run("ROUND_2_PASS");
  run("START_ROUND_3");
  run("DRAW_ROUND_3");
  run("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" } });
  const hostedGift = state.gifts[giftInHostSlot(state, "host-a")!]!;
  if (hostedGift.kind !== "ordinary" || !hostedGift.lock || !hostedGift.name) {
    throw new Error("The host table needs an opened gift.");
  }
  if (endsExchange) hostedGift.lock.base = 99.99;
  run("DRAW_ROUND_3");

  function envelope(events: EventDraft[] = []) {
    const snapshot = hostSnapshot(state, clock.now(), { joinUrl: "/?code=TRADE", recentEvents: [], photoRevisions: [] });
    const publicEvents = events.flatMap((event, index) => event.visibility === "public" ? [{
      id: `event-${cursor + index + 1}`,
      sequence: cursor + index + 1,
      type: event.type,
      timestamp: event.at,
      data: event.data,
    }] : []);
    cursor += events.length;
    const publicBoard = { ...(snapshot.publicBoard as Record<string, unknown>), eventCursor: cursor };
    return { snapshot: { ...snapshot, publicBoard }, publicBoard, publicEvents, eventCursor: cursor };
  }

  return {
    giftId: hostedGift.id,
    giftName: hostedGift.name,
    envelope,
    trade(commandId: string, expectedVersion: number) {
      const events = run("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" }, commandId, expectedVersion });
      const change = events.find((event) => event.type === "LOCK_ODDS_CHANGED" && event.data.trigger === "successful-host-take");
      if (!change) throw new Error("The hosted gift's odds did not change.");
      const { before, increase, after } = change.data as { before: number; increase: number; after: number };
      return { response: envelope(events), before, increase, after };
    },
  };
}

function roomStage(page: Page, kind: string) {
  return page.locator(`[data-room-stage="${kind}"]`);
}

for (const endsExchange of [false, true]) {
  test(`host trade odds animate before ${endsExchange ? "the final take lock" : "the new pass"}`, async ({ page: host, context }) => {
    const game = fixture(endsExchange);
    const base = game.envelope();
    let committed: ReturnType<typeof game.trade> | undefined;
    const apiPaths: string[] = [];
    const room = await context.newPage();
    room.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/")) apiPaths.push(path);
    });
    for (const page of [host, room]) {
      await page.clock.install({ time: new Date(startTime) });
      await page.clock.pauseAt(new Date("2026-12-15T18:01:00.000Z"));
    }
    await host.addInitScript(id => localStorage.setItem("elephant-host-last-game", id), gameId);
    await host.routeWebSocket(`**/api/host/games/${gameId}/live`, () => {});
    await host.route(`**/api/host/games/${gameId}/snapshot`, route => route.fulfill({ json: committed?.response ?? base }));
    await host.route(`**/api/host/games/${gameId}/commands`, async route => {
      const { type, payload, commandId, expectedGameVersion } = route.request().postDataJSON();
      expect(type).toBe("ROUND_3_TAKE");
      expect(payload.targetGiftId).toBe(game.giftId);
      committed = game.trade(commandId, expectedGameVersion);
      await route.fulfill({ json: committed.response });
    });
    await host.goto("/?view=host");
    await room.goto(`/?view=board&game=${gameId}`);
    await expect(room.getByRole("region", { name: "Acting now" })).toBeVisible();
    await host.getByRole("region", { name: "Host table" }).getByRole("button", { name: new RegExp(game.giftName) }).dispatchEvent("click");
    await host.getByRole("button", { name: "Trade with host", exact: true }).dispatchEvent("click");
    await expect(roomStage(room, "host-trade")).toContainText(game.giftName);
    await expect(roomStage(room, "roll")).toHaveCount(0);
    expect(committed!.increase).toBeGreaterThan(0);
    expect(committed!.after).toBeCloseTo(committed!.before + committed!.increase);
    await expect(host.getByRole("button", { name: "Begin pass 2", exact: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Reveal Red and Blue", exact: true })).toHaveCount(0);

    await host.getByRole("button", { name: "Show lock odds change", exact: true }).dispatchEvent("click");
    const rolling = roomStage(room, "increase");
    await expect(rolling.locator('[data-room-odds-roll="rolling"]')).toBeVisible();
    await expect(host.getByRole("button", { name: "Show new odds", exact: true })).toHaveCount(0);
    await Promise.all([host.clock.runFor(2_000), room.clock.runFor(2_000)]);
    await expect(rolling.locator('[data-room-odds-roll="settled"]')).toHaveText(`+${committed!.increase.toFixed(1)} percentage points`);
    await host.getByRole("button", { name: "Show new odds", exact: true }).dispatchEvent("click");
    await expect(roomStage(room, "odds")).toContainText(`${Math.min(100, committed!.after).toFixed(1)}%`);

    if (endsExchange) {
      await host.getByRole("button", { name: "Show lock", exact: true }).dispatchEvent("click");
      await expect(roomStage(room, "locked")).toContainText("Take lock");
      await expect(host.getByRole("button", { name: "Reveal Red and Blue", exact: true })).toBeEnabled();
    } else {
      await host.getByRole("button", { name: "Show pass 2", exact: true }).dispatchEvent("click");
      await expect(room.getByRole("heading", { name: "Pass 2", exact: true })).toBeVisible();
      await host.getByRole("button", { name: "Begin pass 2", exact: true }).dispatchEvent("click");
      await expect(host.getByRole("button", { name: "Draw next scheduled player", exact: true })).toBeEnabled();
    }
    expect(apiPaths).toEqual([]);
  });
}
