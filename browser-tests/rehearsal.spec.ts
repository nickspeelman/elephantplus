import { expect, test, type Page } from "@playwright/test";
import { verifyExportLedger } from "../src/worker/replay";

function answer(host: Page, button: string | RegExp) {
  return Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/commands") && response.request().method() === "POST"),
    host.getByRole("button", { name: button, exact: typeof button === "string" }).click(),
  ]).then(async ([response]) => {
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  });
}

test("complete game from host, phone and reconnected room windows", async ({ page: host, browser }) => {
  const errors: string[] = [];
  const monitor = (page: Page) => page.on("pageerror", (error) => errors.push(error.message));
  monitor(host);
  const roomRequests: string[] = [];
  host.on("popup", (page) => {
    monitor(page);
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) roomRequests.push(request.url());
    });
  });
  await host.goto("/?view=host");
  await host.getByLabel("Host password").fill(process.env.ELEPHANT_SMOKE_PASSWORD ?? "rehearsal");
  await host.getByRole("button", { name: "Sign in", exact: true }).click();

  const [createdResponse] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/api/host/games") && response.request().method() === "POST"),
    host.getByRole("button", { name: "Create a game" }).click(),
  ]);
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json();
  const joinUrl: string = created.snapshot.game.joinUrl;
  expect(new URL(joinUrl).hash).toBe("");
  const [room] = await Promise.all([
    host.waitForEvent("popup"),
    host.getByRole("button", { name: "Open room board" }).click(),
  ]);
  await expect(room.getByRole("img", { name: /QR/i })).toBeVisible();
  const [boxSetup] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/box-setup")),
    host.getByRole("button", { name: "Show private box assignment" }).click(),
  ]);
  expect(boxSetup.ok()).toBe(true);
  const boxContents = (await boxSetup.json()).contents;
  const zonkColor = boxContents.red === "zonk" ? "red" : "blue";
  await expect(host.getByText("Private box assignment", { exact: true })).toBeVisible();
  await expect(room.getByText("Private box assignment", { exact: true })).toHaveCount(0);
  await host.getByRole("button", { name: "Hide box assignment" }).click();

  const seats = [["Maya", "she/her"], ["Lee", "they/them"], ["Jo", "he/him"]];
  const phones: Page[] = [];
  for (const [name, pronouns] of seats) {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    phones.push(phone);
    monitor(phone);
    await phone.goto(joinUrl);
    await phone.getByLabel("Your display name").fill(name);
    await expect(phone.getByRole("button", { name: "Join game" })).toBeDisabled();
    await phone.getByLabel("Your pronouns").fill(pronouns);
    await phone.getByRole("button", { name: "Join game" }).click();
    await expect(phone.getByRole("heading", { name: /You.re in/ })).toBeVisible();
  }
  const phone = phones[0]!;
  await phone.reload();
  await expect(phone.getByRole("heading", { name: /You.re in/ })).toBeVisible();
  for (const [name] of seats) await expect(room.getByText(name, { exact: true })).toBeVisible();
  const sampleImage = await phone.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 360;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#404080";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const fixturePhoto = { name: "rehearsal.png", mimeType: "image/png", buffer: Buffer.from(sampleImage, "base64") };
  const [portrait] = await Promise.all([
    phone.waitForResponse((response) => response.url().endsWith("/photo") && response.request().method() === "PUT"),
    phone.getByLabel("Add your photo", { exact: true }).setInputFiles(fixturePhoto),
  ]);
  expect(portrait.ok()).toBe(true);
  expect(await portrait.json()).toMatchObject({ width: 256, height: 192 });
  await expect(room.locator('[aria-label="Maya photo"] img')).toHaveAttribute("src", /^data:image\/jpeg/);
  await phone.getByRole("button", { name: "Remove photo" }).click();
  await expect(room.locator('[aria-label="Maya photo"] img')).toHaveCount(0);
  await answer(host, "Freeze roster & start Round 1");
  await expect(room.getByRole("img", { name: /QR/i })).toHaveCount(0);

  for (const name of ["Lamp", "Puzzle", "Blanket"]) {
    const called = await answer(host, "Call next opener");
    await host.getByLabel("Wrapped gift").selectOption({ index: 1 });
    await host.getByLabel("Revealed gift name").fill(name);
    const [opened] = await Promise.all([
      host.waitForResponse((response) => response.url().endsWith("/commands") && response.request().method() === "POST"),
      host.getByLabel("Revealed gift name").press("Enter"),
    ]);
    expect(opened.ok(), await opened.text()).toBe(true);
    if (name === "Lamp") {
      const opener = called.publicBoard.players.find((player: { id: string }) => player.id === called.snapshot.host.decisionPlayerId);
      const openerPhone = phones[seats.findIndex(([displayName]) => displayName === opener.name)]!;
      await openerPhone.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(openerPhone.getByRole("heading", { name: "Add a photo of Lamp" })).toBeVisible();
      const [giftPhoto] = await Promise.all([
        openerPhone.waitForResponse((response) => /\/gifts\/[^/]+\/photo$/.test(response.url()) && response.request().method() === "PUT"),
        openerPhone.getByLabel("Add gift photo", { exact: true }).setInputFiles(fixturePhoto),
      ]);
      expect(giftPhoto.ok()).toBe(true);
    }
  }
  let state = await answer(host, "Start Round 2");
  const beforeSwap = state.publicBoard.gifts.find((gift: { name: string }) => gift.name === "Lamp");
  const targetRows = host.locator("button.gift-row--button");
  const firstTarget = beforeSwap.holderId === state.snapshot.round2.scheduledPlayerId
    ? targetRows.first() : targetRows.filter({ hasText: "Lamp" });
  await firstTarget.click();
  state = await answer(host, "Swap");
  expect(state.snapshot.round2.scheduledPlayerId).not.toBe(state.snapshot.round2.decidingPlayerId);
  const afterSwap = state.publicBoard.gifts.find((gift: { id: string }) => gift.id === beforeSwap.id);
  expect(afterSwap.holderId).not.toBe(beforeSwap.holderId);
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  const photographedGift = phone.locator(".gift-row").filter({ hasText: "Lamp" });
  await expect(photographedGift).toContainText(afterSwap.holderName);
  await expect(photographedGift.locator("img")).toHaveAttribute("src", /^data:image\/jpeg/);
  while (state.snapshot.game.phase === "round2") state = await answer(host, "Pass");

  state = await answer(host, "Draw next scheduled player");
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByText(/Last checked/)).toBeVisible();
  await phone.getByRole("tab", { name: "Players" }).click();
  await expect(phone.getByText(/Draw weight/).first()).toBeVisible();
  const pick = phone.getByLabel("Pick 1", { exact: true });
  await pick.selectOption({ index: 1 });
  await expect(phone.getByText(/Saved|Placed/).first()).toBeVisible();
  await pick.selectOption("");
  await expect(pick).toHaveValue("");
  await expect(phone.getByRole("button", { name: "Pass and lock", exact: true })).toHaveCount(0);

  // A real server roll can hit or miss. Either result is committed for the room.
  await host.locator("button.gift-row--button").filter({ hasText: /Lamp|Puzzle|Blanket/ }).first().click();
  state = await answer(host, "Take");
  const pending = state.snapshot.host.pendingDefense;
  await expect(room.getByText("Take attempted", { exact: true })).toBeVisible();
  await expect(room.getByText(pending ? "Defensive lock offer!" : /No defensive lock/)).toBeVisible();
  await host.reload();
  await room.reload();
  await expect(room.locator("h1")).toContainText(state.publicBoard.prompt);
  if (pending) {
    await expect(host.getByRole("button", { name: "Allow swap" })).toBeVisible();
    state = await answer(host, "Allow swap");
  }

  const boxRecipient = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.host.decisionPlayerId);
  const bettorIndex = seats.findIndex(([name], index) => name !== boxRecipient.name && index !== 0);
  expect(bettorIndex).toBeGreaterThanOrEqual(0);
  const winningPhone = phones[bettorIndex]!;
  await winningPhone.getByRole("button", { name: "Refresh", exact: true }).click();
  await winningPhone.getByLabel("Pick 1", { exact: true }).selectOption(boxRecipient.id);
  await expect(winningPhone.getByText(/Saved · Placed/)).toBeVisible();
  await host.locator("button.gift-row--button").filter({ hasText: new RegExp(`Mystery Box ${zonkColor}`, "i") }).click();
  state = await answer(host, "Take");

  for (let guard = 0; state.snapshot.game.phase === "round3" && guard < 20; guard += 1) {
    const actions: string[] = state.snapshot.host.legalActions;
    if (actions.includes("DRAW_ROUND_3")) state = await answer(host, "Draw next scheduled player");
    else if (actions.includes("PASS_AND_LOCK")) state = await answer(host, "Pass and lock");
    else if (actions.includes("PASS_AND_PLAY")) state = await answer(host, "Pass and play");
    else if (actions.includes("RESOLVE_DEFENSE_ALLOW")) state = await answer(host, "Allow swap");
    else throw new Error(`Unexpected host actions ${actions.join(", ")}`);
  }
  expect(state.snapshot.game.phase).toBe("reveal");
  state = await answer(host, "Reveal Red and Blue");
  await expect(room.getByRole("heading", { name: /boxes are open/i })).toBeVisible();
  await expect(room.getByText(`${seats[bettorIndex]![0]} made the earliest uninterrupted correct pick.`)).toBeVisible();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await phone.getByRole("button", { name: "Give feedback" }).click();
  await phone.getByLabel("Somewhat happy", { exact: true }).check();
  await phone.getByRole("button", { name: "Submit feedback" }).click();
  await expect(phone.getByText(/saved privately/i)).toBeVisible();

  state = await answer(host, /Award Mystery Box/i);
  expect(state.snapshot.game.phase).toBe("finished");
  const download = host.waitForEvent("download", { timeout: 10_000 }).catch(() => undefined);
  const [exportResponse] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/export")),
    host.getByRole("button", { name: "Export game history" }).click(),
  ]);
  expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
  const downloaded = await download;
  if (!downloaded) {
    throw new Error("Successful export did not trigger a browser download.");
  }
  expect(downloaded.suggestedFilename()).toMatch(/^elephant-plus-.+\.json$/);
  const replay = verifyExportLedger(await exportResponse.json());
  expect(replay.projection.settlement?.poolWinnerId).toBe(state.snapshot.settlement.poolWinnerId);
  expect(replay.projection.settlement?.prizeGiftId).toBe(state.snapshot.settlement.prizeGiftId);
  expect(roomRequests).toEqual([]);
  expect(errors).toEqual([]);
  await Promise.all(phones.map((page) => page.close()));
});
