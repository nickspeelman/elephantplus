import { expect, test, type Page } from "@playwright/test";
import type { BoardTakeStage } from "../src/ui/BoardTakeMoment";
import type { InitiativeResetStage } from "../src/ui/InitiativeResetSplash";

const gameId = "room-take-rehearsal";
const timestamp = "2026-12-14T18:00:00.000Z";
const channelName = `elephant-board-${gameId}`;

function snapshot(version: number, eventCursor: number, decisionPlayerId?: string, lampWasTaken = false) {
  const lampHolder = lampWasTaken ? "maya" : "lee";
  return {
    gameId,
    code: "REHEARSE",
    phase: "round3",
    version,
    eventCursor,
    scheduledPlayerId: decisionPlayerId ? "maya" : undefined,
    decisionPlayerId,
    players: [
      { id: "maya", name: "Maya", pronouns: "she/her", giftId: lampWasTaken ? "lamp" : "puzzle", status: lampWasTaken ? "locked" : "trading" },
      { id: "lee", name: "Lee", pronouns: "they/them", giftId: lampWasTaken ? "puzzle" : "lamp", status: "trading" },
      { id: "jo", name: "Jo", pronouns: "he/him", giftId: "blanket", status: "trading" },
    ],
    gifts: [
      { id: "lamp", name: "Lamp", kind: "ordinary", holderId: lampHolder, state: lampWasTaken ? "Locked" : "Available" },
      { id: "puzzle", name: "Puzzle", kind: "ordinary", holderId: lampWasTaken ? "lee" : "maya", state: "Available" },
      { id: "blanket", name: "Blanket", kind: "ordinary", holderId: "jo", state: "Available" },
    ],
  };
}

function event(sequence: number, type: string, data: Record<string, unknown>) {
  return { id: `event-${sequence}`, sequence, timestamp, type, data };
}

const rollStage = { kind: "roll", key: "roll", giftName: "Lamp", oddsPercent: 98.2 } as const;
const offerStage = { kind: "offer", key: "offer", giftName: "Lamp", defenderName: "Lee" } as const;
const missStage = { kind: "roll-result", key: "miss", giftName: "Lamp" } as const;
const allowedStage = { kind: "swap-allowed", key: "allowed", giftName: "Lamp", defenderName: "Lee" } as const;
const increaseStage = {
  kind: "increase", key: "increase", giftName: "Lamp", beforePercent: 98.2, afterPercent: 100.9,
  increaseRange: { min: 1, max: 3 },
} as const;
const oddsStage = { kind: "odds", key: "odds", giftName: "Lamp", afterPercent: 100.9 } as const;
const lockStage = { kind: "locked", key: "locked", giftName: "Lamp", holderName: "Maya", cause: "take" } as const;

async function openBoard(page: Page) {
  const apiRequests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.install({ time: new Date(timestamp) });
  await page.clock.pauseAt(new Date("2026-12-14T18:01:00.000Z"));
  await page.addInitScript(({ name, initial }) => {
    const publisher = new BroadcastChannel(name);
    publisher.onmessage = (message) => {
      if (message.data.type === "request-snapshot") {
        publisher.postMessage({ type: "snapshot", gameId: initial.gameId, replacement: true, snapshot: initial });
      }
    };
  }, { name: channelName, initial: snapshot(20, 100, "maya") });
  await page.goto(`/?view=board&game=${gameId}`);
  await expect(page.getByRole("heading", { name: "Maya", exact: true })).toBeVisible();
  return apiRequests;
}

async function publish(page: Page, state: ReturnType<typeof snapshot>, takeStage?: BoardTakeStage | InitiativeResetStage, takeStageEndsAt?: number, publicEvents: ReturnType<typeof event>[] = []) {
  await page.evaluate(({ name, state, takeStage, takeStageEndsAt, publicEvents }) => {
    const publisher = new BroadcastChannel(name);
    publisher.postMessage({ type: "snapshot", gameId: state.gameId, snapshot: state, takeStage, takeStageEndsAt });
    if (publicEvents.length) publisher.postMessage({ type: "events", gameId: state.gameId, version: state.version, events: publicEvents });
    publisher.close();
  }, { name: channelName, state, takeStage, takeStageEndsAt, publicEvents });
}

function stage(page: Page, type: string) {
  return page.getByRole("status").and(page.locator(`[data-room-stage="${type}"]`));
}

