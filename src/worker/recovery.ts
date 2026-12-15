import { fromBase64Url, hmacDigest, sha256 } from "./crypto";

const codeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const codePattern = /^[2-9A-HJ-NP-Z]{10}$/u;

export async function deriveRejoinCode(seed: string, playerId: string, commandId: string): Promise<string> {
  const bytes = fromBase64Url(await hmacDigest(seed, `rejoin-code:${playerId}:${commandId}`));
  return Array.from(bytes.subarray(0, 10), (byte) => codeAlphabet[byte & 31]).join("");
}

export function formatRejoinCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

export async function recoveryCredentialDigest(gameId: string, credential: string): Promise<string> {
  const compact = credential.replace(/[\s-]/gu, "").toUpperCase();
  return sha256(codePattern.test(compact) ? `rejoin:${gameId}:${compact}` : credential);
}

export function shortRecoveryUrl(publicAppUrl: string, gameCode: string, code: string): string {
  const url = new URL(publicAppUrl);
  url.hash = new URLSearchParams({ r: `${gameCode}.${code}` }).toString();
  return url.toString();
}
