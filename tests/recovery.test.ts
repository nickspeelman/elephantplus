import { describe, expect, it } from "vitest";
import { takeRecoveryInvite } from "../src/ui/model";
import { hmacDigest, sha256 } from "../src/worker/crypto";
import { deriveRejoinCode, formatRejoinCode, recoveryCredentialDigest, shortRecoveryUrl } from "../src/worker/recovery";

describe("rejoin credentials", () => {
  it("uses one short credential for the spoken code and the link", async () => {
    const code = await deriveRejoinCode("server-seed", "seat-A", "command-A");
    const readable = formatRejoinCode(code);
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{10}$/u);
    expect(readable).toMatch(/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/u);
    expect(await deriveRejoinCode("server-seed", "seat-A", "command-A")).toBe(code);
    expect(await deriveRejoinCode("server-seed", "seat-A", "command-B")).not.toBe(code);
    const link = new URL(shortRecoveryUrl("https://play.example.com/elephant/", "ABC234", code));
    expect(link.pathname).toBe("/elephant/");
    expect(link.search).toBe("");
    expect(link.hash).toBe(`#r=ABC234.${code}`);
    expect(takeRecoveryInvite(link.href)).toEqual({ gameCode: "ABC234", token: code });
    expect(await recoveryCredentialDigest("game-A", readable.toLowerCase().replace("-", " "))).toBe(await recoveryCredentialDigest("game-A", code));
    expect(await recoveryCredentialDigest("game-B", code)).not.toBe(await recoveryCredentialDigest("game-A", code));
  });

  it("preserves existing fragment links and their stored token digests", async () => {
    const token = await hmacDigest("server-seed", "recovery:seat-A:command-A");
    const link = `https://play.example.com/?view=player&game=ABC234#recover=${token}`;
    expect(takeRecoveryInvite(link)).toEqual({ gameCode: "ABC234", token });
    expect(await recoveryCredentialDigest("game-A", token)).toBe(await sha256(token));
  });
});
