import { expect, test, type Page } from "@playwright/test";
import { verifyExportLedger } from "../src/worker/replay";

function answer(host: Page, button: string | RegExp, clockPaused = false) {
  const control = host.getByRole("button", { name: button, exact: typeof button === "string" });
  return Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/commands") && response.request().method() === "POST"),
    clockPaused ? control.dispatchEvent("click") : control.click(),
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

async function expectBoardOrder(board: Page, snapshot: {
  initiative: { order: string[] };
  players: { id: string; name: string }[];
  scheduledPlayerId: string;
}) {
  const order = board.getByRole("complementary", { name: "Turn order" });
  const names = new Map(snapshot.players.map((player) => [player.id, player.name]));
  await expect(order.locator(".board-initiative__name")).toHaveText(snapshot.initiative.order.map((id) => names.get(id)!));
  await expect(order.locator('[aria-current="step"] .board-initiative__name')).toHaveText(names.get(snapshot.scheduledPlayerId)!);
  await expect(order.getByText("Scheduled", { exact: true })).toHaveCount(0);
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
  test.setTimeout(300_000);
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
  await host.clock.install();
  await host.goto("/?view=host");
  await expect(host.getByRole("img", { name: /ELEPHANT\+.*Host console/ })).toHaveJSProperty("naturalWidth", 96);
  const favicon = await host.request.get("/favicon.ico");
  expect(favicon.ok()).toBe(true);
  expect((await favicon.body()).subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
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
  await expect(host.getByRole("img", { name: /QR code/i })).toBeVisible();
  const [room] = await Promise.all([
    host.waitForEvent("popup"),
    host.getByRole("button", { name: "Open room board" }).click(),
  ]);
  await expect(room.getByRole("img", { name: /QR/i })).toBeVisible();
  const roomRejoin = room.getByRole("group", { name: "Rejoin the room" });
  const roomRejoinQr = roomRejoin.getByRole("img", { name: `QR code for ${joinUrl}` });

  const seats = [["Maya", "she/her"], ["Lee", "they/them"], ["Jo", "he/him"], ["Rae", "she/they"]];
  const phones: Page[] = [];
  for (const [index, [name, pronouns]] of seats.entries()) {
    const phone = await browser.newPage({ viewport: { width: index === 0 ? 320 : 390, height: 640 }, isMobile: true, hasTouch: true });
    phones.push(phone);
    monitor(phone);
    await phone.goto(joinUrl);
    await phone.getByLabel("Your display name").fill(index === 0 ? "Maya Test" : name);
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
  const invite = phone.locator("details").filter({ has: phone.getByText("Invite another player", { exact: true }) });
  const inviteToggle = invite.locator("summary");
  const phoneQr = phone.getByRole("img", { name: /QR code/i });
  await expect(inviteToggle).toBeVisible();
  await expect(phoneQr).toBeHidden();
  await inviteToggle.click();
  await expect(invite.getByRole("img", { name: /QR code/i })).toBeVisible();
  await expect(invite.getByRole("link")).toHaveAttribute("href", joinUrl);
  await expectPageFitsPhone(phone);
  await inviteToggle.click();
  await expect(phoneQr).toBeHidden();
  await expect(phone.getByRole("heading", { name: /You.re in/ })).toBeVisible();
  await expect(host.getByRole("heading", { name: `Players (${seats.length})`, exact: true })).toBeVisible();
  await expect(room.getByText("Maya Test", { exact: true })).toBeVisible();
  const renamePlayer = host.locator("details").filter({ has: host.getByText("Rename a player", { exact: true }) });
  await renamePlayer.locator("summary").click();
  const playerToRename = renamePlayer.getByRole("combobox", { name: "Player to rename" });
  const mayaOption = playerToRename.getByRole("option", { name: /^Maya Test\b/ });
  await playerToRename.selectOption(await mayaOption.getAttribute("value") ?? "");
  await renamePlayer.getByLabel("New player name").fill("Maya");
  await renamePlayer.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(host.getByText("Name saved.", { exact: true })).toBeVisible();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.locator(".lobby-you").getByText("Maya", { exact: true })).toBeVisible();
  await expect(room.getByText("Maya Test", { exact: true })).toHaveCount(0);
  for (const [name] of seats) await expect(room.getByText(name, { exact: true })).toBeVisible();

  const departed = await browser.newPage({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true });
  monitor(departed);
  await departed.goto(joinUrl);
  await departed.getByLabel("Your display name").fill("Test departure");
  await departed.getByLabel("Your pronouns").fill("they/them");
  await departed.getByRole("button", { name: "Join game" }).click();
  await expect(departed.getByRole("heading", { name: /You.re in/ })).toBeVisible();
  await expect(room.getByText("Test departure", { exact: true })).toBeVisible();
  const removePlayer = host.getByRole("button", { name: "Remove player", exact: true });
  const removeDialog = host.getByRole("dialog", { name: "Remove a player" });
  const playerToRemove = removeDialog.getByRole("combobox", { name: "Player to remove" });
  await removePlayer.click();
  await playerToRemove.selectOption({ label: "Test departure" });
  await removeDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(removeDialog).toBeHidden();
  await expect(room.getByText("Test departure", { exact: true })).toBeVisible();
  await removePlayer.click();
  await expect(playerToRemove).toHaveValue("");
  await playerToRemove.selectOption({ label: "Test departure" });
  await answer(host, "Remove Test departure");
  await departed.getByRole("button", { name: "Refresh", exact: true }).click();
  const removedSeat = departed.getByRole("heading", { name: "Seat removed", exact: true });
  await expect(removedSeat).toBeVisible();
  await expect(room.getByText("Test departure", { exact: true })).toHaveCount(0);
  await departed.reload();
  await expect(removedSeat).toBeVisible();
  await expect(departed.getByRole("heading", { name: /You.re in/ })).toHaveCount(0);
  await departed.close();

  const startOpening = host.getByRole("button", { name: "Freeze roster & start Round 1" });
  await expect(startOpening).toBeDisabled();
  const openSetup = host.getByRole("button", { name: "Open private box setup" });
  await openSetup.click();
  const redBox = host.getByRole("radio", { name: "Red box" });
  const blueBox = host.getByRole("radio", { name: "Blue box" });
  await expect(redBox).not.toBeChecked();
  await expect(blueBox).not.toBeChecked();
  const zonkColor = "blue";
  await blueBox.check();
  await expect(startOpening).toBeDisabled();
  await answer(host, "Save box assignment");
  await expect(startOpening).toBeEnabled();
  await expect(host.getByText("Red: Good prize", { exact: true })).toBeVisible();
  await expect(host.getByText("Blue: Zonk", { exact: true })).toBeVisible();
  for (const page of [phone, room]) await expect(page.getByText("Blue: Zonk", { exact: true })).toHaveCount(0);
  await host.getByRole("button", { name: "Hide box setup" }).click();
  await host.reload();
  await expect(host.getByText("Blue: Zonk", { exact: true })).toHaveCount(0);
  await openSetup.click();
  await expect(blueBox).toBeChecked();
  await host.getByRole("button", { name: "Hide box setup" }).click();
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
  let openingState = await answer(host, "Freeze roster & start Round 1");
  await expect(roomRejoinQr).toBeInViewport();
  await expect(roomRejoin.getByRole("link", { name: "Scan to rejoin" })).toHaveAttribute("href", joinUrl);
  await expect(room.getByText("Round 1", { exact: true })).toBeVisible();
  const actingNow = room.getByRole("region", { name: "Acting now", exact: true });
  const roomScheduled = room.locator(".board-live__scheduled");
  await expect(room.getByText(/Call on .+ to open a gift/i)).toHaveCount(0);

  const openingPrompt = host.locator(".host-prompt");
  const wrappedGift = host.getByRole("combobox", { name: /^Wrapped gift/ });
  const revealedName = host.getByLabel("Revealed gift name");
  const giftNames = ["Lamp", "Puzzle", "Blanket", "Mug"];
  for (const name of giftNames) {
    const opener = openingState.publicBoard.players.find((player: { id: string }) => player.id === openingState.snapshot.host.decisionPlayerId);
    const openerPhone = phones[seats.findIndex(([displayName]) => displayName === opener.name)]!;
    await expect(openingPrompt).toContainText("Call on");
    await expect(openingPrompt).toContainText(opener.name);
    await expect(wrappedGift).toBeVisible();
    await expect(revealedName).toBeVisible();
    await expect(host.getByRole("button", { name: "Call next opener" })).toHaveCount(0);
    await expect(actingNow.getByText("Acting now", { exact: true })).toBeVisible();
    await expect(actingNow.getByRole("heading", { name: opener.name, exact: true })).toBeVisible();
    await expect(actingNow.getByText(opener.pronouns, { exact: true })).toBeVisible();
    await expect(actingNow.getByRole("img", { name: /^Swap tokens:/ })).toHaveCount(0);
    await expect(roomScheduled).toHaveText(`Current turn ${opener.name}`);
    await expectBoardOrder(room, openingState.publicBoard);
    if (name === "Lamp") {
      const wrappedNames = seats.map((_, index) => `Wrapped gift ${index + 1}`);
      await expect(wrappedGift.locator("option").filter({ hasText: /^Wrapped gift \d+$/i })).toHaveText(wrappedNames);
      const boardViewport = room.viewportSize()!;
      await room.setViewportSize({ width: 480, height: boardViewport.height });
      await expectPageFitsPhone(room);
      await expectBoardOrder(room, openingState.publicBoard);
      await room.setViewportSize(boardViewport);
      await openerPhone.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(openerPhone.getByRole("heading", { name: "Round 1", exact: true })).toBeVisible();
      const currentStatus = openerPhone.getByRole("region", { name: "Current game status" });
      const currentActor = currentStatus.locator(".own-status__now");
      const turn = currentStatus.locator(".own-status__turn");
      const gift = currentStatus.locator(".own-status__gift");
      await expect(currentActor).toContainText(opener.name);
      await expect(currentActor.getByText("Tell the host which wrapped gift you want to open.", { exact: true })).toBeVisible();
      await expect(currentActor.locator(".own-status__scheduled-line")).toHaveText(`Current turn ${opener.name}`);
      await expect(currentStatus.getByRole("button", { name: "Explain your turn timing" })).toHaveCount(0);
      await expect(turn).toBeVisible();
      await expect(gift).toBeVisible();
      const originalViewport = openerPhone.viewportSize()!;
      for (const width of [originalViewport.width, 488]) {
        await openerPhone.setViewportSize({ ...originalViewport, width });
        const actorBox = (await currentActor.boundingBox())!;
        const turnBox = (await turn.boundingBox())!;
        const giftBox = (await gift.boundingBox())!;
        expect(turnBox.y).toBeGreaterThanOrEqual(actorBox.y + actorBox.height);
        expect(giftBox.y).toBeGreaterThanOrEqual(turnBox.y + turnBox.height);
        await expectPageFitsPhone(openerPhone);
      }
      await openerPhone.setViewportSize(originalViewport);
      await openerPhone.getByRole("tab", { name: "Gifts", exact: true }).click();
      const wrappedGifts = openerPhone.getByRole("tabpanel", { name: "Gifts" }).locator(".gift-row").filter({ hasText: /Wrapped gift \d+/i });
      await expect(wrappedGifts).toHaveCount(seats.length);
      await expect(wrappedGifts.locator(".gift-row__name strong")).toHaveText(wrappedNames);
      await expect(wrappedGifts.getByText("Unopened", { exact: true })).toHaveCount(seats.length);
      await expect(wrappedGifts.getByText("Unavailable", { exact: true })).toHaveCount(0);
    }
    const recordedName = name === "Lamp" ? "Lamp draft" : name;
    await wrappedGift.selectOption({ index: 1 });
    await revealedName.fill(recordedName);
    const [opened] = await Promise.all([
      host.waitForResponse((response) => response.url().endsWith("/commands") && response.request().method() === "POST"),
      revealedName.press("Enter"),
    ]);
    expect(opened.ok(), await opened.text()).toBe(true);
    openingState = await opened.json();
    if (name !== giftNames.at(-1)) {
      expect(openingState.snapshot.host.decisionPlayerId).not.toBe(opener.id);
      await expect(revealedName).toHaveValue("");
      await expect(wrappedGift).toBeFocused();
    }
    if (name === "Lamp") {
      await openerPhone.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(openerPhone.getByRole("heading", { name: "Add a photo of Lamp draft", exact: true })).toBeVisible();
      const revealedGift = openerPhone.getByRole("tabpanel", { name: "Gifts" }).locator(".gift-row").filter({ hasText: "Lamp" });
      await expect(revealedGift.getByText("Opened", { exact: true })).toBeVisible();
      const availability = openerPhone.getByRole("group", { name: "Gift availability" });
      await availability.getByRole("button", { name: "Unavailable", exact: true }).click();
      await expect(openerPhone.locator(".gift-row")).toHaveCount(1);
      await expect(revealedGift).toBeVisible();
      await availability.getByRole("button", { name: "Available", exact: true }).click();
      await expect(openerPhone.locator(".gift-row")).toHaveCount(seats.length - 1);
      await expect(revealedGift).toHaveCount(0);
      await availability.getByRole("button", { name: "Both", exact: true }).click();
      await openerPhone.getByLabel("Add gift photo", { exact: true }).setInputFiles(fixturePhoto);
      expect(await saveCrop(openerPhone)).toMatchObject({ width: 256, height: 256 });

      await host.getByRole("tab", { name: "Gifts", exact: true }).click();
      const renameGift = host.locator("details").filter({ has: host.getByText("Rename a gift", { exact: true }) });
      await renameGift.locator("summary").click();
      const giftId = openingState.publicBoard.gifts.find((gift: { name: string }) => gift.name === recordedName).id;
      await renameGift.getByRole("combobox", { name: "Gift to rename" }).selectOption(giftId);
      await renameGift.getByLabel("New gift name").fill(name);
      await renameGift.getByRole("button", { name: "Save name", exact: true }).click();
      await expect(host.getByText("Name saved.", { exact: true })).toBeVisible();
      await openerPhone.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(revealedGift.getByText(name, { exact: true })).toBeVisible();
      await expect(revealedGift.getByText(recordedName, { exact: true })).toHaveCount(0);
      await expect(revealedGift.locator("img")).toHaveJSProperty("naturalWidth", 256);
      await host.getByRole("tab", { name: "Players", exact: true }).click();
    }
  }
  await expect(host.locator(".round-divider").getByRole("heading", { name: "Round 2" })).toBeVisible();
  await expect(room.locator(".round-divider").getByRole("heading", { name: "Round 2" })).toBeVisible();
  await expect(roomRejoinQr).toBeInViewport();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.locator(".round-divider").getByRole("heading", { name: "Round 2" })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Begin Round 2" })).toHaveCount(0);
  await expect(phone.getByRole("tab", { name: "Gifts" })).toHaveCount(0);
  await host.reload();
  await expect(host.getByRole("button", { name: "Begin Round 2" })).toBeVisible();
  await expect(host.getByRole("button", { name: "Close and open new game", exact: true })).toBeVisible();
  let state = await answer(host, "Begin Round 2");
  await expect(host.getByRole("heading", { name: "Round 2", exact: true })).toBeVisible();
  await expect(room.getByText("Round 2", { exact: true })).toBeVisible();
  await expectBoardOrder(room, state.publicBoard);
  const roundTwoOpeningGifts = state.publicBoard.gifts as { id: string; name: string; holderId?: string; holderName: string }[];
  const beforeSwap = state.publicBoard.gifts.find((gift: { name: string }) => gift.name === "Lamp");
  await host.getByRole("tab", { name: "Gifts", exact: true }).click();
  const giftDirectory = host.getByRole("tabpanel", { name: "Gifts" });
  await expect(giftDirectory.getByText(/Mystery Box (Red|Blue)/i)).toHaveCount(0);
  await expect(giftDirectory.locator(".gift-row").filter({ hasText: "Lamp" }).locator("img")).toHaveJSProperty("naturalWidth", 256);
  await host.getByRole("tab", { name: "Players", exact: true }).click();
  await expect(host.getByRole("tabpanel", { name: "Players" }).locator(".player-row").getByText("Maya", { exact: true })).toBeVisible();
  await expect(host.getByRole("button", { name: "Pass", exact: true })).toBeInViewport();
  const taker = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.round2.scheduledPlayerId);
  const roomOrder = room.getByRole("complementary", { name: "Turn order" });
  const roomTakerRow = roomOrder.getByRole("listitem").filter({ has: room.getByText(taker.name, { exact: true }) });
  await expect(roomTakerRow.getByRole("img", { name: `Swap tokens: ${taker.tokens}` })).toBeVisible();
  await expect(actingNow.getByRole("heading", { name: taker.name, exact: true })).toBeVisible();
  await expect(actingNow.getByText(taker.pronouns, { exact: true })).toBeVisible();
  await expect(actingNow.getByText(taker.giftName, { exact: true })).toBeVisible();
  await expect(actingNow.getByRole("img", { name: `Swap tokens: ${taker.tokens}` })).toBeVisible();
  const myPlayer = state.publicBoard.players.find((player: { name: string }) => player.name === "Maya");
  const takerRow = phone.locator(".player-row").filter({ has: phone.getByText(taker.name, { exact: true }) });
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByRole("heading", { name: "Round 2", exact: true })).toBeVisible();
  expect((await phone.locator(".brand-bar").boundingBox())!.height).toBeLessThanOrEqual(44);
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
  const recordedSwap = state.publicEvents.find((event: { type: string }) => event.type === "ROUND_2_SWAP_COMPLETED");
  expect(recordedSwap).toBeDefined();
  await expect(host.getByRole("button", { name: "Undo last action" })).toBeEnabled();
  const undoneSwap = await answer(host, "Undo last action");
  expect(undoneSwap.publicEvents).toEqual([expect.objectContaining({ type: "HOST_ACTION_UNDONE" })]);
  expect(undoneSwap.snapshot.round2.decidingPlayerId).toBe(taker.id);
  expect(undoneSwap.publicBoard.players.find((player: { id: string }) => player.id === taker.id).tokens).toBe(taker.tokens);
  await expect(actingNow.getByRole("heading", { name: taker.name, exact: true })).toBeVisible();
  await expect(room.getByText("Host undid the last swap.", { exact: true })).toBeVisible();
  await expect(host.getByRole("button", { name: "Undo last action" })).toBeDisabled();
  await firstTarget.click();
  state = await answer(host, "Swap");
  expect(state.snapshot.round2.scheduledPlayerId).not.toBe(state.snapshot.round2.decidingPlayerId);
  const afterSwap = state.publicBoard.gifts.find((gift: { id: string }) => gift.id === beforeSwap.id);
  const decider = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.round2.decidingPlayerId);
  expect(afterSwap.holderId).not.toBe(beforeSwap.holderId);
  await expect(actingNow.getByRole("heading", { name: decider.name, exact: true })).toBeVisible();
  await expect(actingNow.getByText(decider.giftName, { exact: true })).toBeVisible();
  await expect(actingNow.getByRole("img", { name: `Swap tokens: ${decider.tokens}` })).toBeVisible();
  await expect(roomScheduled).toHaveText(`Current turn ${taker.name}`);
  const hostCurrentTurn = host.locator(".host-turn-context > div").filter({ has: host.getByText("Current turn", { exact: true }) });
  await expect(hostCurrentTurn.locator("dd")).toHaveText(taker.name);
  await expectBoardOrder(room, state.publicBoard);
  await expect(roomTakerRow.getByRole("img", { name: `Swap tokens: ${taker.tokens - 1}` })).toBeVisible();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.locator(".own-status__now")).toContainText(decider.name);
  await expect(phone.locator(".own-status__scheduled-line")).toHaveText(`Current turn ${taker.name}`);
  await expect(takerRow.locator(".swap-tokens__icon")).toHaveCount(taker.tokens - 1);
  await phone.getByRole("tab", { name: "Gifts", exact: true }).click();
  await expect(phone.locator(".gift-row").filter({ hasText: /Mystery Box (Red|Blue)/i })).toHaveCount(0);
  const photographedGift = phone.locator(".gift-row").filter({ hasText: "Lamp" });
  await expect(photographedGift).toContainText(afterSwap.holderName);
  await expect(photographedGift.locator("img")).toHaveJSProperty("naturalWidth", 256);
  await expect(photographedGift.locator("img")).toHaveCSS("border-radius", "50%");
  await expectPageFitsPhone(phone);

  // One of the swapped gifts was never photographed in opening. Its new holder can add one.
  const unphotographed = roundTwoOpeningGifts.find((gift) => gift.holderId && gift.name !== "Lamp"
    && state.publicBoard.gifts.find((after: { id: string }) => after.id === gift.id)?.holderId !== gift.holderId)!;
  const movedGift = state.publicBoard.gifts.find((gift: { id: string }) => gift.id === unphotographed.id);
  const holderPhone = phones[seats.findIndex(([name]) => name === movedGift.holderName)]!;
  const formerHolderPhone = phones[seats.findIndex(([name]) => name === unphotographed.holderName)]!;
  const addPhotoLabel = `Add photo of ${movedGift.name}`;
  const giftTab = holderPhone.getByRole("tabpanel", { name: "Gifts", exact: true });
  await holderPhone.getByRole("button", { name: "Refresh", exact: true }).click();
  await holderPhone.getByRole("tab", { name: "Gifts", exact: true }).click();
  await expect(holderPhone.locator(".own-status__gift").getByRole("button", { name: addPhotoLabel })).toBeVisible();
  await giftTab.getByRole("button", { name: addPhotoLabel }).click();
  await expect(holderPhone.getByRole("heading", { name: `Add a photo of ${movedGift.name}` })).toBeVisible();
  await holderPhone.getByLabel("Add gift photo", { exact: true }).setInputFiles(fixturePhoto);
  const upload = holderPhone.waitForResponse((response) => response.url().endsWith(`/gifts/${movedGift.id}/photo`) && response.request().method() === "PUT");
  expect(await saveCrop(holderPhone)).toMatchObject({ revision: 1, width: 256, height: 256 });
  const saved = await upload;
  function retryGiftPhoto(device: Page) {
    return device.evaluate(async (endpoint) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#376855";
      context.fillRect(0, 0, 256, 256);
      const jpeg = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((image) => image ? resolve(image) : reject(new Error("Expected JPEG fixture")), "image/jpeg");
      });
      const response = await fetch(endpoint, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "image/jpeg", "X-CSRF-Token": localStorage.getItem("elephant-player-csrf")! },
        body: jpeg,
      });
      return { status: response.status, body: await response.json() };
    }, saved.url());
  }
  expect(await retryGiftPhoto(holderPhone)).toMatchObject({ status: 409, body: { code: "gift_photo_exists" } });
  expect(await retryGiftPhoto(formerHolderPhone)).toMatchObject({ status: 403, body: { code: "photo_forbidden" } });
  await expect(giftTab.getByRole("button", { name: addPhotoLabel })).toHaveCount(0);
  await expect(giftTab.locator(".gift-row").filter({ hasText: movedGift.name }).locator("img")).toHaveJSProperty("naturalWidth", 256);

  state = await answer(host, "Pass");
  const shielded = state.publicBoard.gifts.find((gift: { shielded: boolean }) => gift.shielded);
  expect(shielded).toBeDefined();
  const shieldAnnouncement = room.locator(".board-live__shield");
  await expect(shieldAnnouncement).toContainText(`Shield moved to ${shielded.holderName} · ${shielded.name}`);
  const shieldHolderRow = roomOrder.getByRole("listitem").filter({ has: room.getByText(shielded.holderName, { exact: true }) });
  await expect(shieldHolderRow.getByRole("img", { name: "Shielded", exact: true })).toBeVisible();
  await expect(roomOrder.getByRole("img", { name: "Shielded", exact: true })).toHaveCount(1);
  await expect(actingNow).toBeVisible();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  const shieldedRow = phone.locator(".gift-row").filter({ has: phone.getByText(shielded.name, { exact: true }) });
  await expect(shieldedRow.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(shieldedRow.getByRole("img", { name: "Shielded" })).toBeVisible();
  await shieldedRow.scrollIntoViewIfNeeded();
  await expect(phone.getByRole("heading", { name: "Round 2", exact: true })).toBeInViewport();
  await phone.getByRole("tab", { name: "Players", exact: true }).click();
  await expect(phone.getByRole("group", { name: "Player trading status" })).toHaveCount(0);
  const shieldedPlayer = phone.locator(".player-row").filter({ has: phone.getByText(shielded.holderName, { exact: true }) });
  await expect(shieldedPlayer.getByRole("img", { name: "Shielded", exact: true })).toBeVisible();
  await expect(shieldedPlayer.getByText("Unavailable", { exact: true })).toBeVisible();
  const legalTarget = state.snapshot.host.legalTargets[0];
  const availablePlayer = phone.locator(".player-row").filter({ has: phone.getByText(legalTarget.holderName, { exact: true }) });
  await expect(availablePlayer.getByText("Available", { exact: true })).toBeVisible();
  await phone.getByRole("tab", { name: "Gifts", exact: true }).click();
  for (const page of [host, phone]) {
    await page.getByRole("tab", { name: "Gifts", exact: true }).click();
    const directory = page.getByRole("tabpanel", { name: "Gifts", exact: true });
    const availability = directory.getByRole("group", { name: "Gift availability" });
    const shieldedGift = directory.locator(".gift-row").filter({ hasText: shielded.name });
    await availability.getByRole("button", { name: "Unavailable", exact: true }).click();
    await expect(shieldedGift).toBeVisible();
    await availability.getByRole("button", { name: "Available", exact: true }).click();
    await expect(shieldedGift).toHaveCount(0);
    await availability.getByRole("button", { name: "Both", exact: true }).click();
  }
  while (!state.publicBoard.roundDivider && state.snapshot.game.phase === "round2") state = await answer(host, "Pass");

  await expect(host.locator(".round-divider").getByRole("heading", { name: "Round 3" })).toBeVisible();
  await expect(room.locator(".round-divider").getByRole("heading", { name: "Round 3" })).toBeVisible();
  await expect(shieldAnnouncement).toHaveCount(0);
  await phone.reload();
  await expect(phone.locator(".round-divider").getByRole("heading", { name: "Round 3" })).toBeVisible();
  await expectPageFitsPhone(phone);
  await expect(phone.getByRole("tab", { name: /^Pool/ })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Draw next scheduled player" })).toHaveCount(0);
  await room.reload();
  await expect(room.locator(".round-divider").getByRole("heading", { name: "Round 3" })).toBeVisible();
  await expect(roomRejoinQr).toBeInViewport();
  state = await answer(host, "Begin Round 3");
  expect(state.snapshot.game.phase).toBe("round3");
  await expect(room.getByRole("heading", { name: "Waiting for the next draw", exact: true })).toBeVisible();
  await expect(roomScheduled).toHaveCount(0);
  const awaitingDraw = room.getByRole("complementary", { name: "Awaiting draw" });
  await expect(awaitingDraw.getByRole("listitem")).toHaveCount(seats.length);

  for (const _seat of seats) {
    state = await answer(host, "Draw next scheduled player");
    state = await answer(host, "Pass and play");
  }
  const beginPass = host.getByRole("button", { name: "Begin pass 2", exact: true });
  await expect(beginPass).toBeEnabled();
  await expect(host.getByRole("button", { name: "Draw next scheduled player" })).toHaveCount(0);
  await expect(room.getByRole("heading", { name: "Pass 2", exact: true })).toBeVisible();
  await expect(roomRejoinQr).toBeInViewport();
  await beginPass.click();
  await expect(room.getByRole("heading", { name: "Pass 2", exact: true })).toHaveCount(0);
  await expect(awaitingDraw.getByRole("listitem")).toHaveCount(seats.length);

  state = await answer(host, "Draw next scheduled player");
  await expect(room.getByText("Round 3", { exact: true })).toBeVisible();
  const drawnActor = state.publicBoard.players.find((player: { id: string }) => player.id === state.publicBoard.decisionPlayerId);
  await expect(actingNow.getByRole("heading", { name: drawnActor.name, exact: true })).toBeVisible();
  await expect(actingNow.getByText(drawnActor.giftName, { exact: true })).toBeVisible();
  await expect(actingNow.getByRole("img", { name: /^Swap tokens:/ })).toHaveCount(0);
  await expect(roomScheduled).toHaveText(`Current turn ${drawnActor.name}`);
  await expect(room.locator(".board-live__count").filter({ hasText: "Still trading" }).locator("dd")).toHaveText(String(seats.length));
  await expect(room.locator(".board-live__count").filter({ hasText: "Still to draw" }).locator("dd")).toHaveText(String(seats.length - 1));
  const hostTable = host.getByRole("region", { name: "Host table" });
  await expect(hostTable.getByRole("button", { name: /Mystery Box/ })).toHaveCount(2);
  await expect(hostTable.getByText("Trading with the host ends the current turn.")).toBeVisible();
  const remaining = state.publicBoard.players.filter((player: { drawStatus: string }) => player.drawStatus === "awaiting-draw");
  await expect(awaitingDraw.locator(".board-initiative__name")).toHaveText(remaining.map((player: { name: string }) => player.name));
  await expect(awaitingDraw.locator(".board-initiative__weight")).toHaveText(remaining.map((player: { drawWeight: number }) => `${player.drawWeight.toFixed(2)}×`));
  await expect(awaitingDraw.getByText(drawnActor.name, { exact: true })).toHaveCount(0);
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByText(/Last checked/)).toBeVisible();
  await expect(phone.getByRole("heading", { name: "Round 3", exact: true })).toBeVisible();
  const boxRows = phone.locator(".gift-row").filter({ hasText: /Mystery Box (Red|Blue)/i });
  await expect(boxRows).toHaveCount(2);
  await expect(boxRows.getByText("Available", { exact: true })).toHaveCount(2);
  await expect(phone.getByText(/\d+\.\d+% Defensive Lock/i).first()).toBeVisible();
  await expect(phone.getByText(/\d+\.\d+% Take Lock/i).first()).toBeVisible();
  const lockInfo = phone.getByRole("button", { name: /Explain lock odds for/ }).first();
  await lockInfo.click();
  const lockDialog = phone.getByRole("dialog", { name: "How lock odds work" });
  await expect(lockDialog).toContainText(/holder chooses/i);
  await expect(lockDialog).toContainText(/if the swap goes through/i);
  await expect(lockDialog).toContainText("At the end of the turn");
  await expect(lockDialog).toContainText(/cycle lock/i);
  await expect(lockDialog).toContainText(/taken more often when available in Round 2.*build them more slowly/i);
  await phone.keyboard.press("Escape");
  await expect(lockDialog).toHaveCount(0);
  await expect(lockInfo).toBeFocused();
  await phone.getByRole("tab", { name: "Players" }).click();
  const eligible = state.publicBoard.players.find((player: { drawStatus: string }) => player.drawStatus === "awaiting-draw");
  const drawnRow = phone.locator(".player-row").filter({ has: phone.getByText(eligible.name, { exact: true }) });
  const drawOdds = drawnRow.getByText(/\d+\.\d+% Draw Odds/i);
  await expect(drawOdds).toBeVisible();
  const fullRosterOdds = await drawOdds.innerText();
  const playerSearch = phone.getByRole("searchbox", { name: "Search players or gifts" });
  await playerSearch.fill(eligible.name);
  await expect(drawOdds).toHaveText(fullRosterOdds);
  await drawnRow.getByRole("button", { name: `Explain draw odds for ${eligible.name}` }).click();
  const drawDialog = phone.getByRole("dialog", { name: "How draw odds work" });
  await expect(drawDialog).toContainText(/eligible draw weights/i);
  await drawDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawDialog).toHaveCount(0);
  await phone.getByRole("button", { name: "Remove filter", exact: true }).click();
  await expect(playerSearch).toHaveValue("");
  await expect(phone.locator(".player-row")).toHaveCount(seats.length);
  await expectPageFitsPhone(phone);
  await phone.getByRole("tab", { name: /^Pool/ }).click();
  const pick = phone.getByLabel("Pick 1", { exact: true });
  await pick.selectOption({ index: 1 });
  await expect(phone.getByText(/Saved|Placed/).first()).toBeVisible();
  await pick.selectOption("");
  await expect(pick).toHaveValue("");
  await expect(phone.getByRole("button", { name: "Pass and lock", exact: true })).toHaveCount(0);

  // A real server roll can hit or miss. The host clock advances the public reveal.
  await host.getByRole("region", { name: "Player gifts" }).locator("button.gift-row--button").first().click();
  await host.clock.pauseAt(await host.evaluate(() => Date.now() + 10_000));
  await expect(host.getByRole("button", { name: "Take", exact: true })).toBeEnabled();
  state = await answer(host, "Take", true);
  const pending = state.snapshot.host.pendingDefense;
  const rollStage = room.locator('[data-room-stage="roll"]');
  const increaseStage = room.locator('[data-room-stage="increase"]');
  await expect(rollStage).toBeVisible();
  await expect(host.getByRole("button", { name: "Reveal roll", exact: true })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Allow swap", exact: true })).toHaveCount(0);
  await host.clock.runFor(1_999);
  await expect(rollStage).toBeVisible();
  await host.clock.runFor(1);
  await expect(rollStage).toHaveCount(0);
  const rollResult = room.locator(pending ? '[data-room-stage="swap-allowed"]' : '[data-room-stage="roll-result"]');
  if (pending) {
    const defender = state.publicBoard.players.find((player: { id: string }) => player.id === pending.defenderId);
    await expect(room.locator('[data-room-stage="offer"]')).toContainText(defender.name);
    await expect(host.getByRole("button", { name: "Lock", exact: true })).toBeEnabled();
    await expect(host.getByRole("button", { name: "Allow swap", exact: true })).toBeEnabled();
    state = await answer(host, "Allow swap", true);
  }
  await expect(rollResult).toContainText(pending ? "Swap allowed" : "No defensive lock");
  const changeButton = host.getByRole("button", { name: "Show lock odds change", exact: true });
  const oddsButton = host.getByRole("button", { name: "Show new odds", exact: true });
  await expect(changeButton).toBeEnabled();
  await host.clock.runFor(5_000);
  await expect(rollResult).toBeVisible();
  await expect(increaseStage).toHaveCount(0);
  await expect(oddsButton).toHaveCount(0);
  await changeButton.dispatchEvent("click");
  const spinningOdds = increaseStage.locator('[data-room-odds-roll="rolling"]');
  await expect(spinningOdds).toBeVisible();
  await expect(oddsButton).toHaveCount(0);
  await host.clock.runFor(1_999);
  await expect(spinningOdds).toBeVisible();
  await expect(oddsButton).toHaveCount(0);
  await host.clock.runFor(1);
  await expect(increaseStage.locator('[data-room-odds-roll="settled"]')).toBeVisible();
  await expect(oddsButton).toBeEnabled();
  await host.clock.runFor(5_000);
  await expect(increaseStage.locator('[data-room-odds-roll="settled"]')).toBeVisible();
  await expect(room.locator('[data-room-stage="odds"]')).toHaveCount(0);
  await host.clock.resume();
  await room.reload();
  await expect(increaseStage).toBeVisible();
  await expect(roomRejoinQr).toBeInViewport();
  await oddsButton.click();
  await expect(room.locator('[data-room-stage="odds"]')).toBeVisible();
  if (state.publicEvents.some(({ type }: { type: string }) => type === "GIFT_LOCKED")) {
    await host.getByRole("button", { name: "Show lock", exact: true }).click();
    await expect(room.locator('[data-room-stage="locked"]')).toBeVisible();
  }
  const roomDecider = state.publicBoard.players.find((player: { id: string }) => player.id === state.publicBoard.decisionPlayerId);
  await expect(room.getByRole("heading", { level: 1, name: roomDecider?.name ?? state.publicBoard.prompt, exact: true })).toBeVisible();

  const boxRecipient = state.publicBoard.players.find((player: { id: string }) => player.id === state.snapshot.host.decisionPlayerId);
  const bettorIndex = seats.findIndex(([name], index) => name !== boxRecipient.name && index !== 0);
  expect(bettorIndex).toBeGreaterThanOrEqual(0);
  const winningPhone = phones[bettorIndex]!;
  await winningPhone.getByRole("button", { name: "Refresh", exact: true }).click();
  await winningPhone.getByRole("tab", { name: /^Pool/ }).click();
  await winningPhone.getByLabel("Pick 1", { exact: true }).selectOption(boxRecipient.id);
  await expect(winningPhone.getByText(/Saved · Placed/)).toBeVisible();
  let currentPass: number = state.publicBoard.round3.cycle;
  async function continueAfterRound3Action() {
    const skip = host.getByRole("button", { name: "Skip animation", exact: true });
    const pass: number = state.publicBoard.round3?.cycle ?? currentPass;
    if (state.snapshot.game.phase === "round3" && pass > currentPass) {
      const begin = host.getByRole("button", { name: `Begin pass ${pass}`, exact: true });
      await expect(begin.or(skip)).toBeVisible();
      if (await skip.isVisible()) await skip.click();
      await expect(room.getByRole("heading", { name: `Pass ${pass}`, exact: true })).toBeVisible();
      await begin.click();
      await expect(room.getByRole("heading", { name: `Pass ${pass}`, exact: true })).toHaveCount(0);
      currentPass = pass;
    } else if (state.publicEvents.filter((event: { type: string }) => event.type === "GIFT_LOCKED").length > 1) {
      await skip.click();
    }
  }
  const recipientPhone = phones[seats.findIndex(([name]) => name === boxRecipient.name)]!;
  const privateResult = "Your Mystery Box contains the zonk";
  const privateResultHeading = recipientPhone.getByRole("heading", { name: privateResult, exact: true });
  await expect(recipientPhone.getByText("Live", { exact: true })).toBeVisible();
  await expect(privateResultHeading).toHaveCount(0);
  await hostTable.getByRole("button", { name: new RegExp(`Mystery Box ${zonkColor}`, "i") }).click();
  const [, trade] = await Promise.all([
    recipientPhone.waitForResponse(async response => {
      if (!new URL(response.url()).pathname.endsWith("/snapshot") || response.request().method() !== "GET" || !response.ok()) return false;
      const payload = await response.json();
      return payload.snapshot?.player?.currentMysteryBox?.contents === "zonk";
    }),
    answer(host, "Trade with host"),
  ]);
  state = trade;
  expect(state.publicEvents).toContainEqual(expect.objectContaining({ type: "ROUND_3_TURN_ENDED" }));
  expect(state.publicEvents.some((event: { type: string }) => event.type === "DEFENSE_ROLLED")).toBe(false);
  expect(state.snapshot.host.decisionPlayerId).toBeUndefined();
  await continueAfterRound3Action();
  await expect(privateResultHeading).toBeVisible();
  await winningPhone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(recipientPhone.getByText("If another player takes this box, they’ll see what’s inside. The room sees it at the reveal.", { exact: true })).toBeVisible();
  await expect(winningPhone.getByText(privateResult, { exact: true })).toHaveCount(0);
  await expect(room.getByText(privateResult, { exact: true })).toHaveCount(0);

  let checkedPlayerStatusFilters = false;
  for (let guard = 0; state.snapshot.game.phase === "round3" && guard < 20; guard += 1) {
    const actions: string[] = state.snapshot.host.legalActions;
    if (actions.includes("DRAW_ROUND_3")) state = await answer(host, "Draw next scheduled player");
    else if (actions.includes("PASS_AND_LOCK")) {
      const unlockedOrdinaryGifts = state.publicBoard.gifts.filter((gift: {
        kind: string; holder?: { kind: string }; locked?: boolean;
      }) => gift.kind === "ordinary" && gift.holder?.kind === "player" && !gift.locked);
      state = await answer(host, "Pass and lock");
      if (unlockedOrdinaryGifts.length === 1) {
        expect(state.snapshot.game.phase).toBe("reveal");
      } else if (unlockedOrdinaryGifts.length === 2 && !state.publicEvents.some((event: { type: string; data?: { cause?: string } }) =>
        event.type === "GIFT_LOCKED" && event.data?.cause === "cycle")) {
        expect(state.snapshot.game.phase).toBe("round3");
        expect(state.publicBoard.pool.status).toBe("open");
      }
    }
    else if (actions.includes("PASS_AND_PLAY")) state = await answer(host, "Pass and play");
    else if (actions.includes("RESOLVE_DEFENSE_ALLOW")) state = await answer(host, "Allow swap");
    else throw new Error(`Unexpected host actions ${actions.join(", ")}`);
    await continueAfterRound3Action();
    const lockedCount = state.publicBoard.players.filter((player: { status: string }) => player.status === "locked").length;
    if (!checkedPlayerStatusFilters && state.snapshot.game.phase === "round3" && lockedCount > 0) {
      await phone.getByRole("button", { name: "Refresh", exact: true }).click();
      for (const page of [host, phone]) {
        await page.getByRole("tab", { name: "Players", exact: true }).click();
        const directory = page.getByRole("tabpanel", { name: "Players", exact: true });
        const tradingStatus = directory.getByRole("group", { name: "Player trading status" });
        await tradingStatus.getByRole("button", { name: "Locked", exact: true }).click();
        await expect(directory.locator(".player-row")).toHaveCount(lockedCount);
        const lockedRows = directory.locator(".player-row.is-locked");
        await expect(lockedRows).toHaveCount(lockedCount);
        await expect(lockedRows.first()).toHaveCSS("background-color", "rgb(40, 44, 44)");
        await tradingStatus.getByRole("button", { name: "Still trading", exact: true }).click();
        await expect(directory.locator(".player-row")).toHaveCount(seats.length - lockedCount);
        await expect(lockedRows).toHaveCount(0);
        await tradingStatus.getByRole("button", { name: "Both", exact: true }).click();
        await expect(directory.locator(".player-row")).toHaveCount(seats.length);
      }
      checkedPlayerStatusFilters = true;
    }
  }
  expect(checkedPlayerStatusFilters).toBe(true);
  expect(state.snapshot.game.phase).toBe("reveal");
  await expect(room.getByText(/Trading is over\. Everyone has locked a gift/)).toBeVisible();
  state = await answer(host, "Reveal Red and Blue");
  expect(state.snapshot.boxContents).toEqual({ red: "good", blue: "zonk" });
  expect(state.publicBoard.settlement.zonkColor).toBe("blue");
  await expect(room.getByRole("heading", { name: /boxes are open/i })).toBeVisible();
  for (const color of ["Red", "Blue"]) {
    const box = state.publicBoard.gifts.find((gift: { name: string }) => gift.name === `Mystery Box ${color}`);
    await expect(room.locator(".box-reveal-grid article").filter({ hasText: `${color} Mystery Box` })).toContainText(box.holderName);
  }
  await expect(roomRejoinQr).toBeInViewport();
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

  const closeGame = host.getByRole("button", { name: "Close and open new game", exact: true });
  await closeGame.click();
  const confirmationDialog = host.getByRole("dialog", { name: "Close and open new game?" });
  const confirmation = confirmationDialog.getByLabel(/Type.*New Game.*to proceed/);
  const openNewLobby = confirmationDialog.getByRole("button", { name: "Close game and open new lobby" });
  await confirmation.fill("new game");
  await expect(openNewLobby).toBeDisabled();
  await confirmationDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(host.getByRole("button", { name: "Export game history" })).toBeVisible();
  await closeGame.click();
  await expect(confirmation).toHaveValue("");
  await confirmation.fill("New Game");
  const [replacement] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/close-and-new") && response.request().method() === "POST"),
    openNewLobby.click(),
  ]);
  expect(replacement.ok(), await replacement.text()).toBe(true);
  const next = await replacement.json();
  expect(next.snapshot.game).toMatchObject({ phase: "lobby" });
  expect(next.snapshot.host.boxSetupAssigned).toBe(false);
  expect(next.snapshot.game.id).not.toBe(state.snapshot.game.id);
  await expect(host.getByRole("heading", { name: "Lobby", exact: true })).toBeVisible();
  const [previousExport] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith(`/games/${state.snapshot.game.id}/export`)),
    host.getByRole("button", { name: "Export previous game history" }).click(),
  ]);
  expect(previousExport.ok(), await previousExport.text()).toBe(true);
  expect((await previousExport.json()).game.archivedAt).toEqual(expect.any(String));
  await expect(closeGame).toBeVisible();
  await expect(room).toHaveURL(new RegExp(`game=${next.snapshot.game.id}$`));
  await expect(room.getByRole("img", { name: /QR/i })).toBeVisible();
  await room.reload();
  await expect(room.getByRole("img", { name: /QR/i })).toBeVisible();
  await phone.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(phone.getByText("This game has been closed by the host.", { exact: true })).toBeVisible();
  await expect(phone.getByRole("heading", { name: "Game over", exact: true })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Give feedback" })).toHaveCount(0);
  const unansweredPhone = phones[1]!;
  await unansweredPhone.reload();
  await expect(unansweredPhone.getByRole("heading", { name: "Game over", exact: true })).toBeVisible();
  await unansweredPhone.getByRole("button", { name: "Give feedback", exact: true }).click();
  await unansweredPhone.getByLabel("Somewhat happy", { exact: true }).check();
  await unansweredPhone.getByRole("button", { name: "Submit feedback", exact: true }).click();
  await expect(unansweredPhone.getByText(/saved privately/i)).toBeVisible();
  expect(roomRequests).toEqual([]);
  expect(errors).toEqual([]);
  await Promise.all(phones.map((page) => page.close()));
});
