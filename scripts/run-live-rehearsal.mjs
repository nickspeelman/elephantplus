import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import { unstable_dev } from "wrangler";

const project = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const wrangler = join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
const playwright = require.resolve("@playwright/test/cli");
const host = "127.0.0.1";
const webPort = Number(process.env.ELEPHANT_REHEARSAL_WEB_PORT ?? 5173);
const apiPort = Number(process.env.ELEPHANT_REHEARSAL_API_PORT ?? 8787);
if ([webPort, apiPort].some(port => !Number.isInteger(port) || port < 1 || port > 65535) || webPort === apiPort) {
  throw new Error("The rehearsal needs two distinct TCP ports. Set ELEPHANT_REHEARSAL_WEB_PORT and ELEPHANT_REHEARSAL_API_PORT if the defaults are in use.");
}
const origin = `http://${host}:${webPort}`;
const api = `http://${host}:${apiPort}`;
const tempRoot = await realpath(tmpdir());
const sandbox = await mkdtemp(join(tempRoot, "elephant-live-"));
const persistence = join(sandbox, "worker-state");
const config = join(sandbox, "wrangler.json");
const workerEntrypoint = join(project, "src", "worker", "index.ts");
const password = `ep1_${randomBytes(32).toString("base64url")}`;
const key = randomBytes(32);
const tag = createHmac("sha256", key).update(password).digest("base64url");
const database = "elephant-live-rehearsal";

function run(entrypoint, arguments_, env = process.env) {
  return new Promise((resolve, reject) => {
    const task = spawn(process.execPath, [entrypoint, ...arguments_], { cwd: project, env, stdio: "inherit" });
    task.once("error", reject);
    task.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${entrypoint} exited with ${signal ?? `code ${code}`}`));
    });
  });
}

let worker;
let web;
try {
  process.env.WRANGLER_LOG_PATH = join(sandbox, "wrangler.log");
  process.env.WRANGLER_SEND_METRICS = "false";
  await writeFile(config, JSON.stringify({
    name: database,
    main: workerEntrypoint,
    compatibility_date: "2025-12-01",
    compatibility_flags: ["nodejs_compat"],
    send_metrics: false,
    vars: { ALLOWED_ORIGIN: origin, PUBLIC_APP_URL: origin, COOKIE_SECURE: "false", RULES_VERSION: "1.0.0" },
    d1_databases: [{ binding: "DB", database_name: database, database_id: randomUUID(), migrations_dir: join(project, "migrations") }],
    durable_objects: { bindings: [{ name: "LIVE_ROOMS", class_name: "LiveRoom" }] },
    migrations: [{ tag: "live-room-v1", new_sqlite_classes: ["LiveRoom"] }],
  }));
  await writeFile(join(sandbox, ".dev.vars"), [
    `HOST_PASSWORD_VERIFIER=generated_hmac_sha256$${key.toString("base64url")}$${tag}`,
    `EXPORT_PSEUDONYM_KEY=${randomBytes(32).toString("hex")}`,
    "",
  ].join("\n"), { mode: 0o600 });
  await run(wrangler, ["d1", "migrations", "apply", database, "--local", "--config", config, "--persist-to", persistence]);
  worker = await unstable_dev(workerEntrypoint, {
    config, ip: host, port: apiPort, local: true, persist: true, persistTo: persistence,
    logLevel: process.env.ELEPHANT_REHEARSAL_LOG_LEVEL ?? "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  });
  process.env.VITE_API_BASE_URL = "";
  const buildConfig = { root: project, build: { outDir: join(sandbox, "site"), emptyOutDir: true } };
  await build(buildConfig);
  web = await preview({
    ...buildConfig,
    preview: { host, port: webPort, strictPort: true, proxy: { "/api": { target: api, changeOrigin: true, ws: true } } },
  });
  const testFilter = process.env.ELEPHANT_REHEARSAL_SPEC ?? "browser-tests/live-updates.spec.ts";
  await run(playwright, ["test", testFilter, ...process.argv.slice(2)], {
    ...process.env, ELEPHANT_BROWSER_URL: origin, ELEPHANT_SMOKE_PASSWORD: password,
  });
} finally {
  await Promise.all([web?.close(), worker?.stop()]);
  const resolved = await realpath(sandbox);
  if (resolved !== sandbox || !relative(tempRoot, resolved).startsWith("elephant-live-")) {
    throw new Error(`Unexpected rehearsal workspace ${resolved}`);
  }
  await rm(resolved, { recursive: true, force: true, maxRetries: 3 });
}
