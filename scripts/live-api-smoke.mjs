import { randomUUID } from "node:crypto";
import { replayExport } from "./replay-game.mjs";

const baseUrl = process.env.ELEPHANT_SMOKE_API ?? "http://127.0.0.1:8787";
const frontendOrigin = process.env.ELEPHANT_SMOKE_ORIGIN ?? "http://127.0.0.1:5173";
const password = process.env.ELEPHANT_SMOKE_PASSWORD ?? "rehearsal";
const parsedBase = new URL(baseUrl);
if (!["127.0.0.1", "localhost", "::1"].includes(parsedBase.hostname) && process.env.ELEPHANT_ALLOW_REMOTE_SMOKE !== "yes") {
  throw new Error("The live smoke test is local-only unless ELEPHANT_ALLOW_REMOTE_SMOKE=yes is set explicitly.");
}

function commandId(label) {
  return `smoke-${label}-${randomUUID()}`;
}

class Client {
  cookies = new Map();
  csrf = "";

  updateCookies(response) {
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie") ? [response.headers.get("set-cookie")] : [];
    for (const value of setCookies) {
      const pair = value?.split(";", 1)[0];
      if (!pair) continue;
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const cookieValue = pair.slice(separator + 1);
      if (cookieValue) this.cookies.set(name, cookieValue);
      else this.cookies.delete(name);
    }
    const csrf = response.headers.get("x-csrf-token");
    if (csrf) this.csrf = csrf;
  }

