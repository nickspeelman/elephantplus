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

async function publish(page: Page, state: ReturnType<typeof snapshot>, takeStage?: BoardTakeStage | InitiativeResetStage, takeStageEndsAt?: number) {
  await page.evaluate(({ name, state, takeStage, takeStageEndsAt }) => {
    const publisher = new BroadcastChannel(name);
    publisher.postMessage({ type: "snapshot", gameId: state.gameId, snapshot: state, takeStage, takeStageEndsAt });
    publisher.close();
  }, { name: channelName, state, takeStage, takeStageEndsAt });
}

function stage(page: Page, type: string) {
  return page.getByRole("status").and(page.locator(`[data-room-stage="${type}"]`));
}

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

test("the room keeps the rejoin QR on the new pass splash until the host clears it", async ({ page }) => {
  const apiRequests = await openBoard(page);
  const newPass = { ...snapshot(21, 104), round3: { cycle: 2 } };
  const pass = page.getByRole("heading", { name: "Pass 2", exact: true });
  const qr = page.getByRole("group", { name: "Rejoin the room" }).getByRole("img", { name: /QR code/ });

  await publish(page, newPass, { kind: "initiative-reset", key: "pass:2", pass: 2 });
  await expect(pass).toBeVisible();
  await expect(page.getByText("Everyone still trading can be drawn again.", { exact: true })).toBeVisible();
  await expect(qr).toBeVisible();
  await page.clock.runFor(12_000);
  await expect(pass).toBeVisible();

  await publish(page, newPass);
  await expect(pass).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Waiting for the next draw", exact: true })).toBeVisible();
  await expect(qr).toBeVisible();
  expect(apiRequests).toEqual([]);
});
