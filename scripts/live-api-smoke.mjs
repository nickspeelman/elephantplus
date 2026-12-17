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
const renamePlayerPayload = { playerId: players[0].id, name: "Maja" };
await players[0].client.request(commandPath, {
  json: { commandId: commandId("unauthorized-rename"), expectedGameVersion: hostEnvelope.snapshot.game.version, type: "RENAME_PLAYER", payload: renamePlayerPayload },
  expectStatus: 401,
});
const renamed = await hostCommand("RENAME_PLAYER", renamePlayerPayload);
assert(renamed.envelope.publicBoard.players.some(player => player.id === players[0].id && player.name === "Maja"), "corrected name reaches the same seat on the room board");
const renamedSeat = (await players[0].client.request(`/api/player/games/${gameCode}/snapshot`)).body.snapshot;
assert(renamedSeat.player.playerId === players[0].id && renamedSeat.players.some(player => player.id === players[0].id && player.displayName === "Maja"), "a player sees the corrected name and keeps their seat");
await hostCommand("RENAME_PLAYER", { playerId: players[1].id, name: "Maya" });
await hostCommand("RENAME_PLAYER", { playerId: players[1].id, name: "Lee" });
await hostCommand("RENAME_PLAYER", { playerId: players[0].id, name: "Maya" });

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
const rejoinSnapshotPath = `/api/player/games/${gameCode}/snapshot`;
const missingSeat = await new Client().request(rejoinSnapshotPath, { expectStatus: 401 });
assert(missingSeat.body.code === "rejoin_required", "a frozen room asks a guest with no saved seat to get a rejoin code");
const savedSeat = (await players[0].client.request(rejoinSnapshotPath)).body;
assert(savedSeat.snapshot.player.playerId === players[0].id, "a saved session can open the ordinary join URL in a fresh tab");
const recoveryPath = `/api/host/games/${gameId}/players/${players[0].id}/recovery-links`;
const recoveryBody = { commandId: commandId("recover-link") };
const recoveryResults = await Promise.all([
  host.request(recoveryPath, { json: recoveryBody }),
  host.request(recoveryPath, { json: recoveryBody }),
]);
const [recoveryIssue, recoveryRetry] = recoveryResults.map(({ body }) => body);
const recoveryUrl = new URL(recoveryIssue.recoveryUrl);
const recoveryToken = recoveryIssue.recoveryCode.replaceAll(" ", "");
assert(/^[a-z]{4}( [a-z]{4}){2}$/.test(recoveryIssue.recoveryCode) && new Set(recoveryIssue.recoveryCode.split(" ")).size === 3, "host can read out three distinct four-letter words");
assert(!recoveryUrl.search && recoveryUrl.hash === `#r=${gameCode}.${recoveryToken}`, "short link keeps the credential in one fragment");
assert(recoveryRetry.recoveryUrl === recoveryIssue.recoveryUrl && recoveryRetry.expiresAt === recoveryIssue.expiresAt, "concurrent issuance returns the same credential and expiry");
await host.request(`/api/host/games/${gameId}/players/${players[1].id}/recovery-links`, {
  json: recoveryBody, expectStatus: 409,
});
const recovered = new Client();
const recoveredEnvelope = (await recovered.request("/api/player/recover", {
  json: { gameCode, recoveryCode: ` ${recoveryIssue.recoveryCode.toUpperCase().replaceAll(" ", " - ")} ` }, csrf: false,
})).body;
assert(recoveredEnvelope.snapshot.player.playerId === players[0].id, "recovery restores original seat after freeze");
await players[0].client.request(rejoinSnapshotPath, { expectStatus: 401 });
players[0].client = recovered;
players[0].envelope = recoveredEnvelope;
await new Client().request("/api/player/recover", {
  json: { gameCode, token: recoveryToken }, csrf: false, expectStatus: 410,
});
await host.request(recoveryPath, { json: recoveryBody, expectStatus: 410 });
checks.push("frozen-room rejoin, three-word code, compact link, and single use");

