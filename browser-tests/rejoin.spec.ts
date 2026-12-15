import { expect, test, type Page } from "@playwright/test";

test("ordinary room invites reopen saved seats and support short links or spoken codes", async ({ page: host, browser }) => {
  await host.goto("/?view=host");
  await host.getByLabel("Host password").fill(process.env.ELEPHANT_SMOKE_PASSWORD ?? "rehearsal");
  await host.getByRole("button", { name: "Sign in", exact: true }).click();
  const createPending = host.waitForResponse((response) => response.url().endsWith("/api/host/games") && response.status() === 201);
  await host.getByRole("button", { name: "Create a game", exact: true }).click();
  const created = await createPending;
  const { snapshot } = await created.json();
  const { id: gameId, joinUrl } = snapshot.game;
  const apiOrigin = new URL(created.url()).origin;
  const csrf = (await created.headerValue("x-csrf-token"))!;
  const gameCode = new URL(joinUrl).searchParams.get("game");
  const guest = await browser.newContext({ viewport: { width: 375, height: 670 }, isMobile: true, hasTouch: true });
  const otherGuest = await browser.newContext();

  async function join(page: Page, name: string) {
    await page.goto(joinUrl);
    await page.getByLabel("Your display name").fill(name);
    await page.getByLabel("Your pronouns").fill("they/them");
    const joined = page.waitForResponse((response) => response.url().endsWith("/join") && response.status() === 201);
    await page.getByRole("button", { name: "Join game" }).click();
    await expect(page.getByRole("heading", { name: "You’re in" })).toBeVisible();
    return (await (await joined).json()).snapshot.player.playerId as string;
  }

  async function issue(playerId: string) {
    const issued = await host.request.post(`${apiOrigin}/api/host/games/${gameId}/players/${playerId}/recovery-links`, {
      headers: { "X-CSRF-Token": csrf },
      data: { commandId: `rejoin-browser-${playerId}` },
    });
    expect(issued.ok(), await issued.text()).toBe(true);
    return issued.json() as Promise<{ recoveryUrl: string; recoveryCode: string }>;
  }

  const firstTab = await guest.newPage();
  const firstId = await join(firstTab, "Rowan");
  const secondId = await join(await otherGuest.newPage(), "Sky");
  await expect(host.getByRole("heading", { name: "Players (2)", exact: true })).toBeVisible();
  await host.getByRole("button", { name: "Open private box setup" }).click();
  await host.getByRole("radio", { name: "Red box" }).check();
  const assignment = host.waitForResponse((response) => response.url().endsWith("/commands") && response.request().method() === "POST");
  await host.getByRole("button", { name: "Save box assignment" }).click();
  const assigned = await assignment;
  expect(assigned.ok(), await assigned.text()).toBe(true);
  await host.getByRole("button", { name: "Freeze roster & start Round 1" }).click();
  await expect(host.getByRole("heading", { name: "Round 1", exact: true })).toBeVisible();

  await firstTab.close();
  const reopened = await guest.newPage();
  const loaded = reopened.waitForResponse((response) => response.url().endsWith("/snapshot") && response.ok());
  await reopened.goto(joinUrl);
  expect((await (await loaded).json()).snapshot.player.playerId).toBe(firstId);
  await expect(reopened.getByRole("heading", { name: "Round 1", exact: true })).toBeVisible();

  const manual = await browser.newPage({ viewport: { width: 375, height: 670 }, isMobile: true, hasTouch: true });
  await manual.goto(joinUrl);
  await expect(manual.getByRole("heading", { name: "Rejoin the exchange" })).toBeVisible();
  await expect(manual.getByText(/Ask the host for a rejoin link/)).toBeVisible();
  await expect(manual.getByLabel("Game code")).toHaveValue(gameCode!);
  await expect(manual.getByLabel("Your display name")).toHaveCount(0);
  const firstIssue = await issue(firstId);
  await manual.getByLabel("Rejoin code").fill(firstIssue.recoveryCode.toLowerCase().replace("-", " "));
  const recovered = manual.waitForResponse((response) => response.url().endsWith("/recover") && response.ok());
  await manual.getByRole("button", { name: "Rejoin my seat" }).click();
  expect((await (await recovered).json()).snapshot.player.playerId).toBe(firstId);
  await reopened.reload();
  await expect(reopened.getByRole("heading", { name: "Rejoin the exchange" })).toBeVisible();

  const secondIssue = await issue(secondId);
  const linked = await browser.newPage();
  await linked.goto(secondIssue.recoveryUrl);
  await expect(linked.getByRole("heading", { name: "Rejoin the exchange" })).toBeVisible();
  await expect(linked.getByLabel("Game code")).toHaveValue(gameCode!);
  expect(new URL(linked.url()).hash).toBe("");
  const recoveredFromLink = linked.waitForResponse((response) => response.url().endsWith("/recover") && response.ok());
  await linked.getByRole("button", { name: "Rejoin my seat" }).click();
  expect((await (await recoveredFromLink).json()).snapshot.player.playerId).toBe(secondId);
  await expect(linked.getByRole("heading", { name: "Round 1", exact: true })).toBeVisible();
  await guest.close();
  await otherGuest.close();
  await manual.close();
  await linked.close();
});
