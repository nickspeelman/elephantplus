import { HttpError } from "./types";

export interface SanitizedJpeg {
  bytes: Uint8Array;
  width: number;
  height: number;
}

const MAX_BYTES = 64 * 1024;
const MAX_DIMENSION = 256;

function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
}

function copyRange(output: number[], input: Uint8Array, start: number, end: number): void {
  for (let index = start; index < end; index += 1) output.push(input[index]);
}

export function sanitizeJpeg(input: Uint8Array): SanitizedJpeg {
  if (input.byteLength > MAX_BYTES) {
    throw new HttpError(413, "Photos must be no larger than 64 KiB.", "photo_too_large");
  }
  if (input.byteLength < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    throw new HttpError(415, "Upload a JPEG photo.", "invalid_jpeg");
  }

  const output: number[] = [0xff, 0xd8];
  let cursor = 2;
  let width = 0;
  let height = 0;
  let inScan = false;
  let sawScan = false;
  let finished = false;

  while (cursor < input.byteLength && !finished) {
    if (inScan) {
      const byte = input[cursor];
      if (byte !== 0xff) {
        output.push(byte);
        cursor += 1;
        continue;
      }
      if (cursor + 1 >= input.byteLength) break;
      const following = input[cursor + 1];
      if (following === 0x00 || (following >= 0xd0 && following <= 0xd7)) {
        output.push(0xff, following);
        cursor += 2;
        continue;
      }
      inScan = false;
    }

    if (input[cursor] !== 0xff) {
      throw new HttpError(415, "The JPEG marker stream is invalid.", "invalid_jpeg");
    }
    while (cursor < input.byteLength && input[cursor] === 0xff) cursor += 1;
    if (cursor >= input.byteLength) break;
    const marker = input[cursor];
    cursor += 1;

    if (marker === 0xd9) {
      output.push(0xff, 0xd9);
      finished = true;
      break;
    }
    if (marker === 0xd8 || marker === 0x00) {
      throw new HttpError(415, "The JPEG contains an invalid marker.", "invalid_jpeg");
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      output.push(0xff, marker);
      continue;
    }
    if (cursor + 2 > input.byteLength) {
      throw new HttpError(415, "The JPEG is truncated.", "invalid_jpeg");
    }
    const segmentLength = (input[cursor] << 8) | input[cursor + 1];
    if (segmentLength < 2 || cursor + segmentLength > input.byteLength) {
      throw new HttpError(415, "The JPEG has an invalid segment length.", "invalid_jpeg");
    }
    const segmentEnd = cursor + segmentLength;
    const shouldStrip = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;

    if (isStartOfFrame(marker)) {
      if (segmentLength < 7 || width !== 0 || height !== 0) throw new HttpError(415, "The JPEG dimensions are invalid.", "invalid_jpeg");
      height = (input[cursor + 3] << 8) | input[cursor + 4];
      width = (input[cursor + 5] << 8) | input[cursor + 6];
      if (width < 1 || height < 1) throw new HttpError(415, "The JPEG dimensions are invalid.", "invalid_jpeg");
      if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
        throw new HttpError(413, "Photos must fit within 256 × 256 pixels.", "photo_dimensions");
      }
    }

    if (!shouldStrip) {
      output.push(0xff, marker);
      copyRange(output, input, cursor, segmentEnd);
    }
    cursor = segmentEnd;
    if (marker === 0xda) {
      if (!width) throw new HttpError(415, "The JPEG is missing an image frame.", "invalid_jpeg");
      inScan = true;
      sawScan = true;
    }
  }

  if (!finished || !sawScan) {
    throw new HttpError(415, "The JPEG is incomplete or has no image dimensions.", "invalid_jpeg");
  }
  const bytes = Uint8Array.from(output);
  if (bytes.byteLength > MAX_BYTES) {
    throw new HttpError(413, "Photos must be no larger than 64 KiB.", "photo_too_large");
  }
  return { bytes, width, height };
}
