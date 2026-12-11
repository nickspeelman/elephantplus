import { createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { stdin, stdout } from "node:process";

async function readSecret(prompt) {
  stdout.write(prompt);
  stdin.setEncoding("utf8");
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (key) => {
      if (key === "\u0003") return finish(new Error("Cancelled"));
      if (key === "\r" || key === "\n") return finish();
      if (key === "\u007f" || key === "\b") value = value.slice(0, -1);
      else value += key;
    };
    stdin.on("data", onData);
  });
}

let password;
let confirmation;
if (process.argv.includes("--generate")) {
  const hostPassword = `ep1_${randomBytes(32).toString("base64url")}`;
  const key = randomBytes(32);
  const tag = createHmac("sha256", key).update(hostPassword).digest("base64url");
  console.log(`Save this host password privately: ${hostPassword}`);
  console.log(`HOST_PASSWORD_VERIFIER=generated_hmac_sha256$${key.toString("base64url")}$${tag}`);
  process.exit(0);
} else if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
  let piped = "";
  for await (const chunk of stdin) piped += chunk;
  [password = "", confirmation = ""] = piped.split(/\r?\n/u);
} else {
  password = await readSecret("Host password (input hidden): ");
  confirmation = await readSecret("Confirm password (input hidden): ");
}

if (!password || password !== confirmation) {
  console.error("Passwords must be non-empty and match.");
  process.exitCode = 1;
} else {
  const iterations = 210_000;
  const salt = randomBytes(18);
  const hash = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  console.log(`HOST_PASSWORD_VERIFIER=pbkdf2_sha256$${iterations}$${salt.toString("base64url")}$${hash.toString("base64url")}`);
}
