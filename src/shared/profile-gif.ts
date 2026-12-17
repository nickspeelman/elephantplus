export const PROFILE_GIF_MIME = "image/gif";
export const MAX_PROFILE_GIF_BYTES = 256 * 1024;
export const MAX_PROFILE_GIF_EDGE = 192;
export const MAX_PROFILE_GIF_FRAMES = 60;
export const MAX_PROFILE_GIF_SOURCE_BYTES = 8 * 1024 * 1024;

export function hasGifHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
    && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
}
