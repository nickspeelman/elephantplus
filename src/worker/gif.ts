import { hasGifHeader, MAX_PROFILE_GIF_BYTES, MAX_PROFILE_GIF_EDGE, MAX_PROFILE_GIF_FRAMES } from "../shared/profile-gif";
import { HttpError } from "./types";

const NETSCAPE_LOOP_ID = [0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30];

function invalidGif(): never {
  throw new HttpError(415, "The profile GIF is incomplete or invalid.", "invalid_gif");
}

function word(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function tableBytes(packed: number): number {
  return (packed & 0x80) ? 3 * (2 << (packed & 7)) : 0;
}

function endOfSubBlocks(bytes: Uint8Array, cursor: number): number {
  while (cursor < bytes.length) {
    const size = bytes[cursor++]!;
    if (size === 0) return cursor;
    cursor += size;
  }
  return invalidGif();
}

export function sanitizeProfileGif(input: Uint8Array): { bytes: Uint8Array<ArrayBuffer>; width: number; height: number } {
  if (input.byteLength > MAX_PROFILE_GIF_BYTES) {
    throw new HttpError(413, "Profile GIFs must be no larger than 256 KiB.", "photo_too_large");
  }
  if (input.length < 13 || !hasGifHeader(input)) invalidGif();

  const width = word(input, 6);
  const height = word(input, 8);
  if (!width || !height) invalidGif();
  if (width > MAX_PROFILE_GIF_EDGE || height > MAX_PROFILE_GIF_EDGE) {
    throw new HttpError(413, `Profile GIFs must fit within ${MAX_PROFILE_GIF_EDGE} × ${MAX_PROFILE_GIF_EDGE} pixels.`, "photo_dimensions");
  }

  const globalTableBytes = tableBytes(input[10]!);
  let cursor = 13 + globalTableBytes;
  if (cursor >= input.length) invalidGif();
  const kept: Uint8Array[] = [input.subarray(0, cursor)];
  let graphicControl: Uint8Array | undefined;
  let frameCount = 0;
  let loopStored = false;

  while (cursor < input.length) {
    const start = cursor;
    const block = input[cursor++]!;
    if (block === 0x3b) {
      if (!frameCount || graphicControl) invalidGif();
      kept.push(input.subarray(start, cursor));
      const bytes = new Uint8Array(kept.reduce((size, chunk) => size + chunk.length, 0));
      let offset = 0;
      for (const chunk of kept) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return { bytes, width, height };
    }

    if (block === 0x2c) {
      if (cursor + 9 >= input.length) invalidGif();
      const x = word(input, cursor);
      const y = word(input, cursor + 2);
      const frameWidth = word(input, cursor + 4);
      const frameHeight = word(input, cursor + 6);
      const localTableBytes = tableBytes(input[cursor + 8]!);
      if (!frameWidth || !frameHeight || x + frameWidth > width || y + frameHeight > height
        || (!globalTableBytes && !localTableBytes)) invalidGif();

      cursor += 9 + localTableBytes;
      const codeSize = input[cursor++];
      if (codeSize === undefined || codeSize < 2 || codeSize > 8 || !input[cursor]) invalidGif();
      cursor = endOfSubBlocks(input, cursor);
      if (++frameCount > MAX_PROFILE_GIF_FRAMES) {
        throw new HttpError(413, `Profile GIFs can have at most ${MAX_PROFILE_GIF_FRAMES} frames.`, "photo_frames");
      }
      if (graphicControl) kept.push(graphicControl);
      graphicControl = undefined;
      kept.push(input.subarray(start, cursor));
      continue;
    }

    if (block !== 0x21 || cursor >= input.length) invalidGif();
    const label = input[cursor++]!;
    if (label === 0xf9) {
      if (input[cursor] !== 4 || input[cursor + 5] !== 0 || graphicControl) invalidGif();
      cursor += 6;
      graphicControl = input.subarray(start, cursor);
      continue;
    }

    const extensionStart = cursor;
    if (label === 0xff && input[cursor] !== 11) invalidGif();
    if (label === 0x01 && input[cursor] !== 12) invalidGif();
    cursor = endOfSubBlocks(input, cursor);
    if (label === 0x01) graphicControl = undefined;
    // Comments and application metadata may name people or carry arbitrary
    // data. Keep only the standard looping instruction produced by the cropper.
    if (label === 0xff && !loopStored && frameCount === 0
      && cursor === extensionStart + 17
      && NETSCAPE_LOOP_ID.every((byte, index) => input[extensionStart + index + 1] === byte)
      && input[extensionStart + 12] === 3 && input[extensionStart + 13] === 1) {
      kept.push(input.subarray(start, cursor));
      loopStored = true;
    }
  }

  return invalidGif();
}
