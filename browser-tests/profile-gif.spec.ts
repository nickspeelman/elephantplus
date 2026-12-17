import { expect, test } from "@playwright/test";
import { GifReader, GifWriter } from "omggif";
import { MAX_PROFILE_GIF_BYTES, MAX_PROFILE_GIF_EDGE } from "../src/shared/profile-gif";

function fixtureGif(): Buffer {
  const width = 80;
  const height = 48;
  const bytes: number[] = [];
  const writer = new GifWriter(bytes, width, height, { loop: 0, palette: [0xe02020, 0x18c040, 0x2255cc, 0xf5cd20] });
  for (const color of [0, 1, 2, 0]) {
    const pixels = Array.from({ length: width * height }, (_, index) => index % width < width / 2 ? color : 3);
    writer.addFrame(0, 0, width, height, pixels, { delay: 5 });
  }
  return Buffer.from(bytes.slice(0, writer.end()));
}

test("a cropped profile GIF stays animated on phones, the host console and the room board", async ({ page: host, browser }) => {
  await host.goto("/?view=host");
  await host.getByLabel("Host password").fill(process.env.ELEPHANT_SMOKE_PASSWORD ?? "rehearsal");
  await host.getByRole("button", { name: "Sign in", exact: true }).click();
  const [created] = await Promise.all([
    host.waitForResponse((response) => response.url().endsWith("/api/host/games") && response.request().method() === "POST"),
    host.getByRole("button", { name: "Create a game" }).click(),
  ]);
  expect(created.status()).toBe(201);
  const joinUrl: string = (await created.json()).snapshot.game.joinUrl;
  const [room] = await Promise.all([
    host.waitForEvent("popup"),
    host.getByRole("button", { name: "Open room board" }).click(),
  ]);
  const roomRequests: string[] = [];
  room.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) roomRequests.push(request.url());
  });

  const phone = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
  await phone.goto(joinUrl);
  await phone.getByLabel("Your display name").fill("Maya");
  await phone.getByLabel("Your pronouns").fill("she/her");
  await phone.getByRole("button", { name: "Join game" }).click();
  await phone.getByText("Add your optional photo", { exact: true }).click();
  await phone.getByLabel("Add your photo", { exact: true }).setInputFiles({
    name: "snow-day.gif", mimeType: "application/octet-stream", buffer: fixtureGif(),
  });
  await expect(phone.getByText("The saved circle will keep moving.", { exact: false })).toBeVisible();
  await phone.getByRole("slider", { name: "Zoom", exact: true }).fill("2");
  await phone.getByText("Position sliders", { exact: true }).click();
  await phone.getByRole("slider", { name: "Move photo left or right" }).fill("1");

  const [uploaded, downloaded] = await Promise.all([
    phone.waitForResponse((response) => response.url().endsWith("/photo") && response.request().method() === "PUT"),
    phone.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/api/photos/players/") && response.ok()),
    phone.getByRole("button", { name: "Save photo", exact: true }).click(),
  ]);
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  expect(uploaded.request().headers()["content-type"]).toBe("image/gif");
  expect(downloaded.headers()["content-type"]).toBe("image/gif");
  const savedBytes = await downloaded.body();
  expect(savedBytes.byteLength).toBeLessThanOrEqual(MAX_PROFILE_GIF_BYTES);
  const saved = new GifReader(savedBytes);
  expect(saved.width).toBe(saved.height);
  expect(saved.width).toBeLessThanOrEqual(MAX_PROFILE_GIF_EDGE);
  expect(saved.numFrames()).toBe(4);
  expect(saved.loopCount()).toBe(0);
  for (const [index, color] of [0, 1, 2, 0].entries()) {
    const pixels = new Uint8ClampedArray(saved.width * saved.height * 4);
    saved.decodeAndBlitFrameRGBA(index, pixels);
    const centerOffset = (Math.floor(saved.height / 2) * saved.width + Math.floor(saved.width / 2)) * 4;
    expect(pixels[centerOffset + color]).toBeGreaterThan(175);
    expect([...pixels.slice(0, 3)]).toEqual([255, 255, 255]);
    expect(saved.frameInfo(index).delay).toBe(5);
  }
  const portrait = (page: typeof phone) => page.locator('[aria-label="Maya photo"] .avatar__gif').first();
  const expectGifPortrait = async (page: typeof phone) => {
    await expect(portrait(page)).toHaveAttribute("src", /^data:image\/gif;base64,R0lGOD/);
    await expect(portrait(page)).toHaveJSProperty("naturalWidth", saved.width);
  };
  // Both the host and the board receive the upload live.
  await Promise.all([phone, host, room].map(expectGifPortrait));
  await room.bringToFront();
  const livePortrait = portrait(room);
  const firstVisibleFrame = await livePortrait.screenshot({ animations: "allow" });
  await expect.poll(async () => {
    const visibleFrame = await livePortrait.screenshot({ animations: "allow" });
    return visibleFrame.equals(firstVisibleFrame);
  }, { intervals: [30, 55, 85, 130], message: "The portrait should visibly animate on the projector." }).toBe(false);

  // The reconnected host sends the portrait to the reopened board without a board API request.
  await Promise.all([host.reload(), phone.reload()]);
  await Promise.all([host, phone].map(expectGifPortrait));
  await room.reload();
  await expectGifPortrait(room);
  await phone.emulateMedia({ reducedMotion: "reduce" });
  await expect(portrait(phone)).toBeHidden();
  await expect(phone.locator('[aria-label="Maya photo"] .avatar__gif-initials').first()).toBeVisible();
  expect(roomRequests).toEqual([]);
  await phone.close();
});
