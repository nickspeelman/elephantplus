import { describe, expect, it, vi } from "vitest";
import { MAX_PROFILE_GIF_BYTES, MAX_PROFILE_GIF_EDGE, MAX_PROFILE_GIF_FRAMES } from "../src/shared/profile-gif";
import { sanitizeProfileGif } from "../src/worker/gif";
import { normalizePhotoBlob, readPhoto } from "../src/worker/photos";

const minimalJpeg = [0xff, 0xd8, 0xff, 0xd9];
const gifHeader = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 255, 0];
const loop = [0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0];
const gifFrame = (codes: number) => [0x21, 0xf9, 4, 4, 20, 0, 0, 0, 0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, codes, 0x0a, 0];
const redFrame = gifFrame(0x04);
const greenFrame = gifFrame(0x4c);
const twoFrameGif = Uint8Array.from([...gifHeader, ...loop, ...redFrame, ...greenFrame, 0x3b]);

describe("D1 photo BLOB decoding", () => {
  it("serves a D1 number-array BLOB as binary bytes instead of comma-separated text", async () => {
    const { bytes, contentType } = normalizePhotoBlob(minimalJpeg, "player");
    const response = new Response(bytes, { headers: { "Content-Type": contentType } });

    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(minimalJpeg);
    expect(await new Response(minimalJpeg as unknown as BodyInit).text()).toBe("255,216,255,217");
  });

  it("supports ArrayBuffer adapters and rejects unknown formats and invalid bytes", () => {
    expect([...normalizePhotoBlob(Uint8Array.from(minimalJpeg).buffer, "gift").bytes]).toEqual(minimalJpeg);
    expect(() => normalizePhotoBlob([1, 2, 3, 4], "player")).toThrow("format is invalid");
    expect(() => normalizePhotoBlob([0xff, 0xd8, 999, 0xd9], "player")).toThrow("could not be decoded");
  });

  it("normalizes the number-array value returned by an actual D1 read boundary", async () => {
    const first = vi.fn().mockResolvedValue({
      revision: 4,
      jpeg: minimalJpeg,
      width: 1,
      height: 1,
      updated_at: "2026-12-11T12:00:00.000Z",
    });
    const bind = vi.fn().mockReturnValue({ first });
    const prepare = vi.fn().mockReturnValue({ bind });

    const photo = await readPhoto({ prepare } as unknown as D1Database, "game-1", "player", "player-1");

    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("FROM photos"));
    expect(bind).toHaveBeenCalledWith("game-1", "player", "player-1");
    expect(photo.contentType).toBe("image/jpeg");
    expect(photo.bytes).toBeInstanceOf(Uint8Array);
    expect([...photo.bytes]).toEqual(minimalJpeg);
  });

  it("serves an animated profile GIF as binary bytes and rejects it for a gift", async () => {
    const first = vi.fn().mockResolvedValue({ revision: 6, jpeg: [...twoFrameGif], width: 2, height: 1, updated_at: "2026-12-11T12:00:00.000Z" });
    const bind = vi.fn().mockReturnValue({ first });
    const db = { prepare: vi.fn().mockReturnValue({ bind }) } as unknown as D1Database;
    const photo = await readPhoto(db, "game-1", "player", "player-1");
    const response = new Response(photo.bytes, { headers: { "Content-Type": photo.contentType } });
    expect(response.headers.get("Content-Type")).toBe("image/gif");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(twoFrameGif);
    await expect(readPhoto(db, "game-1", "gift", "gift-1")).rejects.toMatchObject({ code: "photo_corrupt" });
  });
});

describe("profile GIF validation and metadata removal", () => {
  it("retains both complete frames, their control blocks and the loop extension", () => {
    expect(sanitizeProfileGif(twoFrameGif)).toEqual({ bytes: twoFrameGif, width: 2, height: 1 });
  });

  it("removes comments, non-loop application extensions, and trailing payloads", () => {
    const comment = [0x21, 0xfe, 4, ...Buffer.from("name"), 0];
    const metadata = [0x21, 0xff, 11, ...Buffer.from("PRIVATEINFO"), 3, 1, 2, 3, 0];
    const malformedLoop = [0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 4, 1, 2, 3, 4, 0];
    const source = Uint8Array.from([...gifHeader, ...comment, ...metadata, ...malformedLoop, ...loop, ...redFrame, ...greenFrame, 0x3b, 1, 2]);
    expect(sanitizeProfileGif(source).bytes).toEqual(twoFrameGif);
  });

  it("rejects truncated GIFs, invalid frame positions, and JPEG bytes labeled as GIF", () => {
    const offScreenFrame = [...redFrame];
    offScreenFrame[9] = 2;
    expect(() => sanitizeProfileGif(Uint8Array.from([...gifHeader, ...offScreenFrame, 0x3b]))).toThrow("GIF is incomplete or invalid");
    expect(() => sanitizeProfileGif(twoFrameGif.subarray(0, twoFrameGif.length - 2))).toThrow("GIF is incomplete or invalid");
    expect(() => sanitizeProfileGif(Uint8Array.from(minimalJpeg))).toThrow("GIF is incomplete or invalid");
  });

  it("bounds the byte count, logical canvas edge, and number of decoded frames", () => {
    const oversize = [...gifHeader];
    oversize[6] = MAX_PROFILE_GIF_EDGE + 1;
    const excessiveFrames = Array.from({ length: MAX_PROFILE_GIF_FRAMES + 1 }, () => redFrame).flat();
    expect(() => sanitizeProfileGif(new Uint8Array(MAX_PROFILE_GIF_BYTES + 1))).toThrow("no larger than 256 KiB");
    expect(() => sanitizeProfileGif(Uint8Array.from([...oversize, ...redFrame, 0x3b]))).toThrow("192 × 192 pixels");
    expect(() => sanitizeProfileGif(Uint8Array.from([...gifHeader, ...excessiveFrames, 0x3b]))).toThrow("at most 60 frames");
  });
});