for (let index = 0; index < playerNames.length; index += 1) {
  const opening = hostEnvelope.publicBoard.opening;
  assert(opening.calledPlayerId && opening.calledPlayerId === opening.order[index], "scheduled opener is already called");
  const wrapped = hostEnvelope.snapshot.gifts.find((gift) => gift.holder?.kind === "wrapped");
  assert(wrapped, "wrapped gift remains for opener");
  const confirmed = await hostCommand("CONFIRM_OPENING", {
    giftId: wrapped.id,
    revealedName: ["Lamp", "Puzzle", "Blanket"][index] ?? `Wrapped surprise ${index + 1}`,
  });
  if (index === 0) {
    const retried = (await host.request(`/api/host/games/${gameId}/commands`, { json: confirmed.body })).body;
    assert(retried.snapshot.game.version === confirmed.envelope.snapshot.game.version, "duplicate confirmation returns original result");
    assert(retried.publicBoard.opening.calledPlayerId === opening.order[index + 1], "retry keeps the same next opener");
  }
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
let checkedLastGiftIsPlayable = false;
const unlockedPlayerGifts = board => board.gifts.filter(gift =>
  gift.kind === "ordinary" && gift.holder?.kind === "player" && !gift.locked);
while (hostEnvelope.snapshot.game.phase === "round3") {
  const actions = hostEnvelope.snapshot.host.legalActions ?? [];
  if (actions.includes("DRAW_ROUND_3")) await hostCommand("DRAW_ROUND_3");
  else if (actions.includes("PASS_AND_LOCK")) {
    const unlocked = unlockedPlayerGifts(hostEnvelope.publicBoard);
    const decisionPlayerId = hostEnvelope.snapshot.host.decisionPlayerId;
    if (unlocked.length === 2) {
      const remaining = unlocked.find(gift => gift.holderId !== decisionPlayerId);
      assert(remaining, "an ordinary gift will remain after this lock");
      const { envelope } = await hostCommand("PASS_AND_LOCK");
      const stillUnlocked = unlockedPlayerGifts(envelope.publicBoard);
      assert(envelope.snapshot.game.phase === "round3" && envelope.publicBoard.pool.status === "open", "trading and betting continue with one ordinary gift in play");
      assert(stillUnlocked.length === 1 && stillUnlocked[0].id === remaining.id && stillUnlocked[0].holderId === remaining.holderId, "the remaining ordinary gift stays unlocked with its holder");
      assert(envelope.snapshot.host.legalActions.includes("DRAW_ROUND_3"), "the host can draw the remaining holder");
      checkedLastGiftIsPlayable = true;
    } else if (unlocked.length === 1) {
      const [finalGift] = unlocked;
      const spectators = players.filter(({ id }) => id !== finalGift.holderId);
      const bettor = spectators.find(({ id }) => id !== players[0].id) ?? spectators[0];
      assert(finalGift.holderId === decisionPlayerId && bettor, "the last ordinary gift holder gets a decision and a spectator can bet");
      racePickId = commandId("race-last-lock");
      const pickRequest = fetch(new URL(`/api/player/games/${gameCode}/pool/1`, baseUrl), {
        method: "PUT",
        headers: {
          Origin: frontendOrigin,
          "Content-Type": "application/json",
          "X-CSRF-Token": bettor.client.csrf,
          Cookie: [...bettor.client.cookies].map(([key, value]) => `${key}=${value}`).join("; "),
        },
        body: JSON.stringify({ commandId: racePickId, targetPlayerId: decisionPlayerId }),
      });
      const [pickResponse, { envelope }] = await Promise.all([pickRequest, hostCommand("PASS_AND_LOCK")]);
      racePickStatus = pickResponse.status;
      assert([200, 409, 422].includes(racePickStatus), `racing pick resolved cleanly (${racePickStatus})`);
      const finalLock = envelope.publicEvents.find((event) => event.type === "GIFT_LOCKED" && event.data.cause === "pass");
      const closing = envelope.publicEvents.find((event) => event.type === "EXCHANGE_CLOSED");
      assert(finalLock?.data.playerId === decisionPlayerId && finalLock.data.giftId === finalGift.id, "the last holder's decision locks the gift");
      assert(closing?.data.reason === "all-active-players-locked-or-holding-boxes" && finalLock.sequence < closing.sequence, "the last lock is recorded before exchange closure");
      assert(envelope.publicBoard.gifts.some((gift) => gift.id === finalGift.id && gift.holderId === decisionPlayerId && gift.state === "Locked"), "the room shows the final gift locked with its holder");
      assert(envelope.snapshot.game.phase === "reveal" && !envelope.snapshot.host.legalActions.includes("DRAW_ROUND_3"), "the final lock closes trading and ends draws");
    } else await hostCommand("PASS_AND_LOCK");
  }
  else throw new Error(`Unexpected Round 3 host actions: ${JSON.stringify(actions)}`);
}
assert(hostEnvelope.snapshot.game.phase === "reveal", "exact end closes exchange and pool");
assert(checkedLastGiftIsPlayable, "the rehearsal continued to the last ordinary gift holder's decision");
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
const giftForCorrection = hostEnvelope.publicBoard.gifts.find(gift => gift.kind === "ordinary");
assert(giftForCorrection, "an opened gift is available for correction");
await hostCommand("RENAME_GIFT", { giftId: giftForCorrection.id, name: `${giftForCorrection.name} (corrected)` });
const correctedGift = hostEnvelope.publicBoard.gifts.find(gift => gift.id === giftForCorrection.id);
assert(correctedGift?.name.endsWith(" (corrected)") && correctedGift.holderId === giftForCorrection.holderId, "the room board sees the corrected gift name and original holding");
checks.push("host-only name corrections, stable seats, and mirrored player names");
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
checks.push("last ordinary gift stays playable, pool pick races the actual last lock, late bet, reveal, feedback, export, settlement");

const afterFinishedArchive = (await host.request(`/api/host/games/${gameId}/close-and-new`, {
  json: { commandId: commandId("archive-finished"), confirmation: "New Game" },
})).body.snapshot.game;
const archivedFeedbackPath = `/api/player/games/${gameCode}/feedback`;
const archivedSeat = (await players[1].client.request(`/api/player/games/${gameCode}/snapshot`)).body.snapshot;
assert(archivedSeat.game.archived && archivedSeat.player.feedbackOpen && !archivedSeat.player.feedbackSubmitted, "an original seat can still open the survey after the finished room closes");
const lateFeedback = { commandId: commandId("feedback-after-archive"), answers: { engagement: "very_engaged" } };
await new Client().request(archivedFeedbackPath, { json: lateFeedback, expectStatus: 401 });
const savedLateFeedback = await players[1].client.request(archivedFeedbackPath, { json: lateFeedback });
assert(savedLateFeedback.body.snapshot.player.feedbackSubmitted === true, "the closed room records the original seat's survey once");
await players[1].client.request(archivedFeedbackPath, { json: lateFeedback });
const secondSubmission = await players[1].client.request(archivedFeedbackPath, {
  json: { ...lateFeedback, commandId: commandId("second-feedback") }, expectStatus: 409,
});
assert(secondSubmission.body.code === "feedback_already_submitted", "a second response is rejected after archive");
const archivedSeatExport = (await host.request(`/api/host/games/${gameId}/export`)).body;
assert(archivedSeatExport.feedback.length === 2 && archivedSeatExport.feedback.some((entry) => entry.answers.engagement === "very_engaged"), "the host can export a response saved after closing the room");

const interruptedPlayerPath = `/api/player/games/${afterFinishedArchive.code}`;
const interruptedGuest = new Client();
await interruptedGuest.request(`${interruptedPlayerPath}/join`, {
  json: { commandId: commandId("interrupted-guest"), joinNonce: randomUUID(), name: "Interrupted guest", pronouns: "they/them" },
});
const interruptedCommands = `/api/host/games/${afterFinishedArchive.id}/commands`;
const interruptedLobby = (await host.request(`/api/host/games/${afterFinishedArchive.id}/snapshot`)).body.snapshot.game;
const interruptedAssignment = (await host.request(interruptedCommands, {
  json: { commandId: commandId("interrupted-assignment"), expectedGameVersion: interruptedLobby.version, type: "SET_BOX_ASSIGNMENT", payload: { zonkColor: "red" } },
})).body.snapshot.game;
await host.request(interruptedCommands, {
  json: { commandId: commandId("interrupted-opening"), expectedGameVersion: interruptedAssignment.version, type: "START_OPENING", payload: {} },
});
const interruptedFeedback = { commandId: commandId("interrupted-feedback"), answers: { comment: "Thank you for hosting." } };
await interruptedGuest.request(`${interruptedPlayerPath}/feedback`, { json: interruptedFeedback, expectStatus: 409 });
await host.request(`/api/host/games/${afterFinishedArchive.id}/close-and-new`, {
  json: { commandId: commandId("archive-interrupted"), confirmation: "New Game" },
});
const closedEarly = (await interruptedGuest.request(`${interruptedPlayerPath}/snapshot`)).body.snapshot;
assert(closedEarly.game.archived && closedEarly.player.feedbackOpen && !closedEarly.player.feedbackSubmitted, "an interrupted exchange still offers feedback to its original seat");
assert(!closedEarly.publicBoard.settlement?.revealed && !JSON.stringify(closedEarly).includes('"red":"zonk"'), "closing before reveal preserves the concealed box assignment");
const savedEarlyFeedback = await interruptedGuest.request(`${interruptedPlayerPath}/feedback`, { json: interruptedFeedback });
assert(savedEarlyFeedback.body.snapshot.player.feedbackSubmitted === true, "an interrupted exchange accepts feedback");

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
assert(oldPlayer.player.feedbackOpen === false, "closing an unstarted lobby leaves the survey closed");
await archiveGuest.request(`/api/player/games/${archiveLobby.code}/feedback`, {
  json: { commandId: commandId("lobby-feedback"), answers: {} }, expectStatus: 409,
});
const lateJoin = await new Client().request(`/api/player/games/${archiveLobby.code}/join`, {
  json: { commandId: commandId("after-archive"), joinNonce: randomUUID(), name: "Late guest", pronouns: "she/her" },
  csrf: false,
  expectStatus: 409,
});
assert(lateJoin.body.code === "game_archived", "the closed lobby rejects new joins");
const archivedHistory = (await host.request(`/api/host/games/${archiveLobby.id}/export`)).body;
assert(archivedHistory.events.filter((event) => event.type === "GAME_ARCHIVED").length === 1 && !archivedHistory.settlement, "the archived export records one closure without a settlement");
assert((await replayExport(archivedHistory)).eventCount === archivedHistory.events.length, "the archived history can still be replayed");
checks.push("surveys after finished and interrupted room closures, typed confirmation, concurrent replacement retries, and archived history");

let removalGame = (await host.request(`/api/host/games/${replacement.id}/snapshot`)).body;
const removalCommands = `/api/host/games/${replacement.id}/commands`;
const removalPlayerPath = `/api/player/games/${replacement.code}`;
async function removalCommand(type, payload = {}) {
  removalGame = (await host.request(removalCommands, {
    json: { commandId: commandId(type.toLowerCase()), expectedGameVersion: removalGame.snapshot.game.version, type, payload },
  })).body;
  return removalGame;
}
async function removalGuest(name) {
  const client = new Client();
  const json = { commandId: commandId("removal-guest"), joinNonce: randomUUID(), name, pronouns: "they/them" };
  const joined = (await client.request(`${removalPlayerPath}/join`, { json, csrf: false })).body;
  return { client, json, id: joined.snapshot.player.playerId };
}
async function recoveryTokenFor(id) {
  const result = (await host.request(`/api/host/games/${replacement.id}/players/${id}/recovery-links`, {
    json: { commandId: commandId("removal-recovery") },
  })).body;
  return result.recoveryCode;
}

const formerGuest = await removalGuest("Rowan");
const priorRecovery = await recoveryTokenFor(formerGuest.id);
const recoveredGuest = new Client();
await recoveredGuest.request("/api/player/recover", { json: { gameCode: replacement.code, token: priorRecovery }, csrf: false });
const revokedRecovery = await recoveryTokenFor(formerGuest.id);
removalGame = (await host.request(`/api/host/games/${replacement.id}/snapshot`)).body;
await recoveredGuest.request(removalCommands, {
  json: { commandId: commandId("guest-removal"), expectedGameVersion: removalGame.snapshot.game.version, type: "REMOVE_PLAYER", payload: { playerId: formerGuest.id } },
  expectStatus: 401,
});
await removalCommand("REMOVE_PLAYER", { playerId: formerGuest.id });
for (const client of [formerGuest.client, recoveredGuest, recoveredGuest]) {
  const disconnected = await client.request(`${removalPlayerPath}/snapshot`, { expectStatus: 410 });
  assert(disconnected.body.code === "player_removed", "revoked and refreshed player sessions identify a removed seat");
}
await recoveredGuest.request(`${removalPlayerPath}/join`, { json: formerGuest.json, expectStatus: 410, csrf: false });
await new Client().request("/api/player/recover", { json: { gameCode: replacement.code, token: revokedRecovery }, expectStatus: 410, csrf: false });
await host.request(`/api/host/games/${replacement.id}/players/${formerGuest.id}/recovery-links`, {
  json: { commandId: commandId("new-link-for-removed-seat") }, expectStatus: 404,
});
const nextInvite = (await host.request("/api/host/games", { json: { commandId: commandId("removal-followup-game") } })).body.snapshot.game;
const nextPlayerPath = `/api/player/games/${nextInvite.code}`;
const differentGame = await recoveredGuest.request(`${nextPlayerPath}/snapshot`, { expectStatus: 401 });
assert(differentGame.body.code === "not_authenticated", "a removed seat can open another game's invitation on the same browser");
const joinedNext = (await recoveredGuest.request(`${nextPlayerPath}/join`, {
  json: { commandId: commandId("removal-followup-join"), joinNonce: randomUUID(), name: formerGuest.json.name, pronouns: formerGuest.json.pronouns },
  csrf: false,
})).body;
assert(joinedNext.snapshot.player.playerId !== formerGuest.id, "joining from the same browser creates a valid seat in the new game");
await recoveredGuest.request(`${nextPlayerPath}/snapshot`);

const removedInRound2 = await removalGuest("Rowan");
const removedInRound3 = await removalGuest("Alex");
const remainingFirst = await removalGuest("Jamie");
const remainingSecond = await removalGuest("Quinn");
const remainingThird = await removalGuest("Sage");
assert(removedInRound2.id !== formerGuest.id, "a new valid join with the name of a removed seat gets a distinct seat");
removalGame = (await host.request(`/api/host/games/${replacement.id}/snapshot`)).body;
await removalCommand("SET_BOX_ASSIGNMENT", { zonkColor: "blue" });
await removalCommand("START_OPENING");
while (!removalGame.publicBoard.roundDivider) {
  const wrapped = removalGame.publicBoard.gifts.find(gift => gift.holder?.kind === "wrapped");
  assert(wrapped, "an opener has a wrapped gift available");
  await removalCommand("CONFIRM_OPENING", { giftId: wrapped.id, revealedName: `Opening ${wrapped.name}` });
}
await removalCommand("START_ROUND_2");
const hostGiftId = removalGame.publicBoard.gifts.find(gift => gift.holderId === removedInRound2.id)?.id;
assert(hostGiftId, "the departing player holds an opened gift");
await removalCommand("REMOVE_PLAYER", { playerId: removedInRound2.id });
const hostGift = removalGame.publicBoard.gifts.find(gift => gift.id === hostGiftId);
const removedHostSlot = hostGift?.holder?.slotId;
assert(hostGift?.holder?.kind === "host" && hostGift.state === "Unavailable", "the gift becomes a host gift and waits for Round 3");
assert(removedHostSlot === `host-removed-${removedInRound2.id}`, "the additional host slot belongs to the departed seat");
assert(!removalGame.publicBoard.players.some(player => player.id === removedInRound2.id), "removed seats leave the board roster");
while (!removalGame.publicBoard.roundDivider) await removalCommand("ROUND_2_PASS");
await removalCommand("START_ROUND_3");
for (const [bettor, target] of [[remainingFirst, remainingSecond], [removedInRound3, remainingSecond], [remainingSecond, removedInRound3]]) {
  await bettor.client.request(`${removalPlayerPath}/pool/0`, { method: "PUT", json: { commandId: commandId("removal-pick"), targetPlayerId: target.id } });
}
await removalCommand("REMOVE_PLAYER", { playerId: removedInRound3.id });
const firstAfterRemoval = await remainingFirst.client.request(`${removalPlayerPath}/snapshot`);
const secondAfterRemoval = await remainingSecond.client.request(`${removalPlayerPath}/snapshot`);
assert(firstAfterRemoval.body.snapshot.pool.slots[0].targetPlayerId === remainingSecond.id, "the outgoing pick clears only its actual slot and leaves another bettor's pick intact");
assert(!secondAfterRemoval.body.snapshot.pool.slots[0].targetPlayerId, "picks targeting the removed player are cleared");
await removedInRound3.client.request(`${removalPlayerPath}/pool/0`, { method: "PUT", json: { commandId: commandId("removed-pick"), targetPlayerId: remainingFirst.id }, expectStatus: 410 });
await removalCommand("DRAW_ROUND_3");
const ordinaryHostTarget = removalGame.snapshot.host.legalTargets.find(gift => gift.giftId === hostGiftId && gift.slotId === removedHostSlot);
assert(ordinaryHostTarget && typeof ordinaryHostTarget.lockOdds === "number" && typeof ordinaryHostTarget.takeLockOdds === "number" && ordinaryHostTarget.defensiveLockOdds === 0, "the extra host gift has base and take lock odds with no chance of a defensive offer");
const hostTradeActor = removalGame.snapshot.host.decisionPlayerId;
const giftGivenToHost = removalGame.publicBoard.gifts.find(gift => gift.holderId === hostTradeActor);
await removalCommand("ROUND_3_TAKE", { targetGiftId: hostGiftId });
const takenHostGift = removalGame.publicBoard.gifts.find(gift => gift.id === hostGiftId);
const hostTakeIncrease = removalGame.publicEvents.find(event => event.type === "LOCK_ODDS_CHANGED" && event.data.trigger === "successful-host-take");
assert(takenHostGift?.holderId === hostTradeActor, "the exchange moves the extra host gift into play");
assert(hostTakeIncrease?.data.giftId === hostGiftId && hostTakeIncrease.data.after > ordinaryHostTarget.lockOdds && takenHostGift.lockOdds === hostTakeIncrease.data.after, "the ordinary host take rolls a full increase that survives turn end");
assert(giftGivenToHost && removalGame.publicBoard.gifts.find(gift => gift.id === giftGivenToHost.id)?.holder?.slotId === removedHostSlot, "the traded gift replaces the host slot");
assert(removalGame.snapshot.host.legalActions.includes("DRAW_ROUND_3") && !removalGame.publicEvents.some(event => event.type === "DEFENSE_ROLLED"), "a host trade ends the chain with no defensive roll");

await removalCommand("DRAW_ROUND_3");
const goodBox = removalGame.publicBoard.gifts.find(gift => gift.kind === "box" && gift.color === "red");
assert(goodBox?.holder?.kind === "host", "the red good-prize box is still on the host table");
const currentSeats = [remainingFirst, remainingSecond, remainingThird];
const boxHolder = currentSeats.find(({ id }) => id === removalGame.snapshot.host.decisionPlayerId);
const observer = currentSeats.find(({ id }) => id !== boxHolder?.id);
assert(boxHolder && observer, "the Mystery Box check uses the three remaining seats");
await removalCommand("ROUND_3_TAKE", { targetGiftId: goodBox.id });
assert(removalGame.snapshot.game.phase === "round3", "the Mystery Box host trade leaves two unlocked ordinary gifts and play continues");
const playerSnapshotPath = `${removalPlayerPath}/snapshot`;
const isGoodBox = (details) => details?.color === "red" && details?.contents === "good";
const ownBox = await boxHolder.client.request(playerSnapshotPath);
assert(isGoodBox(ownBox.body.snapshot.player.currentMysteryBox) && isGoodBox(ownBox.body.snapshot.viewer.currentMysteryBox), "only the current holder receives the assigned content under their authenticated projection");
assert(ownBox.response.headers.get("cache-control")?.includes("no-store"), "the private Mystery Box snapshot is not cacheable");
const refreshedBox = await boxHolder.client.request(playerSnapshotPath);
assert(isGoodBox(refreshedBox.body.snapshot.player.currentMysteryBox), "the holder still sees the private content after refreshing");
assert(!JSON.stringify(ownBox.body.publicBoard).includes('"good"'), "the room snapshot in the holder response omits the assignment");
const otherView = await observer.client.request(playerSnapshotPath);
assert(!otherView.body.snapshot.player.currentMysteryBox && !JSON.stringify(otherView.body).includes('"good"'), "another authenticated player cannot see the private content");
const hostView = await host.request(`/api/host/games/${replacement.id}/snapshot`);
assert(!JSON.stringify(hostView.body).includes('"good"'), "the ordinary host snapshot still omits the assignment");
assert(!JSON.stringify(removalGame.publicEvents).includes('"good"'), "the box transfer's public events omit the private content");

await removalCommand("DRAW_ROUND_3");
const otherSeat = currentSeats.find(({ id }) => id === removalGame.snapshot.host.decisionPlayerId && id !== boxHolder.id);
assert(otherSeat, "the remaining scheduled seat can take the Mystery Box from its first holder");
await removalCommand("ROUND_3_TAKE", { targetGiftId: goodBox.id });
const formerBoxView = await boxHolder.client.request(playerSnapshotPath);
const newBoxView = await otherSeat.client.request(playerSnapshotPath);
assert(!formerBoxView.body.snapshot.player.currentMysteryBox && !formerBoxView.body.snapshot.viewer.currentMysteryBox, "the former holder's refreshed response omits the contents");
assert(isGoodBox(newBoxView.body.snapshot.player.currentMysteryBox), "the private content transfers to the new holder");
checks.push("holder-only Mystery Box content and privacy after transfer");

// Play through to the new box holder's next scheduled turn without locking
// the two remaining ordinary gifts, so the host-return rule stays testable.
for (let action = 0; action < 8 && removalGame.snapshot.host.decisionPlayerId !== otherSeat.id; action += 1) {
  if (removalGame.snapshot.host.legalActions.includes("DRAW_ROUND_3")) await removalCommand("DRAW_ROUND_3");
  else await removalCommand("PASS_AND_PLAY");
}
assert(removalGame.snapshot.host.decisionPlayerId === otherSeat.id, "the box holder gets another scheduled decision");
const boxOnHostTable = removalGame.publicBoard.gifts.find(gift => gift.kind === "box" && gift.holder?.kind === "host");
assert(boxOnHostTable && !removalGame.snapshot.host.legalTargets.some(gift => gift.slotId), "the box holder has no host target even when a box remains on the host table");
const blockedReturn = await host.request(removalCommands, {
  json: {
    commandId: commandId("return-box"), expectedGameVersion: removalGame.snapshot.game.version,
    type: "ROUND_3_TAKE", payload: { targetGiftId: boxOnHostTable.id },
  },
  expectStatus: 422,
});
assert(blockedReturn.body.code === "illegal_target", "the API rejects returning a Mystery Box to the host");

for (let action = 0; removalGame.snapshot.game.phase === "round3" && action < 12; action += 1) {
  const legalActions = removalGame.snapshot.host.legalActions;
  if (legalActions.includes("DRAW_ROUND_3")) await removalCommand("DRAW_ROUND_3");
  else if (legalActions.includes("PASS_AND_LOCK")) await removalCommand("PASS_AND_LOCK");
  else if (legalActions.includes("PASS_AND_PLAY")) await removalCommand("PASS_AND_PLAY");
  else throw new Error(`Unexpected host action after removal: ${JSON.stringify(legalActions)}`);
}
assert(removalGame.snapshot.game.phase === "reveal", "the exchange can finish after a player leaves");
await removalCommand("REVEAL_BOXES");
await removalCommand("RECORD_FALLBACK", { disposition: "Host kept the remaining prizes." });
const removalHistory = (await host.request(`/api/host/games/${replacement.id}/export`)).body;
assert(removalHistory.lookup.players.length === 6, "historical seat pseudonyms include all departed players");
assert(!JSON.stringify(removalHistory).includes(removedHostSlot), "the history aliases departing-seat host slot IDs consistently");
assert(removalHistory.replayVerification.poolMatches && (await replayExport(removalHistory)).poolMatches, "removed-player holdings and pool priority replay correctly");
checks.push("removed-seat authentication, recovery revocation, host trade odds and previews, and pool replay");

const undoLobby = (await host.request("/api/host/games", { json: { commandId: commandId("undo-fixture") } })).body.snapshot.game;
const undoPlayerPath = `/api/player/games/${undoLobby.code}`;
const undoCommandPath = `/api/host/games/${undoLobby.id}/commands`;
const undoSeats = [];
for (const name of ["Undo Maya", "Undo Lee", "Undo Jo"]) {
  const client = new Client();
  const joined = (await client.request(`${undoPlayerPath}/join`, {
    json: { commandId: commandId("undo-guest"), joinNonce: randomUUID(), name, pronouns: "they/them" },
  })).body;
  undoSeats.push({ client, id: joined.snapshot.player.playerId });
}
let undoGame = (await host.request(`/api/host/games/${undoLobby.id}/snapshot`)).body;
async function undoFixtureCommand(type, payload = {}) {
  const json = { commandId: commandId(type.toLowerCase()), expectedGameVersion: undoGame.snapshot.game.version, type, payload };
  undoGame = (await host.request(undoCommandPath, { json })).body;
  return json;
}
async function saveUndoFixturePick(seat, targetPlayerId) {
  const response = (await seat.client.request(`${undoPlayerPath}/pool/0`, {
    method: "PUT",
    json: { commandId: commandId("undo-fixture-pick"), targetPlayerId },
  })).body;
  return { slot: response.snapshot.pool.slots[0], version: response.snapshot.pool.revision };
}
async function readUndoFixturePick(seat) {
  return (await seat.client.request(`${undoPlayerPath}/snapshot`)).body.snapshot.pool.slots[0];
}

await undoFixtureCommand("SET_BOX_ASSIGNMENT", { zonkColor: "red" });
await undoFixtureCommand("START_OPENING");
while (!undoGame.publicBoard.roundDivider) {
  const wrapped = undoGame.publicBoard.gifts.find(gift => gift.holder?.kind === "wrapped");
  assert(wrapped, "an Undo fixture opener has a wrapped gift available");
  await undoFixtureCommand("CONFIRM_OPENING", { giftId: wrapped.id, revealedName: `Undo ${wrapped.name}` });
}
await undoFixtureCommand("START_ROUND_2");
while (!undoGame.publicBoard.roundDivider) await undoFixtureCommand("ROUND_2_PASS");
await undoFixtureCommand("START_ROUND_3");
await undoFixtureCommand("DRAW_ROUND_3");

const lockedTargetId = undoGame.snapshot.host.decisionPlayerId;
const [restoringSeat, editingSeat] = undoSeats.filter(({ id }) => id !== lockedTargetId);
assert(lockedTargetId && restoringSeat && editingSeat, "a drawn ordinary-gift holder leaves two other seats to bet");
const { slot: initialRestoredPick } = await saveUndoFixturePick(restoringSeat, lockedTargetId);
await saveUndoFixturePick(editingSeat, lockedTargetId);
const lockedCommand = await undoFixtureCommand("PASS_AND_LOCK");
assert(undoGame.snapshot.host.canUndo && undoGame.publicBoard.players.some(player => player.id === lockedTargetId && player.status === "locked"), "the host can undo the committed lock");
assert(!(await readUndoFixturePick(restoringSeat)).targetPlayerId && !(await readUndoFixturePick(editingSeat)).targetPlayerId, "the lock invalidates both picks in D1");
const { slot: replacementPick, version: editedPoolRevision } = await saveUndoFixturePick(editingSeat, restoringSeat.id);

const undoBody = await undoFixtureCommand("UNDO_LAST_HOST_ACTION");
const undoVersion = undoGame.snapshot.game.version;
assert(undoVersion === undoBody.expectedGameVersion + 1 && undoGame.snapshot.game.poolRevision === editedPoolRevision + 1, "Undo advances both versions after restoring an invalidated pick");
assert(undoGame.snapshot.host.decisionPlayerId === lockedTargetId && !undoGame.snapshot.host.canUndo, "Undo restores the same decision and disarms itself");
assert(undoGame.publicEvents.some(event => event.type === "HOST_ACTION_UNDONE" && event.data.originalCommandId === lockedCommand.commandId), "Undo records which original transaction it reversed");
const [restoredPick, preservedPick] = await Promise.all([readUndoFixturePick(restoringSeat), readUndoFixturePick(editingSeat)]);
assert(restoredPick.targetPlayerId === lockedTargetId && restoredPick.placedAt === initialRestoredPick.placedAt
  && restoredPick.prioritySequence === initialRestoredPick.prioritySequence, "Undo restores the original pick with its placement time and priority");
assert(preservedPick.targetPlayerId === restoringSeat.id && preservedPick.placedAt === replacementPick.placedAt
  && preservedPick.prioritySequence === replacementPick.prioritySequence, "Undo preserves a replacement pick saved after the lock");
const retriedUndo = (await host.request(undoCommandPath, { json: undoBody })).body;
assert(retriedUndo.snapshot.game.version === undoVersion && retriedUndo.eventCursor === undoGame.eventCursor, "retrying the identical Undo returns the original result");

await host.request(`/api/host/games/${undoLobby.id}/close-and-new`, {
  json: { commandId: commandId("undo-archive"), confirmation: "New Game" },
});
const undoHistory = (await host.request(`/api/host/games/${undoLobby.id}/export`)).body;
assert(undoHistory.events.filter(event => event.type === "HOST_ACTION_UNDONE").length === 1, "export records a single Undo");
assert((await replayExport(undoHistory)).poolMatches, "export replay reproduces both the restored and preserved picks");
checks.push("Undo restores invalidated pool priority and preserves a later player edit");

console.log(`ELEPHANT+ live API smoke passed: ${checks.join("; ")}.`);
