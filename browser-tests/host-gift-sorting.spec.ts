import { expect, test } from "@playwright/test";

const gameId = "host-gift-sorting";
const players = [
  { id: "actor", name: "Maya", pronouns: "she/her", status: "trading" },
  { id: "p1", name: "Lee", pronouns: "they/them", status: "trading", giftId: "gift-a" },
  { id: "p2", name: "Jo", pronouns: "he/him", status: "trading", giftId: "gift-b" },
  { id: "p3", name: "Ari", pronouns: "they/them", status: "trading", giftId: "gift-z" },
];
const playerGifts = [
  { id: "gift-a", name: "Lamp 10", holderKind: "player", holderId: "p1", holderName: "Lee" },
  { id: "gift-b", name: "lamp 2", holderKind: "player", holderId: "p2", holderName: "Jo" },
  { id: "gift-z", name: "Basket", holderKind: "player", holderId: "p3", holderName: "Ari" },
];
const hostGifts = [
  { id: "gift-host-a", name: "Tray 10", holderKind: "host", holderSlotId: "host-a", holderName: "Host" },
  { id: "gift-host-b", name: "Tray 2", holderKind: "host", holderSlotId: "host-b", holderName: "Host" },
];
const wrappedGifts = [10, 2, 1].map((number) => ({
  id: `wrapped-${number}`,
  name: `Wrapped gift ${number}`,
  holderKind: "wrapped",
}));
const playerNamesInOrder = ["Basket", "lamp 2", "Lamp 10"];
const hostNamesInOrder = ["Tray 2", "Tray 10"];
const wrappedNamesInOrder = ["Wrapped gift 1", "Wrapped gift 2", "Wrapped gift 10"];

function hostSnapshot(phase: string, version: number) {
  const opening = phase === "opening";
  const reveal = phase === "reveal";
  const round3 = phase === "round3";
  const gifts = opening ? [...playerGifts, ...wrappedGifts] : [...playerGifts, ...hostGifts];
  const legalTargets = round3 ? [...hostGifts, ...playerGifts] : playerGifts;
  const action = opening ? "CONFIRM_OPENING" : reveal ? "CHOOSE_HOST_PRIZE" : round3 ? "ROUND_3_TAKE" : "ROUND_2_SWAP";
  const publicBoard = {
    gameId,
    code: "SORTED",
    phase,
    version,
    eventCursor: version,
    decisionPlayerId: "actor",
    scheduledPlayerId: "actor",
    players,
    gifts,
    settlement: reveal ? { revealed: true } : undefined,
  };
  return {
    snapshot: { ...publicBoard, publicBoard, host: { legalActions: [action], legalTargets } },
    publicBoard,
  };
}

test("host gift lists order by name and keep opening and target groups intact", async ({ page }) => {
  await page.addInitScript((id) => localStorage.setItem("elephant-host-last-game", id), gameId);
  await page.routeWebSocket(`**/api/host/games/${gameId}/live`, () => {});
  let response = hostSnapshot("opening", 1);
  await page.route(`**/api/host/games/${gameId}/snapshot`, (route) => route.fulfill({ json: response }));
  await page.goto("/?view=host");
  await expect(page.getByLabel("Wrapped gift").locator('option[value^="wrapped-"]')).toHaveText(wrappedNamesInOrder);
  await page.getByRole("tab", { name: "Gifts", exact: true }).click();
  const directory = page.getByRole("tabpanel", { name: "Gifts" });
  await expect(directory.locator(".gift-row__name strong")).toHaveText([...playerNamesInOrder, ...wrappedNamesInOrder]);
  await directory.getByText("Rename a gift", { exact: true }).click();
  await expect(directory.getByLabel("Gift to rename").locator('option[value^="gift-"]')).toHaveText(playerNamesInOrder);

  response = hostSnapshot("round2", 2);
  await page.reload();
  const playerTargets = page.getByRole("region", { name: "Player gifts" });
  await expect(playerTargets.locator(".gift-row__name strong")).toHaveText(playerNamesInOrder);
  await expect(page.getByRole("region", { name: "Host table" })).toHaveCount(0);
  await playerTargets.getByRole("button", { name: /^lamp 2 / }).click();
  await expect(page.getByRole("button", { name: "Swap", exact: true })).toBeEnabled();
  await page.getByRole("tab", { name: "Gifts", exact: true }).click();
  await expect(directory.locator(".gift-row__name strong")).toHaveText([...playerNamesInOrder, ...hostNamesInOrder]);

  response = hostSnapshot("round3", 3);
  await page.reload();
  const hostTargets = page.getByRole("region", { name: "Host table" });
  await expect(hostTargets.locator(".gift-row__name strong")).toHaveText(hostNamesInOrder);
  await expect(playerTargets.locator(".gift-row__name strong")).toHaveText(playerNamesInOrder);
  await hostTargets.getByRole("button", { name: /^Tray 2 / }).click();
  await expect(page.getByRole("button", { name: "Trade with host", exact: true })).toBeEnabled();

  response = hostSnapshot("reveal", 4);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Award / })).toHaveText(hostNamesInOrder.map((name) => `Award ${name}`));
});

