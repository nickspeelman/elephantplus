import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { verifyPassword } from "../src/worker/crypto";

const generator = fileURLToPath(new URL("../scripts/generate-host-verifier.mjs", import.meta.url));

it("generates a production host credential verified by the Worker", async () => {
  const output = execFileSync(process.execPath, [generator, "--generate"], { encoding: "utf8" });
  const password = output.match(/^Save this host password privately: (\S+)$/m)?.[1];
  const verifier = output.match(/^HOST_PASSWORD_VERIFIER=(\S+)$/m)?.[1];
  if (!password || !verifier) throw new Error("The generator did not produce both production credential values.");
  expect(password.startsWith("ep1_") && password.length === 47).toBe(true);
  expect(await verifyPassword(password, verifier, true)).toBe(true);
  const wrong = password.slice(0, 5) + (password[5] === "A" ? "B" : "A") + password.slice(6);
  expect(await verifyPassword(wrong, verifier, true)).toBe(false);
});

it("preserves ordinary rehearsal passwords and requires generated credentials in production", async () => {
  const password = " local rehearsal only ";
  const output = execFileSync(process.execPath, [generator], { encoding: "utf8", input: `${password}\n${password}\n` });
  const verifier = output.match(/^HOST_PASSWORD_VERIFIER=(\S+)$/m)?.[1];
  if (!verifier) throw new Error("The generator did not produce a rehearsal verifier.");
  expect(await verifyPassword(password, verifier, false)).toBe(true);
  expect(await verifyPassword(password.trim(), verifier, false)).toBe(false);
  await expect(verifyPassword(password, verifier, true)).rejects.toThrow();
});
