import { describe, expect, it, vi } from "vitest";
import { normalizePhotoBlob, readPhoto } from "../src/worker/photos";

const minimalJpeg = [0xff, 0xd8, 0xff, 0xd9];

describe("D1 photo BLOB decoding", () => {
  it("serves a D1 number-array BLOB as binary bytes instead of comma-separated text", async () => {
    const bytes = normalizePhotoBlob(minimalJpeg);
    const response = new Response(bytes, { headers: { "Content-Type": "image/jpeg" } });

    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(minimalJpeg);
    expect(await new Response(minimalJpeg as unknown as BodyInit).text()).toBe("255,216,255,217");
  });

  it("supports ArrayBuffer adapters and rejects non-JPEG stored data", () => {
    expect([...normalizePhotoBlob(Uint8Array.from(minimalJpeg).buffer)]).toEqual(minimalJpeg);
    expect(() => normalizePhotoBlob([1, 2, 3, 4])).toThrow("not a valid JPEG");
    expect(() => normalizePhotoBlob([0xff, 0xd8, 999, 0xd9])).toThrow("could not be decoded");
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
    expect(photo.jpeg).toBeInstanceOf(Uint8Array);
    expect([...photo.jpeg]).toEqual(minimalJpeg);
  });
});
