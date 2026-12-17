import { GifReader, GifWriter } from "omggif";
import { describe, expect, it } from "vitest";
import { MAX_PROFILE_GIF_SOURCE_BYTES, PROFILE_GIF_MIME } from "../src/shared/profile-gif";
import { planProfileGifFrames, validateProfileGifSource } from "../src/ui/animated-gif";

function profileGif(canvasEdge = 2, frameLeft = 0, firstFrameDelay = 10): Blob {
  const data: number[] = [];
  const writer = new GifWriter(data, canvasEdge, canvasEdge, { palette: [0xff0000, 0x0000ff], loop: 0 });
  writer.addFrame(frameLeft, 0, 1, 1, [0], { delay: firstFrameDelay });
  writer.addFrame(frameLeft, 0, 1, 1, [1], { delay: 10 });
  writer.end();
  return new Blob([new Uint8Array(data)], { type: PROFILE_GIF_MIME });
}

describe("profile GIF crop input", () => {
  it("accepts animated GIF frames within the logical image", async () => {
    await expect(validateProfileGifSource(profileGif())).resolves.toBeUndefined();
  });

  it("leaves time for a second frame when the first hold reaches the clip limit", async () => {
    const reader = new GifReader(new Uint8Array(await profileGif(2, 0, 600).arrayBuffer()));
    expect(planProfileGifFrames(reader)).toEqual([
      { frameIndex: 0, delay: 5900 },
      { frameIndex: 1, delay: 100 },
    ]);
  });

  it("checks file size and canvas size before previewing the GIF", async () => {
    const oversizedGif = new Blob([new Uint8Array(MAX_PROFILE_GIF_SOURCE_BYTES + 1)]);
    await expect(validateProfileGifSource(oversizedGif)).rejects.toThrow(/under 8 MB/);
    await expect(validateProfileGifSource(profileGif(2048))).rejects.toThrow(/1536 pixels/);
  });

  it("rejects a frame extending outside the GIF canvas and fake GIFs", async () => {
    await expect(validateProfileGifSource(profileGif(2, 2))).rejects.toThrow(/invalid frame/);
    await expect(validateProfileGifSource(new Blob(["This is not a GIF"], { type: PROFILE_GIF_MIME }))).rejects.toThrow(/could not be opened/);
  });
});