test("the projector separates the acting player's name and pronouns at common display sizes", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const state = snapshot(21, 104, "lee");
  await publish(page, {
    ...state,
    players: state.players.map((player) => player.id === "lee" ? { ...player, name: "Peggy Longstocking" } : player),
  });
  const identity = page.getByRole("region", { name: "Acting now" });
  const label = identity.getByText("Acting now", { exact: true });
  const name = identity.getByRole("heading", { name: "Peggy Longstocking" });
  const pronouns = identity.getByText("they/them", { exact: true });
  const holding = identity.getByText("Lamp", { exact: true });
  const currentTurn = identity.getByText("Current turn");
  const qr = page.getByRole("group", { name: "Rejoin the room" }).getByRole("img", { name: /QR code/ });

  for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    for (const element of [label, name, pronouns, holding, currentTurn, qr]) {
      await expect(element).toBeInViewport({ ratio: 1 });
    }
    const labelBox = (await label.boundingBox())!;
    const nameBox = (await name.boundingBox())!;
    const pronounBox = (await pronouns.boundingBox())!;
    expect(nameBox.y - labelBox.y - labelBox.height).toBeGreaterThanOrEqual(9);
    expect(pronounBox.y - nameBox.y - nameBox.height).toBeGreaterThanOrEqual(8);
  }
  await expect(currentTurn).toContainText("Maya");
  expect(apiRequests).toEqual([]);
});

test("the room announces a voluntary shield move and keeps the shield shown after a forced pass", async ({ page }) => {
  await openBoard(page);
  const state = snapshot(21, 105, "maya");
  const round2 = {
    ...state,
    phase: "round2",
    gifts: state.gifts.map(gift => gift.id === "lamp" ? { ...gift, state: "Shielded", holderName: "Lee" } : gift),
    round2: { shieldGiftId: "lamp", order: ["maya", "lee", "jo"] },
  };
  await publish(page, round2, undefined, undefined, [event(105, "SHIELD_MOVED", { toGiftId: "lamp" })]);
  const shield = page.locator(".board-live__shield");
  await expect(shield).toContainText("Shield moved to Lee · Lamp");

  const afterForced = { ...round2, version: 22, eventCursor: 106, scheduledPlayerId: "jo", decisionPlayerId: "jo" };
  await publish(page, afterForced, undefined, undefined, [event(106, "DECISION_RESOLVED", { action: "forced-zero-tokens", shieldMoved: false })]);
  await expect(page.getByRole("heading", { name: "Jo" })).toBeVisible();
  await expect(shield).toContainText("Shield with Lee · Lamp");
});

