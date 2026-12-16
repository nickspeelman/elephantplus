import { randomUUID } from "node:crypto";
import { expect, test, type APIResponse, type Page } from "@playwright/test";

type PublicBoard = {
  publicRevision: number;
  decisionPlayerId?: string;
  roundDivider?: { nextRound: number };
  players: Array<{ id: string; name: string; photoRevision?: number }>;
  gifts: Array<{ id: string; name: string; holderId?: string; holder?: { kind: string } }>;
};

type HostEnvelope = {
  publicBoard: PublicBoard;
  snapshot: {
    game: { id: string; code: string; joinUrl: string; phase: string; version: number };
    host: { legalTargets: Array<{ giftId: string }> };
  };
};

type LiveFrame = {
  type: string;
  revision?: number;
  changes?: Partial<PublicBoard> & { archived?: boolean; pool?: { favoritePlayerIds?: string[] } };
};

function liveFrame(value: string | Buffer): LiveFrame {
  try {
    const frame = JSON.parse(value.toString()) as LiveFrame;
    return typeof frame?.type === "string" ? frame : { type: "invalid" };
  } catch {
    return { type: "invalid" };
  }
}

function trackGameTraffic(page: Page) {
  const traffic = { snapshots: [] as string[], apiRequests: [] as string[], sockets: [] as string[], closes: [] as string[], frames: [] as LiveFrame[] };
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return;
    traffic.apiRequests.push(`${request.method()} ${path}`);
    if (request.method() === "GET" && path.endsWith("/snapshot")) traffic.snapshots.push(path);
  });
  page.on("websocket", socket => {
    const path = new URL(socket.url()).pathname;
    if (!path.startsWith("/api/")) return;
    traffic.sockets.push(path);
    socket.on("close", () => traffic.closes.push(path));
    socket.on("framereceived", ({ payload }) => traffic.frames.push(liveFrame(payload)));
  });
  return traffic;
}

