import { REJOIN_WORDS } from "../shared/rejoin-words";
import { fromBase64Url, hmacDigest, sha256 } from "./crypto";

const characterAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const characterPattern = /^[2-9A-HJ-NP-Z]{10}$/u;

export async function deriveRejoinCode(seed: string, playerId: string, commandId: string): Promise<string> {
  const words: string[] = [];
  const sampleRange = 0x1_0000;
  // Discard the remainder so each dictionary entry has the same probability.
  const cutoff = sampleRange - sampleRange % REJOIN_WORDS.length;
  for (let block = 0; words.length < 3; block += 1) {
    const bytes = fromBase64Url(await hmacDigest(seed, JSON.stringify(["rejoin-words", playerId, commandId, block])));
    for (let index = 0; index + 1 < bytes.length && words.length < 3; index += 2) {
      const sample = bytes[index]! * 256 + bytes[index + 1]!;
      if (sample >= cutoff) continue;
      const word = REJOIN_WORDS[sample % REJOIN_WORDS.length]!;
      if (!words.includes(word)) words.push(word);
    }
  }
  return words.join("");
}

export async function deriveCharacterRejoinCode(seed: string, playerId: string, commandId: string): Promise<string> {
  const bytes = fromBase64Url(await hmacDigest(seed, `rejoin-code:${playerId}:${commandId}`));
  return Array.from(bytes.subarray(0, 10), (byte) => characterAlphabet[byte & 31]).join("");
}

export function formatRejoinCode(code: string): string {
  return code.length === 10
    ? `${code.slice(0, 5)}-${code.slice(5)}`
    : `${code.slice(0, 4)} ${code.slice(4, 8)} ${code.slice(8)}`;
}

export async function recoveryCredentialDigest(gameId: string, credential: string): Promise<string> {
  const compact = credential.replace(/[\s-]/gu, "");
  if (/^[A-Za-z]{12}$/u.test(compact)) return sha256(`rejoin-words:${gameId}:${compact.toLowerCase()}`);
  const uppercase = compact.toUpperCase();
  return sha256(characterPattern.test(uppercase) ? `rejoin:${gameId}:${uppercase}` : credential);
}

export function shortRecoveryUrl(publicAppUrl: string, gameCode: string, code: string): string {
  const url = new URL(publicAppUrl);
  url.hash = new URLSearchParams({ r: `${gameCode}.${code}` }).toString();
  return url.toString();
}
