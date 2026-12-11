import { readFile } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build } from "vite";

export async function replayExport(payload) {
  const entry = fileURLToPath(new URL("../src/worker/replay.ts", import.meta.url));
  const buildResult = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, minify: false, lib: { entry, formats: ["es"] } },
  });
  const output = (Array.isArray(buildResult) ? buildResult[0] : buildResult).output;
  const chunk = output.find((item) => item.type === "chunk" && item.isEntry);
  if (!chunk) throw new Error("The replay tool could not compile the rules engine.");
  const url = `data:text/javascript;base64,${Buffer.from(chunk.code).toString("base64")}`;
  const { verifyExportLedger } = await import(url);
  return verifyExportLedger(payload);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: npm run replay -- path/to/elephant-plus-export.json");
    const payload = JSON.parse(await readFile(process.argv[2], "utf8"));
    await replayExport(payload);
    console.log(`Replayed ${payload.events.length} committed events. The reconstructed holdings, locks, initiative and settlement agree with the export.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