async function jsonResponse<T>(pending: Promise<APIResponse>): Promise<T> {
  const response = await pending;
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

function liveLabel(page: Page) {
  return page.getByText("Live", { exact: true }).first();
}

test("20 live seats receive public changes without polling and recover missed updates", async ({ page: host, browser }, testInfo) => {
  test.setTimeout(300_000);
  const hostTraffic = trackGameTraffic(host);
  let roomTraffic: ReturnType<typeof trackGameTraffic> | undefined;
  host.once("popup", room => { roomTraffic = trackGameTraffic(room); });
  await host.goto("/?view=host");
  await host.getByLabel("Host password").fill(process.env.ELEPHANT_SMOKE_PASSWORD ?? "rehearsal");
  await host.getByRole("button", { name: "Sign in", exact: true }).click();
  const [createdResponse] = await Promise.all([
    host.waitForResponse(response => new URL(response.url()).pathname === "/api/host/games" && response.request().method() === "POST"),
    host.getByRole("button", { name: "Create a game" }).click(),
  ]);
  expect(createdResponse.status()).toBe(201);
  let game = (await createdResponse.json()) as HostEnvelope;
  const { id, code, joinUrl } = game.snapshot.game;
  const origin = new URL(joinUrl).origin;
  expect(typeof game.publicBoard.publicRevision).toBe("number");

  const [room] = await Promise.all([
    host.waitForEvent("popup"),
    host.getByRole("button", { name: "Open room board" }).click(),
  ]);
  await expect(room.getByRole("img", { name: /QR code/i })).toBeVisible();

  const gamePath = `/api/host/games/${id}`;
  const playerPath = `/api/player/games/${code}`;
  const csrf = await host.evaluate(() => localStorage.getItem("elephant-host-csrf"));
  expect(csrf).toBeTruthy();
  const commandHeaders = { Origin: origin, "X-CSRF-Token": csrf! };

  async function command(type: string, payload: Record<string, unknown> = {}) {
    game = await jsonResponse<HostEnvelope>(host.request.post(`${origin}${gamePath}/commands`, {
      headers: commandHeaders,
      data: { type, payload, commandId: randomUUID(), expectedGameVersion: game.snapshot.game.version },
    }));
  }

  const seats: Array<{ page: Page; traffic: ReturnType<typeof trackGameTraffic>; id: string; name: string }> = [];
  try {
    for (let seat = 1; seat <= 20; seat += 1) {
      const phone = await browser.newPage({ viewport: { width: 375, height: 650 }, isMobile: true, hasTouch: true });
      const name = `Live seat ${String(seat).padStart(2, "0")}`;
      const guest = { page: phone, traffic: trackGameTraffic(phone), id: "", name };
      seats.push(guest);
      await phone.goto(joinUrl);
      await phone.getByLabel("Your display name").fill(name);
      await phone.getByLabel("Your pronouns").fill("they/them");
      const [joinResponse] = await Promise.all([
        phone.waitForResponse(response => new URL(response.url()).pathname === `${playerPath}/join` && response.request().method() === "POST"),
        phone.getByRole("button", { name: "Join game", exact: true }).click(),
      ]);
      expect(joinResponse.ok(), await joinResponse.text()).toBe(true);
      guest.id = (await joinResponse.json()).snapshot.player.playerId;
      await expect(phone.getByRole("heading", { name: /You.re in/ })).toBeVisible();
    }

    const [first, unreliable, picker, favorite, observer, ...rest] = seats;
    game = await jsonResponse<HostEnvelope>(host.request.get(`${origin}${gamePath}/snapshot`));
    await expect(host.getByRole("heading", { name: "Players (20)", exact: true })).toBeVisible();
    await expect(room.getByText(rest.at(-1)!.name, { exact: true })).toBeVisible();
    await Promise.all([host, ...seats.map(seat => seat.page)].map(async page => expect(liveLabel(page)).toBeVisible()));

    const playerReadCount = () => seats.reduce((sum, seat) => sum + seat.traffic.snapshots.length, 0);
    const playerSocketCount = () => seats.reduce((sum, seat) => sum + seat.traffic.sockets.length, 0);
    const playerHttpCount = () => seats.reduce((sum, seat) => sum + seat.traffic.apiRequests.length, 0);
    const idle = {
      playerSnapshots: playerReadCount(), playerSockets: playerSocketCount(), playerHttp: playerHttpCount(),
      hostSnapshots: hostTraffic.snapshots.length, hostSockets: hostTraffic.sockets.length, hostHttp: hostTraffic.apiRequests.length,
    };
    // Wait longer than the previous visible-phone polling interval with all seats connected.
    await new Promise(resolve => setTimeout(resolve, 17_000));
    const idleCounts = {
      playerSnapshots: playerReadCount() - idle.playerSnapshots,
      playerSockets: playerSocketCount() - idle.playerSockets,
      playerHttp: playerHttpCount() - idle.playerHttp,
      hostSnapshots: hostTraffic.snapshots.length - idle.hostSnapshots,
      hostSockets: hostTraffic.sockets.length - idle.hostSockets,
      hostHttp: hostTraffic.apiRequests.length - idle.hostHttp,
    };
    expect(idleCounts).toEqual({ playerSnapshots: 0, playerSockets: 0, playerHttp: 0, hostSnapshots: 0, hostSockets: 0, hostHttp: 0 });
    await Promise.all([host, ...seats.map(seat => seat.page)].map(async page => expect(liveLabel(page)).toBeVisible()));

    const upgradeHeaders = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" };
    const roleDenied = await first.page.request.get(`${origin}${gamePath}/live`, { headers: { ...upgradeHeaders, Origin: origin } });
    expect(roleDenied.status()).toBe(401);
    for (const invalidOrigin of [undefined, "https://example.invalid"]) {
      const headers = invalidOrigin ? { ...upgradeHeaders, Origin: invalidOrigin } : upgradeHeaders;
      const originDenied = await first.page.request.get(`${origin}${playerPath}/live`, { headers });
      expect(originDenied.status()).toBe(403);
    }

    // Capture an old startup response, let the genuine socket receive a newer lobby change, then release it.
    const snapshotRoute = (url: URL) => url.pathname === `${playerPath}/snapshot`;
    let releaseSnapshot!: () => void;
    let markCaptured!: (revision: number) => void;
    const release = new Promise<void>(resolve => { releaseSnapshot = resolve; });
    const captured = new Promise<number>(resolve => { markCaptured = resolve; });
    await observer.page.route(snapshotRoute, async route => {
      const response = await route.fetch();
      const data = await response.json() as { publicBoard: PublicBoard };
      markCaptured(data.publicBoard.publicRevision);
      await release;
      await route.fulfill({ response });
    }, { times: 1 });
    const framesBeforeReload = observer.traffic.frames.length;
    try {
      await observer.page.reload({ waitUntil: "domcontentloaded" });
      await expect.poll(() => observer.traffic.frames.slice(framesBeforeReload).some(frame => frame.type === "hello")).toBe(true);
      const oldRevision = await captured;
      favorite.name = "Renamed during startup";
      await command("RENAME_PLAYER", { playerId: favorite.id, name: favorite.name });
      expect(game.publicBoard.publicRevision).toBeGreaterThan(oldRevision);
      await expect.poll(() => observer.traffic.frames.slice(framesBeforeReload).some(frame => frame.type === "update" && frame.revision === game.publicBoard.publicRevision)).toBe(true);
    } finally {
      releaseSnapshot();
    }
    await expect(liveLabel(observer.page)).toBeVisible();
    await expect(observer.page.getByText(favorite.name, { exact: true })).toBeVisible();
    await expect(room.getByText(favorite.name, { exact: true })).toBeVisible();

    const photoResult = await first.page.evaluate(async (endpoint) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#386b43";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("JPEG fixture failed")), "image/jpeg"));
      const response = await fetch(endpoint, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "image/jpeg", "X-CSRF-Token": localStorage.getItem("elephant-player-csrf")! },
        body: image,
      });
      return { status: response.status, body: await response.text() };
    }, `${playerPath}/photo`);
    expect(photoResult.status, photoResult.body).toBe(200);
    const photoPath = `/api/photos/players/${first.id}`;
    await expect.poll(() => observer.traffic.apiRequests.includes(`GET ${photoPath}`)).toBe(true);
    await expect.poll(() => hostTraffic.apiRequests.includes(`GET ${photoPath}`)).toBe(true);
    const roomPlayer = room.locator(".board-roster .person").filter({ has: room.getByText(first.name, { exact: true }) });
    await expect(roomPlayer.locator("img").first()).toHaveJSProperty("naturalWidth", 256);

    await command("SET_BOX_ASSIGNMENT", { zonkColor: "blue" });
    await command("START_OPENING");
    for (let opened = 1; opened <= seats.length; opened += 1) {
      const gift = game.publicBoard.gifts.find(candidate => candidate.holder?.kind === "wrapped");
      expect(gift).toBeDefined();
      await command("CONFIRM_OPENING", { giftId: gift!.id, revealedName: `Live gift ${opened}` });
    }
    await command("START_ROUND_2");
    await Promise.all(seats.map(seat => expect.poll(() => seat.traffic.frames.some(frame =>
      frame.type === "update" && frame.revision === game.publicBoard.publicRevision,
    )).toBe(true)));
    const swapReadsBefore = playerReadCount();
    const target = game.publicBoard.gifts.find(gift => gift.id === game.snapshot.host.legalTargets[0]?.giftId);
    expect(target).toBeDefined();
    const swapActorId = game.publicBoard.decisionPlayerId;
    await command("ROUND_2_SWAP", { targetGiftId: target!.id });
    expect(game.publicBoard.gifts.find(gift => gift.id === target!.id)?.holderId).toBe(swapActorId);
    await Promise.all(seats.map(seat => expect.poll(() => seat.traffic.frames.some(frame =>
      frame.type === "update" && frame.revision === game.publicBoard.publicRevision
      && frame.changes?.gifts?.some(gift => gift.id === target!.id && gift.holderId === swapActorId),
    )).toBe(true)));
    const swapSnapshotReads = playerReadCount() - swapReadsBefore;
    expect(swapSnapshotReads).toBe(0);

    const backgrounded = rest.at(-1)!;
    const backgroundCloses = backgrounded.traffic.closes.length;
    const backgroundRequests = backgrounded.traffic.apiRequests.length;
    const backgroundSockets = backgrounded.traffic.sockets.length;
    await backgrounded.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => backgrounded.traffic.closes.length).toBe(backgroundCloses + 1);
    const hiddenAt = Date.now();
    const swappedWhileHidden: string[] = [];
    for (let count = 0; count < 2; count += 1) {
      const giftId = game.snapshot.host.legalTargets[0]?.giftId;
      const actorId = game.publicBoard.decisionPlayerId;
      expect(giftId).toBeDefined();
      expect(actorId).toBeDefined();
      await command("ROUND_2_SWAP", { targetGiftId: giftId });
      expect(game.publicBoard.gifts.find(gift => gift.id === giftId)?.holderId).toBe(actorId);
      swappedWhileHidden.push(giftId!);
    }
    expect(backgrounded.traffic.apiRequests.length - backgroundRequests).toBe(0);
    expect(backgrounded.traffic.sockets.length - backgroundSockets).toBe(0);
    const wakeRevision = game.publicBoard.publicRevision;
    const latestGift = game.publicBoard.gifts.find(gift => gift.id === swappedWhileHidden.at(-1))!;
    const latestHolder = game.publicBoard.players.find(player => player.id === latestGift.holderId)!;
    const wakeAt = Date.now();
    const [resumed] = await Promise.all([
      backgrounded.page.waitForResponse(response => new URL(response.url()).pathname === `${playerPath}/snapshot` && response.request().method() === "GET"),
      backgrounded.page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      }),
    ]);
    expect(resumed.ok(), await resumed.text()).toBe(true);
    const resumedSnapshot = await resumed.json();
    expect(resumedSnapshot.snapshot.player.playerId).toBe(backgrounded.id);
    expect(resumedSnapshot.publicBoard.publicRevision).toBe(wakeRevision);
    await expect(liveLabel(backgrounded.page)).toBeVisible();
    await backgrounded.page.getByRole("tab", { name: "Gifts", exact: true }).click();
    const resumedGift = backgrounded.page.locator(".gift-row").filter({ has: backgrounded.page.getByText(latestGift.name, { exact: true }) });
    await expect(resumedGift.getByText(latestHolder.name, { exact: true })).toBeVisible();
    const visibleRecovery = { hiddenMs: wakeAt - hiddenAt, wakeToCurrentHoldingMs: Date.now() - wakeAt, missedSwaps: swappedWhileHidden.length };

    for (let action = 0; !game.publicBoard.roundDivider && action < seats.length + 1; action += 1) await command("ROUND_2_PASS");
    expect(game.publicBoard.roundDivider?.nextRound).toBe(3);
    await command("START_ROUND_3");
    await command("DRAW_ROUND_3");
    const poolFavorite = seats.find(seat => seat.id === game.publicBoard.decisionPlayerId)!;
    expect(poolFavorite).toBeDefined();
    const bettor = picker.id === poolFavorite.id ? rest[1] : picker;
    await expect(bettor.page.getByRole("tab", { name: /^Pool/ })).toBeVisible();
    await bettor.page.getByRole("tab", { name: /^Pool/ }).click();
    await observer.page.getByRole("tab", { name: "Players", exact: true }).click();
    const privateFavoriteFrames = observer.traffic.frames.length;
    const pick = bettor.page.getByLabel("Pick 1", { exact: true });
    await pick.selectOption(poolFavorite.id);
    await expect(bettor.page.getByText(/Saved · Placed/)).toBeVisible();
    await expect(observer.page.locator(".player-row").filter({ hasText: poolFavorite.name }).getByText("Zonk pool favorite", { exact: true })).toBeVisible();
    const favoriteFrame = observer.traffic.frames.slice(privateFavoriteFrames).find(frame => frame.changes?.pool?.favoritePlayerIds?.includes(poolFavorite.id));
    expect(favoriteFrame).toBeDefined();
    expect(favoriteFrame?.changes?.pool).toMatchObject({ favoritePlayerIds: [poolFavorite.id] });
    expect(JSON.stringify(favoriteFrame)).not.toMatch(/"(?:slots|slotId|bettorId|targetPlayerId|placedAt|csrfToken|boxContents)"/);
    await observer.page.getByRole("tab", { name: /^Pool/ }).click();
    await expect(observer.page.getByLabel("Pick 1", { exact: true })).toHaveValue("");

    const lockReadsBefore = playerReadCount();
    await command("PASS_AND_LOCK");
    expect(game.snapshot.game.phase).toBe("round3");
    await expect(pick).toHaveValue("");
    await Promise.all(seats.map(seat => expect.poll(() => seat.traffic.frames.some(frame =>
      frame.type === "update" && frame.revision === game.publicBoard.publicRevision,
    )).toBe(true)));
    const lockSnapshotReads = playerReadCount() - lockReadsBefore;
    expect(lockSnapshotReads).toBe(0);

    async function dropArchiveFrame(seat: typeof first, disconnect: boolean) {
      const report = { connections: 0, droppedRevision: undefined as number | undefined, watermarkRevision: undefined as number | undefined };
      await seat.page.routeWebSocket(url => url.pathname === `${playerPath}/live`, connection => {
        report.connections += 1;
        connection.connectToServer().onMessage(async payload => {
          const frame = liveFrame(payload);
          if (report.droppedRevision === undefined && frame.type === "update" && frame.changes?.archived === true) {
            report.droppedRevision = frame.revision;
            if (disconnect) await connection.close({ code: 4100, reason: "rehearsal disconnect" });
          } else {
            if (frame.type === "watermark") report.watermarkRevision = frame.revision;
            connection.send(payload);
          }
        });
      });
      await seat.page.reload();
      await expect(liveLabel(seat.page)).toBeVisible();
      return { report, readsBefore: seat.traffic.snapshots.length, connectionsBefore: report.connections };
    }

    const disconnecting = rest[0];
    const [heartbeat, reconnect] = await Promise.all([
      dropArchiveFrame(unreliable, false), dropArchiveFrame(disconnecting, true),
    ]);
    await host.getByRole("button", { name: "Close and open new game", exact: true }).click();
    const closeDialog = host.getByRole("dialog", { name: "Close and open new game?" });
    await closeDialog.getByLabel(/Type.*New Game.*to proceed/).fill("New Game");
    const archiveStart = Date.now();
    const [archived] = await Promise.all([
      host.waitForResponse(response => new URL(response.url()).pathname === `${gamePath}/close-and-new` && response.request().method() === "POST", { timeout: 45_000 }),
      closeDialog.getByRole("button", { name: "Close game and open new lobby" }).click(),
    ]);
    expect(archived.ok(), await archived.text()).toBe(true);
    const archiveResponseMs = Date.now() - archiveStart;
    await expect(first.page.getByRole("heading", { name: "Game over", exact: true })).toBeVisible({ timeout: 25_000 });
    await expect.poll(() => ({ heartbeat: heartbeat.report.droppedRevision, reconnect: reconnect.report.droppedRevision }), { timeout: 20_000 })
      .toEqual({ heartbeat: expect.any(Number), reconnect: expect.any(Number) });
    await expect(unreliable.page.getByRole("heading", { name: "Game over", exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(disconnecting.page.getByRole("button", { name: "Give feedback", exact: true })).toBeVisible({ timeout: 25_000 });
    const heartbeatSnapshotReads = unreliable.traffic.snapshots.length - heartbeat.readsBefore;
    const reconnectSnapshotReads = disconnecting.traffic.snapshots.length - reconnect.readsBefore;
    expect(heartbeatSnapshotReads).toBe(1);
    expect(heartbeat.report.watermarkRevision).toBe(heartbeat.report.droppedRevision);
    expect(heartbeat.report.connections).toBe(heartbeat.connectionsBefore);
    expect(reconnectSnapshotReads).toBeGreaterThan(0);
    expect(reconnect.report.connections).toBeGreaterThan(reconnect.connectionsBefore);
    await unreliable.page.reload();
    await expect(unreliable.page.getByRole("button", { name: "Give feedback", exact: true })).toBeVisible();
    await room.reload();
    await expect(room.getByRole("img", { name: /QR code/i })).toBeVisible();
    expect(roomTraffic?.apiRequests).toEqual([]);
    expect(roomTraffic?.sockets).toEqual([]);

    const trafficCounts = { players: seats.length, idleSeconds: 17, ...idleCounts, swapSnapshotReads, lockSnapshotReads, visibleRecovery, archiveResponseMs, heartbeatSnapshotReads, reconnectSnapshotReads, projectorApiRequests: 0, projectorWebSockets: 0 };
    console.log("Live traffic counts", trafficCounts);
    await testInfo.attach("live traffic counts", {
      body: JSON.stringify(trafficCounts),
      contentType: "application/json",
    });
  } finally {
    await Promise.all(seats.map(seat => seat.page.close()));
  }
});