  async request(path, options = {}) {
    const headers = new Headers(options.headers ?? {});
    headers.set("Origin", frontendOrigin);
    if (this.cookies.size) headers.set("Cookie", [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; "));
    if (options.json !== undefined) headers.set("Content-Type", "application/json");
    if (options.csrf !== false && this.csrf) headers.set("X-CSRF-Token", options.csrfValue ?? this.csrf);
    const response = await fetch(new URL(path, baseUrl), {
      method: options.method ?? (options.json === undefined ? "GET" : "POST"),
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      redirect: "manual",
    });
    this.updateCookies(response);
    const contentType = response.headers.get("content-type") ?? "";
    const body = contentType.includes("application/json")
      ? await response.json()
      : await response.text();
    if (options.expectStatus !== undefined) {
      if (response.status !== options.expectStatus) {
        throw new Error(`${response.status} ${path}; expected ${options.expectStatus}: ${JSON.stringify(body)}`);
      }
      return { response, body };
    }
    if (!response.ok) throw new Error(`${response.status} ${path}: ${JSON.stringify(body)}`);
    return { response, body };
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`Smoke assertion failed: ${message}`);
}

const host = new Client();
const checks = [];
const health = await host.request("/api/health", { csrf: false });
assert(health.body.ok === true, "health endpoint");
checks.push("health");

const badLogin = await new Client().request("/api/host/login", {
  json: { password: `${password}-wrong` }, csrf: false, expectStatus: 401,
});
assert(badLogin.body.code === "invalid_password", "bad password rejected");

await host.request("/api/host/login", { json: { password }, csrf: false });
assert(host.csrf, "host CSRF token returned");
checks.push("host auth");

const createBody = { commandId: commandId("create") };
let hostEnvelope = (await host.request("/api/host/games", { json: createBody })).body;
const repeatedCreate = (await host.request("/api/host/games", { json: createBody })).body;
const gameId = hostEnvelope.snapshot.game.id;
const gameCode = hostEnvelope.snapshot.game.code;
assert(gameId && gameCode, "game identifiers returned");
assert(repeatedCreate.snapshot.game.id === gameId, "create-game retry is idempotent");

const seatCount = Number(process.env.ELEPHANT_SMOKE_PLAYERS ?? 20);
assert(Number.isSafeInteger(seatCount) && seatCount >= 3 && seatCount <= 25, "smoke fixture supports 3 to 25 seats");
const playerNames = ["Maya", "Lee", "Jo", ...Array.from({ length: seatCount - 3 }, (_, index) => `Seat ${index + 4}`)];
const pronouns = ["she/her", "they/them", "he/him", ...Array(seatCount - 3).fill("they/them")];
const players = [];
for (let index = 0; index < playerNames.length; index += 1) {
  const client = new Client();
  const joined = (await client.request(`/api/player/games/${gameCode}/join`, {
    json: { commandId: commandId(`join-${index}`), joinNonce: randomUUID(), name: playerNames[index], pronouns: pronouns[index] },
    csrf: false,
  })).body;
  assert(joined.snapshot.player.playerId, `seat ${index + 1} created`);
  assert(client.csrf, `seat ${index + 1} CSRF token returned`);
  players.push({ client, envelope: joined, id: joined.snapshot.player.playerId });
}
const duplicateJoin = await new Client().request(`/api/player/games/${gameCode}/join`, {
  json: { commandId: commandId("duplicate-name"), joinNonce: randomUUID(), name: " maya ", pronouns: "she/her" },
  csrf: false,
  expectStatus: 422,
});
assert(duplicateJoin.body.code === "duplicate_name", "folded duplicate rejected");
const blankJoin = await new Client().request(`/api/player/games/${gameCode}/join`, {
  json: { commandId: commandId("blank-pronouns"), joinNonce: randomUUID(), name: "Alex", pronouns: " " },
  csrf: false,
  expectStatus: 400,
});
assert(blankJoin.body.code === "invalid_request", "blank pronouns rejected");
checks.push("join validation and persistent seats");

hostEnvelope = (await host.request(`/api/host/games/${gameId}/snapshot`)).body;

await players[0].client.request(`/api/host/games/${gameId}/snapshot`, { expectStatus: 401 });
await host.request(`/api/host/games/${gameId}/commands`, {
  json: { commandId: commandId("bad-csrf"), expectedGameVersion: hostEnvelope.snapshot.game.version, type: "START_OPENING", payload: {} },
  csrfValue: "wrong-token",
  expectStatus: 403,
});
checks.push("role and CSRF enforcement");

async function hostCommand(type, payload = {}, fixedCommandId) {
  const body = {
    commandId: fixedCommandId ?? commandId(type.toLowerCase()),
    expectedGameVersion: hostEnvelope.snapshot.game.version,
    type,
    payload,
  };
  hostEnvelope = (await host.request(`/api/host/games/${gameId}/commands`, { json: body })).body;
  return { body, envelope: hostEnvelope };
}

const boxSetupPath = `/api/host/games/${gameId}/box-setup`;
const commandPath = `/api/host/games/${gameId}/commands`;
const unopenedSetup = await host.request(boxSetupPath, { method: "POST" });
assert(unopenedSetup.body.assigned === false, "new lobby has no random box assignment");
await players[0].client.request(boxSetupPath, { method: "POST", expectStatus: 401 });
await host.request(boxSetupPath, { method: "POST", csrfValue: "wrong-token", expectStatus: 403 });
const blockedOpening = await host.request(commandPath, {
  json: { commandId: commandId("unassigned-opening"), expectedGameVersion: hostEnvelope.snapshot.game.version, type: "START_OPENING", payload: {} },
  expectStatus: 422,
});
assert(blockedOpening.body.code === "box_assignment_required", "the roster cannot freeze without a box assignment");
await hostCommand("SET_BOX_ASSIGNMENT", { zonkColor: "blue" });
const assignment = await hostCommand("SET_BOX_ASSIGNMENT", { zonkColor: "red" });
assert(assignment.envelope.snapshot.host.boxSetupAssigned === true, "host snapshot confirms setup is complete");
assert(!("boxSetupAssigned" in assignment.envelope.publicBoard), "setup status is private to the host");
assert(!("boxContents" in assignment.envelope.snapshot), "normal host snapshots omit concealed contents");
for (const eventBatch of [assignment.envelope.publicEvents, assignment.envelope.snapshot.recentEvents]) {
  assert(!eventBatch?.some((event) => event.type === "BOX_ASSIGNMENT_SET"), "normal host responses omit concealed assignment events");
}
const assignedSetup = await host.request(boxSetupPath, { method: "POST" });
assert(assignedSetup.body.contents.red === "zonk" && assignedSetup.body.contents.blue === "good", "private setup returns the latest manual assignment");
const playerWithAssignment = (await players[0].client.request(`/api/player/games/${gameCode}/snapshot`)).body;
assert(!("boxSetupAssigned" in playerWithAssignment.snapshot), "player snapshots omit setup status");
assert(!JSON.stringify(playerWithAssignment).includes('"red":"zonk"'), "player snapshots omit the color of the zonk");

await hostCommand("START_OPENING");
const frozenSetup = await host.request(commandPath, {
  json: { commandId: commandId("frozen-box-assignment"), expectedGameVersion: hostEnvelope.snapshot.game.version, type: "SET_BOX_ASSIGNMENT", payload: { zonkColor: "blue" } },
  expectStatus: 409,
});
assert(frozenSetup.body.code === "box_assignment_closed", "box assignment cannot change after the roster freezes");
checks.push("manual box assignment, correction, freeze, and privacy");
const recoveryIssue = (await host.request(`/api/host/games/${gameId}/players/${players[0].id}/recovery-links`, {
  json: { commandId: commandId("recover-link") },
})).body;
const recoveryToken = new URLSearchParams(new URL(recoveryIssue.recoveryUrl).hash.slice(1)).get("recover");
assert(recoveryToken && !recoveryIssue.recoveryUrl.includes("?recover="), "recovery token is fragment-only");
const recovered = new Client();
const recoveredEnvelope = (await recovered.request("/api/player/recover", {
  json: { gameCode, token: recoveryToken }, csrf: false,
})).body;
assert(recoveredEnvelope.snapshot.player.playerId === players[0].id, "recovery restores original seat after freeze");
await players[0].client.request(`/api/player/games/${gameCode}/snapshot`, { expectStatus: 401 });
players[0].client = recovered;
players[0].envelope = recoveredEnvelope;
await new Client().request("/api/player/recover", {
  json: { gameCode, token: recoveryToken }, csrf: false, expectStatus: 410,
});
checks.push("single-use seat recovery");

for (let index = 0; index < playerNames.length; index += 1) {
  const callId = index === 0 ? commandId("call-opening-retry") : undefined;
  const called = await hostCommand("CALL_OPENING", {}, callId);
  if (index === 0) {
    const retried = (await host.request(`/api/host/games/${gameId}/commands`, { json: called.body })).body;
    assert(retried.snapshot.game.version === called.envelope.snapshot.game.version, "duplicate command returns original result");
  }
  const wrapped = hostEnvelope.snapshot.gifts.find((gift) => gift.holder?.kind === "wrapped");
  assert(wrapped, "wrapped gift remains for opener");
  await hostCommand("CONFIRM_OPENING", { giftId: wrapped.id, revealedName: ["Lamp", "Puzzle", "Blanket"][index] ?? `Wrapped surprise ${index + 1}` });
}
assert(hostEnvelope.publicBoard.roundDivider?.nextRound === 2, "Round 2 divider follows the last opening");
await hostCommand("START_ROUND_2");
while (hostEnvelope.snapshot.game.phase === "round2" && !hostEnvelope.publicBoard.roundDivider) await hostCommand("ROUND_2_PASS");
assert(hostEnvelope.publicBoard.roundDivider?.nextRound === 3, "Round 3 divider follows the last Round 2 chain");
const waitingPlayer = (await players[0].client.request(`/api/player/games/${gameCode}/snapshot`)).body.snapshot;
assert(waitingPlayer.publicBoard.roundDivider?.nextRound === 3 && waitingPlayer.pool.open === false, "the divider is public and the pool waits for the host");
await host.request(`/api/host/games/${gameId}/commands`, {
  json: { commandId: commandId("premature-draw"), expectedGameVersion: hostEnvelope.snapshot.game.version, type: "DRAW_ROUND_3" },
  expectStatus: 422,
});
await hostCommand("START_ROUND_3");
assert(hostEnvelope.snapshot.game.phase === "round3" && !hostEnvelope.publicBoard.roundDivider, "Begin Round 3 dismisses the divider");
checks.push("opening, Round 2, and host-controlled round dividers");

await hostCommand("DRAW_ROUND_3");
const hostVersionBeforePick = hostEnvelope.snapshot.game.version;
let playerSnapshot = (await players[0].client.request(`/api/player/games/${gameCode}/snapshot`)).body.snapshot;
const burstStarted = performance.now();
const pollingBurst = await Promise.all(players.map(({ client }) => client.request(`/api/player/games/${gameCode}/snapshot`)));
assert(pollingBurst.every(({ body }) => body.snapshot.players.length === seatCount), "every seat receives the complete roster in a representative poll burst");
console.log(`${seatCount} simultaneous player snapshots succeeded in ${Math.round(performance.now() - burstStarted)} ms locally.`);
const target = playerSnapshot.players.find((player) => player.id !== players[0].id && player.status === "trading");
assert(target, "pool target available");
const slot = playerSnapshot.pool.slots[0];
assert(slot, "pool slot available");
playerSnapshot = (await players[0].client.request(`/api/player/games/${gameCode}/pool/0`, {
  method: "PUT",
  json: { commandId: commandId("pool-save"), targetPlayerId: target.id },
})).body.snapshot;
const hostAfterPick = (await host.request(`/api/host/games/${gameId}/snapshot`)).body;
assert(hostAfterPick.snapshot.game.version === hostVersionBeforePick, "pool edit does not stale main game version");
hostEnvelope = hostAfterPick;
checks.push("independent pool revision");

let racePickId;
let racePickStatus;
while (hostEnvelope.snapshot.game.phase === "round3") {
  const actions = hostEnvelope.snapshot.host.legalActions ?? [];
  if (actions.includes("DRAW_ROUND_3")) await hostCommand("DRAW_ROUND_3");
  else if (actions.includes("PASS_AND_LOCK")) {
    const trading = hostEnvelope.snapshot.players.filter((player) => player.status === "trading");
    if (trading.length === 1) {
      const bettor = players.find(({ id }) => id !== trading[0].id);
      racePickId = commandId("race-last-lock");
      const pickRequest = fetch(new URL(`/api/player/games/${gameCode}/pool/1`, baseUrl), {
        method: "PUT",
        headers: {
          Origin: frontendOrigin,
          "Content-Type": "application/json",
          "X-CSRF-Token": bettor.client.csrf,
          Cookie: [...bettor.client.cookies].map(([key, value]) => `${key}=${value}`).join("; "),
        },
        body: JSON.stringify({ commandId: racePickId, targetPlayerId: trading[0].id }),
      });
      const [pickResponse] = await Promise.all([pickRequest, hostCommand("PASS_AND_LOCK")]);
      racePickStatus = pickResponse.status;
      assert([200, 409, 422].includes(racePickStatus), `racing pick resolved cleanly (${racePickStatus})`);
    } else await hostCommand("PASS_AND_LOCK");
  }
  else throw new Error(`Unexpected Round 3 host actions: ${JSON.stringify(actions)}`);
}
assert(hostEnvelope.snapshot.game.phase === "reveal", "exact end closes exchange and pool");
await players[0].client.request(`/api/player/games/${gameCode}/pool/0`, {
  method: "PUT",
  json: { commandId: commandId("late-pick"), targetPlayerId: players[1].id },
  expectStatus: 409,
});
await host.request(`/api/host/games/${gameId}/export`, { expectStatus: 409 });
await hostCommand("REVEAL_BOXES");
const boxResults = hostEnvelope.snapshot.boxContents;
assert(boxResults.red === "zonk" && boxResults.blue === "good", "reveal uses the saved host assignment");
const feedback = await players[0].client.request(`/api/player/games/${gameCode}/feedback`, {
  json: {
    commandId: commandId("feedback"),
    surveyVersion: "1",
    answers: { satisfaction: "somewhat_happy", comment: "The lock sequence was memorable." },
  },
});
assert(feedback.body.snapshot.feedbackSubmitted === true || feedback.body.snapshot.player.feedbackSubmitted === true, "partial feedback accepted");

await hostCommand("RECORD_FALLBACK", { disposition: "Host will raffle the remaining prizes." });
assert(hostEnvelope.snapshot.game.phase === "finished", "settlement finished");
const exported = (await host.request(`/api/host/games/${gameId}/export`)).body;
const privateValues = new Set([...playerNames, ...pronouns]);
const privateKeys = new Set(["pronouns", "normalizedName", "tokenDigest", "csrfDigest", "rng_seed", "rngSeed", "joinNonce", "jpeg"]);
function assertExportPrivacy(value) {
  if (Array.isArray(value)) return value.forEach(assertExportPrivacy);
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      assert(!privateKeys.has(key), `export omits the private field ${key}`);
      assertExportPrivacy(item);
    }
  } else if (typeof value === "string") assert(!privateValues.has(value), "export omits names and pronouns");
}
assertExportPrivacy(exported);
assert(Array.isArray(exported.events) && exported.events.length > 0, "ordered event export present");
assert(exported.finalState || exported.finalReplayProjection || exported.final, "final replay material present");
const close = exported.events.find((event) => event.type === "POOL_CLOSED");
const racingWrite = exported.events.find((event) => (event.commandId ?? event.command_id) === racePickId && event.type.startsWith("POOL_PICK"));
assert(racePickStatus !== undefined && close, "live race and pool closure both occurred");
assert(racePickStatus === 200 ? racingWrite && racingWrite.sessionSequence < close.sessionSequence : !racingWrite, "the race has one order in the committed ledger");
const replayed = await replayExport(exported);
assert(replayed.eventCount === exported.events.length && replayed.poolMatches, "downloaded history reconstructs game and pool results");
checks.push(`event replay (${replayed.eventCount} events)`);
checks.push("late bet, reveal, feedback, export, settlement");