test("the room follows the host's roll result, odds reveal and lock updates", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const defense = snapshot(21, 104, "lee");
  await publish(page, defense, rollStage);

  const roll = stage(page, "roll");
  await expect(roll).toContainText("Checking for a defensive lock");
  await expect(roll).toContainText("98.2% defensive lock odds");
  await expect(stage(page, "offer")).toHaveCount(0);
  // The host owns the timer, so the room clock alone cannot resolve a roll.
  await page.clock.runFor(2_000);
  await expect(roll).toBeVisible();
  await expect(stage(page, "offer")).toHaveCount(0);
  await publish(page, defense, offerStage);
  const offer = stage(page, "offer");
  await expect(offer).toContainText("Lee can lock Lamp");
  await expect(offer).toContainText("Lock or allow the swap?");

  const swapped = snapshot(22, 109, "lee", true);
  await publish(page, swapped, allowedStage);
  const allowed = stage(page, "swap-allowed");
  await expect(allowed).toContainText("Swap allowed");
  await expect(allowed).toContainText("Lee allowed the swap.");
  await expect(offer).toHaveCount(0);
  await page.clock.runFor(12_000);
  await expect(allowed).toBeVisible();
  await expect(stage(page, "increase")).toHaveCount(0);

  await publish(page, swapped, increaseStage, await page.evaluate(() => Date.now() + 2_000));
  const increase = stage(page, "increase");
  const rolling = increase.locator('[data-room-odds-roll="rolling"]');
  const settled = increase.locator('[data-room-odds-roll="settled"]');
  await expect(rolling).toBeVisible();
  await expect(settled).toHaveCount(0);
  for (let sample = 0; sample < 3; sample += 1) {
    await expect(rolling).toHaveText(/^\+\d+\.\d percentage points$/);
    const points = Number.parseFloat(await rolling.innerText());
    expect(points).toBeGreaterThanOrEqual(1);
    expect(points).toBeLessThanOrEqual(3);
    await page.clock.runFor(500);
  }
  await page.clock.runFor(499);
  await expect(rolling).toBeVisible();
  await expect(settled).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(settled).toHaveText("+2.7 percentage points");
  await expect(increase).not.toContainText("100.0%");
  await expect(increase.locator(".board-take__icon--closed")).toHaveCount(0);
  await expect(stage(page, "locked")).toHaveCount(0);
  await page.clock.runFor(12_000);
  await expect(increase).toBeVisible();
  await publish(page, swapped, oddsStage);
  await expect(stage(page, "odds")).toContainText("100.0%");
  await expect(stage(page, "locked")).toHaveCount(0);
  await publish(page, swapped, lockStage);
  const lock = stage(page, "locked");
  await expect(lock).toContainText("Take lock");
  await expect(lock.locator(".board-take__icon--closed")).toBeVisible();
  await expect(lock).toContainText("Maya keeps Lamp");
  await page.clock.runFor(12_000);
  await expect(lock).toBeVisible();
  await publish(page, snapshot(23, 111, "lee", true));
  await expect(lock).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Lee" })).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test("a missed defensive lock stays visible until the host starts the odds change", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const swapped = snapshot(21, 104, "lee", true);
  await publish(page, swapped, rollStage);
  await expect(stage(page, "roll")).toBeVisible();
  await publish(page, swapped, missStage);
  const result = stage(page, "roll-result");
  await expect(result).toContainText("No defensive lock");
  await expect(result).toContainText("The swap goes through.");
  await expect(stage(page, "offer")).toHaveCount(0);
  await page.clock.runFor(12_000);
  await expect(result).toBeVisible();
  await expect(stage(page, "increase")).toHaveCount(0);

  await publish(page, swapped, increaseStage, await page.evaluate(() => Date.now() + 2_000));
  const increase = stage(page, "increase");
  await expect(increase.locator('[data-room-odds-roll="rolling"]')).toBeVisible();
  await expect(result).toHaveCount(0);
  expect(apiRequests).toEqual([]);
});

test("the room animates a zero increase and waits to reveal zero lock odds", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const swapped = snapshot(21, 104, "lee");
  await publish(page, swapped, {
    kind: "increase", key: "zero-increase", giftName: "Lamp", beforePercent: 0, afterPercent: 0, increasePoints: 0,
  }, await page.evaluate(() => Date.now() + 2_000));
  const increase = stage(page, "increase");
  const rolling = increase.locator('[data-room-odds-roll="rolling"]');
  const settled = increase.locator('[data-room-odds-roll="settled"]');
  await expect(rolling.locator(".board-take__increase-pulse span").first()).toHaveCSS("animation-name", "board-take-pulse");
  await expect(increase).not.toContainText("percentage points");
  await page.clock.runFor(1_999);
  await expect(rolling).toBeVisible();
  await page.clock.runFor(1);
  await expect(settled).toHaveText("0.0 percentage points");
  await expect(stage(page, "odds")).toHaveCount(0);
  await publish(page, swapped, { kind: "odds", key: "zero-odds", giftName: "Lamp", afterPercent: 0 });
  await expect(stage(page, "odds")).toContainText("0.0%");
  expect(apiRequests).toEqual([]);
});

test("the host waits for the zero increase animation before offering the odds reveal", async ({ page }) => {
  const committed = snapshot(21, 104, "lee");
  const presentation = { version: committed.version, index: 0, stages: [
    missStage,
    { kind: "increase", key: "zero-increase", giftName: "Lamp", beforePercent: 0, afterPercent: 0, increasePoints: 0 },
    { kind: "odds", key: "zero-odds", giftName: "Lamp", afterPercent: 0 },
  ] };
  await page.clock.install({ time: new Date(timestamp) });
  await page.clock.pauseAt(new Date("2026-12-14T18:01:00.000Z"));
  await page.addInitScript(({ gameId, presentation }) => {
    localStorage.setItem("elephant-host-last-game", gameId);
    sessionStorage.setItem(`elephant-host-presentation-${gameId}`, JSON.stringify(presentation));
  }, { gameId, presentation });
  await page.route(`**/api/host/games/${gameId}/snapshot`, (route) => route.fulfill({
    json: { snapshot: committed, publicBoard: committed },
  }));
  await page.goto("/?view=host");
  const showChange = page.getByRole("button", { name: "Show lock odds change", exact: true });
  const showOdds = page.getByRole("button", { name: "Show new odds", exact: true });
  await expect(showChange).toBeEnabled();
  await showChange.dispatchEvent("click");
  await expect(page.getByText("Rolling the odds increase…", { exact: true })).toBeVisible();
  await page.clock.runFor(1_999);
  await expect(showOdds).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(showOdds).toBeEnabled();
});

