import { expect, test, type Page } from "@playwright/test";

const gameId = "room-take-rehearsal";
const timestamp = "2026-12-14T18:00:00.000Z";
const channelName = `elephant-board-${gameId}`;

function snapshot(version: number, eventCursor: number, decisionPlayerId: string, lampWasTaken = false) {
  const lampHolder = lampWasTaken ? "maya" : "lee";
  return {
    gameId,
    code: "REHEARSE",
    phase: "round3",
    version,
    eventCursor,
    scheduledPlayerId: "maya",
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

const lampTarget = { kind: "player", playerId: "lee", giftId: "lamp" };
const defenseEvents = [
  event(101, "TAKE_ATTEMPTED", { attackerId: "maya", target: lampTarget, handedGiftId: "puzzle" }),
  event(102, "DEFENSE_ROLLED", { attackerId: "maya", defenderId: "lee", giftId: "lamp", probability: 0.982, roll: 0.14, hit: true }),
  event(103, "DEFENSIVE_DECISION_OFFERED", { defenderId: "lee", attackerId: "maya", targetGiftId: "lamp", choices: ["lock", "allow"] }),
];
const takeEvents = [
  event(105, "DEFENSIVE_DECISION_RESOLVED", { choice: "allow", defenderId: "lee", attackerId: "maya", targetGiftId: "lamp" }),
  event(106, "SWAP_COMPLETED", { attackerId: "maya", displacedPlayerId: "lee", target: lampTarget, targetGiftId: "lamp", handedGiftId: "puzzle" }),
  event(107, "LOCK_ODDS_CHANGED", { giftId: "lamp", trigger: "successful-player-take", before: 98.2, increase: 2.7, after: 100.9 }),
  event(108, "GIFT_LOCKED", { playerId: "maya", giftId: "lamp", cause: "take", lockOdds: 100.9 }),
];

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

async function publish(page: Page, state: ReturnType<typeof snapshot>, events: ReturnType<typeof event>[] = []) {
  await page.evaluate(({ name, state, events }) => {
    const publisher = new BroadcastChannel(name);
    publisher.postMessage({ type: "snapshot", gameId: state.gameId, snapshot: state });
    if (events.length) publisher.postMessage({ type: "events", gameId: state.gameId, version: state.version, events });
    publisher.close();
  }, { name: channelName, state, events });
}

function stage(page: Page, type: string) {
  return page.getByRole("status").and(page.locator(`[data-room-stage="${type}"]`));
}

test("the room stages a recorded defensive roll, offer, and locked take", async ({ page }) => {
  const apiRequests = await openBoard(page);
  await publish(page, snapshot(21, 104, "lee"), defenseEvents);

  const roll = stage(page, "roll");
  await expect(roll).toContainText("Checking for a defensive lock");
  await expect(roll).toContainText("Defensive lock offered");
  await expect(roll).toContainText("98.2% defensive lock odds");
  await expect(stage(page, "offer")).toHaveCount(0);
  await page.clock.runFor(1_200);
  const offer = stage(page, "offer");
  await expect(offer).toContainText("Lee can lock Lamp");
  await expect(offer).toContainText("Lock or allow the swap?");

  await publish(page, snapshot(22, 109, "lee", true), takeEvents);
  const increase = stage(page, "increase");
  await expect(increase).toContainText("+2.7 percentage points");
  await expect(increase).toContainText("100.0%");
  await expect(increase.locator(".board-take__icon--closed")).toHaveCount(0);
  await expect(stage(page, "locked")).toHaveCount(0);
  await page.clock.runFor(1_200);
  const lock = stage(page, "locked");
  await expect(lock).toContainText("Take lock");
  await expect(lock.locator(".board-take__icon--closed")).toBeVisible();
  await expect(lock).toContainText("Maya keeps Lamp");
  await page.clock.runFor(1_200);
  await expect(lock).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Lee" })).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test("a newer host snapshot interrupts the presentation and rejects late stages", async ({ page }) => {
  const apiRequests = await openBoard(page);
  await publish(page, snapshot(21, 109, "lee", true), takeEvents);
  await expect(stage(page, "increase")).toBeVisible();

  await publish(page, snapshot(22, 111, "jo", true));
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Jo" })).toBeVisible();
  await expect(page.locator("[data-room-stage]")).toHaveCount(0);
  await page.evaluate(({ name, gameId, late }) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("[data-room-stage]")) document.documentElement.dataset.staleRoomStage = "true";
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const publisher = new BroadcastChannel(name);
    publisher.postMessage({ type: "events", gameId, version: 21, events: [late] });
    publisher.close();
  }, { name: channelName, gameId, late: event(109, "GIFT_LOCKED", { playerId: "maya", giftId: "lamp", cause: "take" }) });
  await page.clock.runFor(3_000);
  await expect(page.locator("[data-room-stage]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-stale-room-stage", "true");
  await expect(page.getByRole("region", { name: "Acting now" }).getByRole("heading", { name: "Jo" })).toBeVisible();
  expect(apiRequests).toEqual([]);
});