const archiveLobby = (await host.request("/api/host/games", { json: { commandId: commandId("archive-fixture") } })).body.snapshot.game;
const archiveGuest = new Client();
await archiveGuest.request(`/api/player/games/${archiveLobby.code}/join`, {
  json: { commandId: commandId("archive-guest"), joinNonce: randomUUID(), name: "Archive guest", pronouns: "they/them" },
  csrf: false,
});
const archivePath = `/api/host/games/${archiveLobby.id}/close-and-new`;
const archiveBody = { commandId: commandId("archive-and-new"), confirmation: "New Game" };
await archiveGuest.request(archivePath, { json: archiveBody, expectStatus: 401 });
await host.request(archivePath, { json: { ...archiveBody, confirmation: "new game" }, expectStatus: 422 });
const replacements = await Promise.all([host.request(archivePath, { json: archiveBody }), host.request(archivePath, { json: archiveBody })]);
const replacement = replacements[0].body.snapshot.game;
assert(replacement.phase === "lobby" && replacement.id !== archiveLobby.id && replacement.code !== archiveLobby.code, "close creates a distinct empty lobby");
assert(replacements[1].body.snapshot.game.id === replacement.id, "concurrent retries return one replacement game");
await host.request(archivePath, { json: { ...archiveBody, commandId: commandId("already-archived") }, expectStatus: 409 });
const oldPlayer = (await archiveGuest.request(`/api/player/games/${archiveLobby.code}/snapshot`)).body.snapshot;
assert(oldPlayer.publicBoard.archived === true && !JSON.stringify(oldPlayer).includes(replacement.code), "old phones see the closure and keep their existing seat");
const lateJoin = await new Client().request(`/api/player/games/${archiveLobby.code}/join`, {
  json: { commandId: commandId("after-archive"), joinNonce: randomUUID(), name: "Late guest", pronouns: "she/her" },
  csrf: false,
  expectStatus: 409,
});
assert(lateJoin.body.code === "game_archived", "the closed lobby rejects new joins");
const archivedHistory = (await host.request(`/api/host/games/${archiveLobby.id}/export`)).body;
assert(archivedHistory.events.filter((event) => event.type === "GAME_ARCHIVED").length === 1 && !archivedHistory.settlement, "the archived export records one closure without a settlement");
assert((await replayExport(archivedHistory)).eventCount === archivedHistory.events.length, "the archived history can still be replayed");
checks.push("typed confirmation, concurrent replacement retries, and archived history");

console.log(`ELEPHANT+ live API smoke passed: ${checks.join("; ")}.`);