test("an ordinary host trade shows its odds stages without a defensive roll or duplicate swap announcement", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const traded = snapshot(21, 104, undefined, true);
  await publish(page, traded, { kind: "host-trade", key: "trade", giftName: "Lamp" }, undefined, [
    event(102, "SWAP_COMPLETED", { attackerId: "maya", targetGiftId: "lamp", target: { kind: "host", giftId: "lamp" } }),
    event(103, "LOCK_ODDS_CHANGED", { giftId: "lamp", trigger: "successful-host-take" }),
  ]);
  const trade = stage(page, "host-trade");
  await expect(trade).toContainText("Host trade complete");
  await expect(trade).toContainText("The turn ends here.");
  await expect(stage(page, "roll")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Waiting for the next draw" })).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect(trade).toBeVisible();

  await publish(page, traded, increaseStage, await page.evaluate(() => Date.now() + 2_000));
  await expect(stage(page, "increase").locator('[data-room-odds-roll="rolling"]')).toBeVisible();
  await page.clock.runFor(2_000);
  await expect(stage(page, "increase").locator('[data-room-odds-roll="settled"]')).toHaveText("+2.7 percentage points");
  await publish(page, traded, oddsStage);
  await expect(stage(page, "odds")).toContainText("100.0%");
  await publish(page, traded, lockStage);
  await expect(stage(page, "locked")).toContainText("Take lock");
  await publish(page, traded);
  await expect(stage(page, "locked")).toHaveCount(0);
  await expect(page.getByText("Swap complete", { exact: true })).toHaveCount(0);
  expect(apiRequests).toEqual([]);
});

test("the room calculates draw weights locally and freezes them during a pause", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const started = {
    ...snapshot(21, 105), paused: false, asOf: timestamp,
    round3: { weights: [
      { playerId: "maya", passStatus: "awaiting-draw", weight: 1, activeWaitMilliseconds: 0 },
      { playerId: "lee", passStatus: "awaiting-draw", weight: 1.25, activeWaitMilliseconds: 75_000 },
    ] },
  };
  await publish(page, started);
  const draw = page.getByRole("complementary", { name: "Awaiting draw" });
  const weights = draw.locator(".board-initiative__weight");
  await expect(weights).toHaveText(["1.00×", "1.25×"]);
  await page.clock.runFor(30_000);
  await expect(weights).toHaveText(["1.10×", "1.35×"]);

  const paused = {
    ...started, version: 22, eventCursor: 106, paused: true, asOf: "2026-12-14T18:00:30.000Z",
    round3: { weights: started.round3.weights.map((row) => ({
      ...row, weight: row.weight + 0.1, activeWaitMilliseconds: row.activeWaitMilliseconds + 30_000,
    })) },
  };
  await publish(page, paused);
  await expect(page.getByRole("heading", { name: "Game paused" })).toBeVisible();
  await page.clock.runFor(30_000);
  await expect(weights).toHaveText(["1.10×", "1.35×"]);
  expect(apiRequests).toEqual([]);
});

