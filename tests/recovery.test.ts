import { describe, expect, it } from "vitest";
import { REJOIN_WORDS } from "../src/shared/rejoin-words";
import { takeRecoveryInvite } from "../src/ui/model";
import { hmacDigest, sha256 } from "../src/worker/crypto";
import { deriveCharacterRejoinCode, deriveRejoinCode, formatRejoinCode, recoveryCredentialDigest, shortRecoveryUrl } from "../src/worker/recovery";

describe("rejoin credentials", () => {
  it("uses a couple hundred distinct four-letter words", () => {
    expect(REJOIN_WORDS.length).toBeGreaterThanOrEqual(200);
    expect(REJOIN_WORDS.length).toBeLessThanOrEqual(300);
    expect(new Set(REJOIN_WORDS).size).toBe(REJOIN_WORDS.length);
    expect(REJOIN_WORDS.every((word) => /^[a-z]{4}$/u.test(word))).toBe(true);
  });

  it("uses one short credential for the spoken code and the link", async () => {
    const code = await deriveRejoinCode("server-seed", "seat-A", "command-A");
    const readable = formatRejoinCode(code);
    const words = readable.split(" ");
    expect(code).toMatch(/^[a-z]{12}$/u);
    expect(readable).toMatch(/^[a-z]{4}( [a-z]{4}){2}$/u);
    expect(new Set(words).size).toBe(3);
    expect(words.every((word) => REJOIN_WORDS.some((entry) => entry === word))).toBe(true);
    expect(await deriveRejoinCode("server-seed", "seat-A", "command-A")).toBe(code);
    expect(await deriveRejoinCode("server-seed", "seat-A", "command-B")).not.toBe(code);
    const link = new URL(shortRecoveryUrl("https://play.example.com/elephant/", "ABC234", code));
    expect(link.pathname).toBe("/elephant/");
    expect(link.search).toBe("");
    expect(link.hash).toBe(`#r=ABC234.${code}`);
    expect(takeRecoveryInvite(link.href)).toEqual({ gameCode: "ABC234", token: code });
    expect(await recoveryCredentialDigest("game-A", ` ${words.join(" - ").toUpperCase()} `)).toBe(await recoveryCredentialDigest("game-A", code));
    expect(await recoveryCredentialDigest("game-B", code)).not.toBe(await recoveryCredentialDigest("game-A", code));
  });

  it("retains the earlier short links and ten-character code digests", async () => {
    const code = await deriveCharacterRejoinCode("server-seed", "seat-A", "command-A");
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{10}$/u);
    const link = shortRecoveryUrl("https://play.example.com/", "ABC234", code);
    expect(takeRecoveryInvite(link)).toEqual({ gameCode: "ABC234", token: code });
    expect(await recoveryCredentialDigest("game-A", formatRejoinCode(code).toLowerCase())).toBe(await sha256(`rejoin:game-A:${code}`));
  });

  it("preserves existing fragment links and their stored token digests", async () => {
    const token = await hmacDigest("server-seed", "recovery:seat-A:command-A");
    const link = `https://play.example.com/?view=player&game=ABC234#recover=${token}`;
    expect(takeRecoveryInvite(link)).toEqual({ gameCode: "ABC234", token });
    expect(await recoveryCredentialDigest("game-A", token)).toBe(await sha256(token));
  });
});
