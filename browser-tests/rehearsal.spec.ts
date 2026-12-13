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

async function expectPageFitsPhone(page: Page) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".player-row, .gift-row, .player-tabs"));
    return Math.max(root.scrollWidth - root.clientWidth, ...rows.map((row) => row.scrollWidth - row.clientWidth));
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function saveCrop(page: Page) {
  await expect(page.getByRole("heading", { name: "Crop photo", exact: true })).toBeVisible();
  await expectPageFitsPhone(page);
  const [response] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/photo") && response.request().method() === "PUT"),
    page.getByRole("button", { name: "Save photo", exact: true }).click(),
  ]);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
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
  for (const [index, [name, pronouns]] of seats.entries()) {
    const phone = await browser.newPage({ viewport: { width: index === 0 ? 320 : 390, height: 640 }, isMobile: true, hasTouch: true });
    phones.push(phone);
    monitor(phone);
    await phone.goto(joinUrl);
    await phone.getByLabel("Your display name").fill(name);
    await expectPageFitsPhone(phone);
    await expect(phone.getByRole("button", { name: "Join game" })).toBeDisabled();
    await phone.getByLabel("Your pronouns").fill(pronouns);
    await phone.getByRole("button", { name: "Join game" }).click();
    await expect(phone.getByRole("heading", { name: /You.re in/ })).toBeVisible();
    await expectPageFitsPhone(phone);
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
  await phone.getByText("Add your optional photo", { exact: true }).click();
  const filePicker = phone.getByLabel("Add your photo", { exact: true });
  const roomPortrait = room.locator('[aria-label="Maya photo"] img');
  await filePicker.setInputFiles(fixturePhoto);
  await expect(phone.getByRole("heading", { name: "Crop photo", exact: true })).toBeVisible();
  await expect(roomPortrait).toHaveCount(0);
  await phone.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(roomPortrait).toHaveCount(0);
  await filePicker.setInputFiles(fixturePhoto);
  await phone.getByRole("slider", { name: "Zoom", exact: true }).fill("1.25");
  expect(await saveCrop(phone)).toMatchObject({ width: 256, height: 256 });
  await expect(roomPortrait).toHaveJSProperty("naturalWidth", 256);
  await expect(roomPortrait).toHaveJSProperty("naturalHeight", 256);
  await expect(phone.locator('[aria-label="Maya photo"] img').first()).toHaveJSProperty("naturalWidth", 256);
  const libraryPhotoSrc = await roomPortrait.getAttribute("src");

  await phone.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => { throw new DOMException("Camera permission denied", "NotAllowedError"); },
    });
  });
  await phone.getByRole("button", { name: "Use camera", exact: true }).click();
  await expect(phone.getByRole("alert")).toContainText("Camera access is blocked");
  await expect(phone.getByLabel("Add your photo", { exact: true })).toBeEnabled();

  await phone.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 360;
        const context = canvas.getContext("2d")!;
        const stream = canvas.captureStream(12);
        const [track] = stream.getVideoTracks();
        const frames = window.setInterval(() => {
          if (track.readyState === "ended") window.clearInterval(frames);
          else {
            context.fillStyle = "#357146";
            context.fillRect(0, 0, canvas.width, canvas.height);
          }
        }, 80);
        return stream;
      },
    });
  });
  await phone.getByRole("button", { name: "Use camera", exact: true }).click();
  const takePhoto = phone.getByRole("button", { name: "Take photo", exact: true });
  await expect(takePhoto).toBeEnabled();
  const preview = phone.locator(".camera-preview video");
  const stream = await preview.evaluateHandle((video: HTMLVideoElement) => video.srcObject as MediaStream);
  await takePhoto.click();
  expect(await saveCrop(phone)).toMatchObject({ width: 256, height: 256 });
  expect(await stream.evaluate((media) => media.getTracks().every((track) => track.readyState === "ended"))).toBe(true);
  await expect(roomPortrait).not.toHaveAttribute("src", libraryPhotoSrc!);
  await expect(roomPortrait).toHaveJSProperty("naturalHeight", 256);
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
      await openerPhone.getByLabel("Add gift photo", { exact: true }).setInputFiles(fixturePhoto);
      expect(await saveCrop(openerPhone)).toMatchObject({ width: 256, height: 256 });
    }
  }
  let state = await answer(host, "Start Round 2");
  const beforeSwap = state.publicBoard.gifts.find((gift: { name: string }) => gift.name === "Lamp");
  await host.getByRole("tab", { name: "Gifts", exact: true }).click();
  const giftDirectory = host.getByRole("tabpanel", { name: "Gifts" });
  await expect(giftDirectory.locator(".gift-row").filter({ hasText: "Lamp" }).locator("img")).toHaveJSProperty("naturalWidth", 256);
  await host.getByRole("tab", { name: "Players", exact: true }).click();
  await expect(host.getByRole("tabpanel", { name: "Players" }).getByText("Maya", { exact: true })).toBeVisible();
  await expect(host.getByRole("button", { name: "Pass", exact: true })).toBeInViewport();
  const taker = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.round2.scheduledPlayerId);
  const myPlayer = state.publicBoard.players.find((player: { name: string }) => player.name === "Maya");
  const takerRow = phone.locator(".player-row").filter({ has: phone.getByText(taker.name, { exact: true }) });
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.locator(".own-status__now")).toContainText(taker.name);
  await expect(phone.locator(".own-status__turn")).toContainText("Your turn");
  await expect(phone.locator(".own-status").getByRole("img", { name: `Swap tokens: ${myPlayer.tokens}` })).toBeVisible();
  await phone.getByRole("tab", { name: "Players", exact: true }).click();
  await expect(takerRow.getByRole("img", { name: `Swap tokens: ${taker.tokens}` })).toHaveCount(1);
  await expect(takerRow.locator(".swap-tokens__icon")).toHaveCount(taker.tokens);
  const targetRows = host.locator("button.gift-row--button");
  const firstTarget = beforeSwap.holderId === state.snapshot.round2.scheduledPlayerId
    ? targetRows.first() : targetRows.filter({ hasText: "Lamp" });
  await firstTarget.click();
  state = await answer(host, "Swap");
  expect(state.snapshot.round2.scheduledPlayerId).not.toBe(state.snapshot.round2.decidingPlayerId);
  const afterSwap = state.publicBoard.gifts.find((gift: { id: string }) => gift.id === beforeSwap.id);
  const decider = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.round2.decidingPlayerId);
  expect(afterSwap.holderId).not.toBe(beforeSwap.holderId);
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.locator(".own-status__now")).toContainText(decider.name);
  await expect(phone.locator(".own-status")).toContainText(/Scheduled turn/);
  await expect(takerRow.locator(".swap-tokens__icon")).toHaveCount(taker.tokens - 1);
  await phone.getByRole("tab", { name: "Gifts", exact: true }).click();
  const photographedGift = phone.locator(".gift-row").filter({ hasText: "Lamp" });
  await expect(photographedGift).toContainText(afterSwap.holderName);
  await expect(photographedGift.locator("img")).toHaveJSProperty("naturalWidth", 256);
  await expect(photographedGift.locator("img")).toHaveCSS("border-radius", "50%");
  await expectPageFitsPhone(phone);
  while (state.snapshot.game.phase === "round2") state = await answer(host, "Pass");

  state = await answer(host, "Draw next scheduled player");
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByText(/Last checked/)).toBeVisible();
  await expect(phone.getByText(/no offer · swap goes through/).first()).toBeVisible();
  await expect(phone.getByText(/stays unlocked if the swap goes through/).first()).toBeVisible();
  await phone.getByRole("tab", { name: "Players" }).click();
  await expect(phone.getByText(/Draw weight/).first()).toBeVisible();
  await expectPageFitsPhone(phone);
  await phone.getByRole("tab", { name: /^Pool/ }).click();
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
  await winningPhone.getByRole("tab", { name: /^Pool/ }).click();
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
  await expect(phone.getByRole("button", { name: "Give feedback" })).toBeVisible();
  await phone.getByRole("tab", { name: "Players", exact: true }).click();

  state = await answer(host, /Award Mystery Box/i);
  expect(state.snapshot.game.phase).toBe("finished");
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByRole("heading", { name: "Game over", exact: true })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Give feedback" })).toBeInViewport();
  await expectPageFitsPhone(phone);
  await phone.getByRole("button", { name: "Give feedback" }).click();
  await phone.getByLabel("Somewhat happy", { exact: true }).check();
  await phone.getByRole("button", { name: "Submit feedback" }).click();
  await expect(phone.getByText(/saved privately/i)).toBeVisible();
  await phone.reload();
  await expect(phone.getByRole("heading", { name: "Game over", exact: true })).toBeVisible();
  await expect(phone.getByText(/saved privately/i)).toBeVisible();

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
  const history = await exportResponse.json();
  expect(history.feedback).toEqual([expect.objectContaining({ answers: { satisfaction: "somewhat_happy" } })]);
  const replay = verifyExportLedger(history);
  expect(replay.projection.settlement?.poolWinnerId).toBe(state.snapshot.settlement.poolWinnerId);
  expect(replay.projection.settlement?.prizeGiftId).toBe(state.snapshot.settlement.prizeGiftId);
  expect(roomRequests).toEqual([]);
  expect(errors).toEqual([]);
  await Promise.all(phones.map((page) => page.close()));
});