test("a newer host snapshot interrupts the presentation and rejects late stages", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const previous = snapshot(21, 109, "lee", true);
  await publish(page, previous, increaseStage);
  await expect(stage(page, "increase")).toBeVisible();

  await publish(page, snapshot(22, 111, "jo", true));
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Jo" })).toBeVisible();
  await expect(page.locator("[data-room-stage]")).toHaveCount(0);
  await page.evaluate(({ name, gameId, previous, late, lockStage }) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("[data-room-stage]")) document.documentElement.dataset.staleRoomStage = "true";
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const publisher = new BroadcastChannel(name);
    publisher.postMessage({ type: "snapshot", gameId, snapshot: previous, takeStage: lockStage });
    publisher.postMessage({ type: "events", gameId, version: 21, events: [late] });
    publisher.close();
  }, { name: channelName, gameId, previous, lockStage, late: event(109, "GIFT_LOCKED", { playerId: "maya", giftId: "lamp", cause: "take" }) });
  await page.clock.runFor(3_000);
  await expect(page.locator("[data-room-stage]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-stale-room-stage", "true");
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Jo" })).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test("the room announces a committed Undo and restores the previous turn prompt", async ({ page }) => {
  const apiRequests = await openBoard(page);
  await publish(page, snapshot(21, 104, "lee", true), allowedStage);
  await expect(stage(page, "swap-allowed")).toBeVisible();

  const restored = snapshot(22, 105, "lee");
  await publish(page, restored, undefined, undefined, [event(105, "HOST_ACTION_UNDONE", {
    originalCommandId: "allow-swap", originalEventId: "event-104", actionLabel: "Allow swap", publicSummary: "Host undid Allow swap",
  })]);
  const announcement = page.getByRole("status").filter({ hasText: "Host undid Allow swap" });
  const actor = page.getByRole("region", { name: "Acting now" });
  await expect(announcement).toBeVisible();
  await expect(stage(page, "swap-allowed")).toHaveCount(0);
  await expect(actor.getByRole("heading", { name: "Lee" })).toBeVisible();
  await expect(actor.getByText("Lamp", { exact: true })).toBeVisible();
  await page.clock.runFor(2_000);
  await expect(announcement).toHaveCount(0);
  expect(apiRequests).toEqual([]);
});

test("the new pass splash explains the odds boost and keeps the rejoin QR until the host clears it", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const newPass = { ...snapshot(21, 104), round3: { cycle: 2 } };
  const pass = page.getByRole("heading", { name: "Pass 2", exact: true });
  const cooldown = page.getByText("Most odds gained in a swap chain cool off at turn end. A host trade keeps the full gains on unlocked gifts.", { exact: true });
  const qr = page.getByRole("group", { name: "Rejoin the room" }).getByRole("img", { name: /QR code/ });
  await expect(cooldown).toHaveCount(0);

  await publish(page, newPass, { kind: "initiative-reset", key: "pass:2", pass: 2 });
  await expect(pass).toBeVisible();
  await expect(page.getByText("Everyone still trading can be drawn again.", { exact: true })).toBeVisible();
  await expect(page.getByText(/Base lock odds rise.*start the new pass with higher odds/)).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/The base is the floor.*cool off when that turn ends/)).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/keep their full gains, then get the pass boost/)).toBeInViewport({ ratio: 1 });
  await expect(qr).toBeInViewport({ ratio: 1 });
  await page.clock.runFor(12_000);
  await expect(pass).toBeVisible();

  await publish(page, newPass);
  await expect(pass).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Waiting for the next draw", exact: true })).toBeVisible();
  await expect(cooldown).toBeVisible();
  await expect(qr).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test("the room explains why trading ended and reveals both Mystery Box holders", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const apiRequests = await openBoard(page);
  const initial = snapshot(21, 104);
  const closed = {
    ...initial,
    phase: "reveal",
    players: initial.players.map((player) => player.id === "lee"
      ? { ...player, giftId: "box-red" }
      : { ...player, status: "locked" }),
    gifts: [
      ...initial.gifts.filter((gift) => gift.id !== "lamp"),
      { id: "box-red", name: "Mystery Box Red", color: "red", kind: "box", holderId: "lee", holder: { kind: "player", playerId: "lee", name: "Lee" }, state: "Always unlocked" },
      { id: "box-blue", name: "Mystery Box Blue", color: "blue", kind: "box", holderId: "", holder: { kind: "host", slotId: "host-b" }, state: "Always unlocked" },
    ],
    settlement: { revealed: false },
  };
  await publish(page, closed);
  const reason = page.getByText("Trading is over. Everyone has locked a gift or is holding a Mystery Box.", { exact: true });
  const surveyReminder = page.getByText("Please complete the optional survey in ELEPHANT+ on your phone.", { exact: true });
  const redCard = page.getByRole("article", { name: "Red Mystery Box" });
  const blueCard = page.getByRole("article", { name: "Blue Mystery Box" });
  await expect(page.getByRole("heading", { name: "Waiting for the Mystery Box reveal" })).toBeVisible();
  await expect(reason).toBeVisible();
  await expect(redCard).toHaveCount(0);
  await expect(blueCard).toHaveCount(0);
  await expect(surveyReminder).toHaveCount(0);

  const revealed = {
    ...closed, version: 22, eventCursor: 106,
    settlement: { revealed: true, zonkColor: "red", zonkHolder: { kind: "player", playerId: "lee" } },
  };
  await publish(page, revealed);
  await expect(reason).toBeVisible();
  await expect(redCard).toContainText("Zonk");
  await expect(redCard).toContainText("Held by Lee");
  await expect(blueCard).toContainText("Good prize");
  await expect(blueCard).toContainText("Held by Host");
  await expect(surveyReminder).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("No direct pool winner", { exact: true })).toBeInViewport({ ratio: 1 });

  await publish(page, { ...revealed, phase: "finished", version: 23 });
  await expect(page.getByText("Game over", { exact: true })).toBeVisible();
  await expect(surveyReminder).toBeInViewport({ ratio: 1 });
  expect(apiRequests).toEqual([]);
});