test("the host opens and closes a sorted gift board over the projector's live view", async ({ page: host, context }) => {
  const extraNames = Array.from({ length: 16 }, (_, index) => `Present ${index + 1}`);
  const initial = hostSnapshot("round3", 1);
  const gifts = [
    ...initial.publicBoard.gifts.map(gift => ({ ...gift, lockOdds: 4.74, state: gift.id === "gift-b" ? "Locked" : "Available" })),
    ...extraNames.map((name, index) => ({ id: `extra-${index}`, name, holderName: "Host", lockOdds: index })).reverse(),
    { id: "box-red", name: "Mystery Box Red", kind: "box", holderName: "Host" },
  ];
  const board = { ...initial.publicBoard, gifts, players: players.map(player => player.id === "p2" ? { ...player, status: "locked" } : player) };
  const snapshot = { ...initial.snapshot, publicBoard: board, host: { ...initial.snapshot.host, legalActions: ["PASS_AND_PLAY"] } };
  await host.addInitScript((id) => localStorage.setItem("elephant-host-last-game", id), gameId);
  await host.routeWebSocket(`**/api/host/games/${gameId}/live`, () => {});
  await host.route(`**/api/host/games/${gameId}/snapshot`, route => route.fulfill({ json: { snapshot, publicBoard: board } }));
  await host.route(`**/api/host/games/${gameId}/commands`, route => {
    const next = { ...board, version: 2, eventCursor: 2, decisionPlayerId: "p1", scheduledPlayerId: "p1" };
    return route.fulfill({ json: { snapshot: { ...snapshot, publicBoard: next }, publicBoard: next } });
  });
  await host.goto("/?view=host");

  const room = await context.newPage();
  await room.setViewportSize({ width: 1280, height: 720 });
  const roomRequests: string[] = [];
  room.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) roomRequests.push(request.url()); });
  await room.goto(`/?view=board&game=${gameId}`);
  const live = room.getByRole("region", { name: "Acting now" });
  const giftBoard = room.getByRole("region", { name: "Gift board" });
  const open = host.getByRole("button", { name: "Open gift board", exact: true });
  const close = host.getByRole("button", { name: "Close gift board", exact: true });
  await expect(live.getByRole("heading", { name: "Maya" })).toBeVisible();
  await open.click();
  await expect(giftBoard).toBeVisible();
  await expect(live).toHaveCount(0);
  const names = giftBoard.getByRole("rowheader");
  await expect(names).toHaveText([...playerNamesInOrder, "Mystery Box Red", ...extraNames, ...hostNamesInOrder]);
  const lamp = giftBoard.getByRole("row", { name: /Lamp 10/ });
  await expect(lamp.getByRole("cell", { name: "Lee", exact: true })).toBeVisible();
  await expect(lamp.getByRole("cell", { name: "4.7%", exact: true })).toBeVisible();
  const lockedGift = giftBoard.getByRole("row", { name: /lamp 2/ });
  await expect(lockedGift.getByRole("cell", { name: "Jo", exact: true })).toHaveClass("gift-board__holder--locked");
  await expect(lockedGift.getByRole("cell", { name: "Locked", exact: true })).toBeVisible();
  await expect(names.last()).toBeInViewport({ ratio: 1 });
  await expect(room.getByRole("group", { name: "Rejoin the room" }).getByRole("img", { name: /QR code/ })).toBeInViewport({ ratio: 1 });
  await room.reload();
  await expect(giftBoard).toBeVisible();
  await close.click();
  await expect(giftBoard).toHaveCount(0);
  await expect(live.getByRole("heading", { name: "Maya" })).toBeVisible();
  await open.click();
  await expect(giftBoard).toBeVisible();
  await host.getByRole("button", { name: "Pass and play", exact: true }).click();
  await expect(giftBoard).toHaveCount(0);
  await expect(live.getByRole("heading", { name: "Lee" })).toBeVisible();
  await expect(open).toBeVisible();
  expect(roomRequests).toEqual([]);
});
