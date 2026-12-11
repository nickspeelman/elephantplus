import { HttpError } from "./types";

const encoder = new TextEncoder();

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function randomToken(size = 32): string {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export async function sha256(value: string | Uint8Array): Promise<string> {
  const input = typeof value === "string" ? encoder.encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", ownedBuffer(input));
  return base64Url(new Uint8Array(digest));
}

export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

export async function verifyPassword(
  password: string,
  verifier: string,
  requireGeneratedCredential = false,
): Promise<boolean> {
  const [scheme, iterationText, saltText, expectedText] = verifier.split("$");
  if (scheme === "generated_hmac_sha256") {
    const keyText = iterationText;
    const tagText = saltText;
    if (!keyText || !tagText || expectedText !== undefined) {
      throw new HttpError(500, "The generated host credential verifier is malformed.", "bad_host_verifier");
    }
    let keyBytes: Uint8Array;
    let expected: Uint8Array;
    try {
      keyBytes = fromBase64Url(keyText);
      expected = fromBase64Url(tagText);
    } catch {
      throw new HttpError(500, "The generated host credential verifier is malformed.", "bad_host_verifier");
    }
    if (keyBytes.byteLength !== 32 || expected.byteLength !== 32) {
      throw new HttpError(500, "The generated host credential verifier is malformed.", "bad_host_verifier");
    }
    if (!/^ep1_[A-Za-z0-9_-]{43}$/u.test(password)) return false;
    let passwordBytes: Uint8Array;
    try {
      passwordBytes = fromBase64Url(password.slice(4));
    } catch {
      return false;
    }
    if (passwordBytes.byteLength !== 32) return false;
    const key = await crypto.subtle.importKey(
      "raw",
      ownedBuffer(keyBytes),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const actual = await crypto.subtle.sign("HMAC", key, ownedBuffer(encoder.encode(password)));
    return timingSafeEqual(new Uint8Array(actual), expected);
  }
  if (requireGeneratedCredential) {
    throw new HttpError(
      500,
      "Production host access requires a generated high-entropy host credential.",
      "production_host_verifier_required",
    );
  }
  if (scheme !== "pbkdf2_sha256" || !iterationText || !saltText || !expectedText) {
    throw new HttpError(500, "The host password verifier is not configured correctly.", "bad_host_verifier");
  }
  const iterations = Number(iterationText);
  if (!Number.isSafeInteger(iterations) || iterations < 210_000) {
    throw new HttpError(500, "The host password verifier uses an unsafe iteration count.", "bad_host_verifier");
  }
  const key = await crypto.subtle.importKey("raw", ownedBuffer(encoder.encode(password)), "PBKDF2", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: ownedBuffer(fromBase64Url(saltText)), iterations },
    key,
    256,
  );
  return timingSafeEqual(new Uint8Array(derived), fromBase64Url(expectedText));
}

export async function hmacDigest(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    ownedBuffer(encoder.encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, ownedBuffer(encoder.encode(message)));
  return base64Url(new Uint8Array(signature));
}

function sortForJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortForJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortForJson(item)]),
    );
  }
  return value;
}

export async function requestFingerprint(value: unknown): Promise<string> {
  return sha256(JSON.stringify(sortForJson(value)));
}