test("the room directory filters gifts and Round 3 players and yields to a committed action", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const round2 = snapshot(21, 104, "maya");
  round2.phase = "round2";
  round2.gifts[0]!.state = "Shielded";
  await publish(page, round2);
  await expect(page.getByText("Round 2", { exact: true })).toBeVisible();

  const browse = page.getByRole("button", { name: "Browse gifts and players" });
  const directory = page.getByRole("main", { name: "Room directory" });
  const gifts = directory.getByRole("list", { name: "Gifts" });
  const players = directory.getByRole("list", { name: "Players" });
  const availability = directory.getByRole("group", { name: "Gift availability" });
  const tradingStatus = directory.getByRole("group", { name: "Player trading status" });
  const qr = page.getByRole("group", { name: "Rejoin the room" }).getByRole("img", { name: /QR code/ });

  await browse.click();
  await expect(availability.getByRole("button", { name: "Both", pressed: true })).toBeVisible();
  await expect(gifts.getByRole("listitem")).toHaveCount(3);
  await availability.getByRole("button", { name: "Unavailable", exact: true }).click();
  await expect(gifts.getByRole("listitem")).toHaveCount(1);
  await expect(gifts.getByText("Lamp", { exact: true })).toBeVisible();
  await expect(gifts.getByRole("img", { name: "Shielded" })).toBeVisible();
  await availability.getByRole("button", { name: "Available", exact: true }).click();
  await expect(gifts.getByRole("listitem")).toHaveCount(2);
  await expect(gifts.getByText("Lamp", { exact: true })).toHaveCount(0);
  await directory.getByRole("button", { name: "Players", exact: true }).click();
  await expect(players.getByRole("listitem")).toHaveCount(3);
  await expect(tradingStatus).toHaveCount(0);
  await expect(qr).toBeVisible();

  await publish(page, snapshot(22, 107, "jo", true));
  const acting = page.getByRole("region", { name: "Acting now" });
  await expect(directory).toHaveCount(0);
  await expect(acting.getByRole("heading", { name: "Jo" })).toBeVisible();
  await browse.click();
  await directory.getByRole("button", { name: "Players", exact: true }).click();
  const lockedRow = players.getByRole("listitem").filter({ hasText: "Maya" });
  await expect(lockedRow).toHaveClass("board-directory__player--locked");
  await expect(lockedRow.getByText("Locked", { exact: true })).toBeVisible();
  await tradingStatus.getByRole("button", { name: "Locked", exact: true }).click();
  await expect(players.getByRole("listitem")).toHaveCount(1);
  await expect(players.getByText("Maya", { exact: true })).toBeVisible();
  await tradingStatus.getByRole("button", { name: "Still trading", exact: true }).click();
  await expect(players.getByRole("listitem")).toHaveCount(2);
  await expect(players.getByText("Jo", { exact: true })).toBeVisible();
  await expect(players.getByText("Maya", { exact: true })).toHaveCount(0);
  await tradingStatus.getByRole("button", { name: "Both", exact: true }).click();
  await expect(players.getByRole("listitem")).toHaveCount(3);
  await expect(qr).toBeVisible();
  await page.getByRole("button", { name: "Back to live" }).click();
  await expect(acting.getByRole("heading", { name: "Jo" })).toBeVisible();
  expect(apiRequests).toEqual([]);
});
