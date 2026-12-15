import {
  replayEventsWithSecrets,
  type EventDraft,
  type EventVisibility,
  type Phase,
  type Principal,
  type ReplayProjection,
  type SecretReplayProjection,
} from "../engine";

export interface ExportLedgerVerification {
  projection: ReplayProjection;
  secretProjection: SecretReplayProjection;
  eventCount: number;
  firstSequence: number;
  lastSequence: number;
  poolMatches: true;
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringArray(value: unknown, fallback?: string): string[] {
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return [...value];
  return fallback ? [fallback] : [];
}

function canonical(value: unknown): string {
  const normalized = JSON.parse(JSON.stringify(value)) as unknown;
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, sort(nested)]));
    }
    return item;
  };
  return JSON.stringify(sort(normalized));
}

function toEventDraft(raw: Record<string, unknown>): EventDraft {
  const visibility = raw.visibility;
  if (!["public", "host", "player-private", "secret"].includes(String(visibility))) {
    throw new Error(`Invalid event visibility for ${String(raw.eventId ?? raw.type)}.`);
  }
  const principalValue = raw.principal;
  const principal = principalValue && typeof principalValue === "object"
    ? principalValue as Principal
    : { role: "system" as const };
  const phase = optionalString(raw.phase);
  if (!phase) throw new Error(`Event ${String(raw.eventId ?? raw.type)} is missing its phase.`);
  return {
    type: String(raw.type ?? ""),
    at: String(raw.timestamp ?? ""),
    visibility: visibility as EventVisibility,
    commandId: String(raw.commandId ?? ""),
    phase: phase as Phase,
    cycle: typeof raw.cycle === "number" ? raw.cycle : undefined,
    scheduledPlayerId: optionalString(raw.scheduledPlayerId),
    chainId: optionalString(raw.chainId),
    decisionId: optionalString(raw.decisionId),
    principal,
    decidingPlayerId: optionalString(raw.decidingPlayerId),
    affectedPlayerIds: stringArray(raw.affectedPlayerIds, optionalString(raw.affectedPlayerId)),
    affectedGiftIds: stringArray(raw.affectedGiftIds, optionalString(raw.affectedGiftId)),
    privatePlayerId: optionalString(raw.privatePlayerId),
    causationId: optionalString(raw.causationEventId),
    data: record(raw.data ?? {}, `Event ${String(raw.eventId ?? raw.type)} has invalid data.`),
  };
}

export function replayPool(events: Record<string, unknown>[]): Record<string, Array<Record<string, unknown>>> {
  const slots = new Map<string, Record<string, unknown>>();
  const slotIndexes = new Map<string, number>();
  for (const event of events) {
    const type = String(event.type ?? "");
    const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
    if (type === "POOL_SLOTS_CREATED") {
      const slotsByPlayer = record(data.slotsByPlayer, "The pool slots could not be reconstructed.");
      for (const seats of Object.values(slotsByPlayer)) {
        if (!Array.isArray(seats)) continue;
        for (const seat of seats) {
          if (typeof seat?.id === "string" && Number.isSafeInteger(seat.index)) {
            slotIndexes.set(seat.id, seat.index);
          }
        }
      }
      continue;
    }
    const bettorId = optionalString(data.bettorId) ?? optionalString(event.affectedPlayerId);
    const slotId = optionalString(data.slotId);
    const slotIndex = typeof data.slotIndex === "number" ? data.slotIndex : slotId ? slotIndexes.get(slotId) : undefined;
    if (["POOL_PICK_CHANGED", "POOL_PICK_SET", "POOL_PICK_CLEARED", "POOL_PICK_RESTORED"].includes(type)) {
      const index = slotIndex ?? Number(slotId?.match(/(\d+)$/u)?.[1]);
      if (!bettorId || !Number.isSafeInteger(index)) continue;
      slots.set(`${bettorId}:${index}`, {
        index,
        bettorId,
        targetPlayerId: optionalString(data.targetPlayerId),
        placedAt: optionalString(data.placedAt),
        prioritySequence: typeof data.prioritySequence === "number" ? data.prioritySequence : undefined,
      });
      continue;
    }
    if (["POOL_PICK_INVALIDATED", "POOL_TARGET_INVALIDATED"].includes(type)) {
      const target = optionalString(data.targetPlayerId) ?? optionalString(event.affectedPlayerId);
      for (const [key, slot] of slots) {
        const exactSlot = type === "POOL_PICK_INVALIDATED" && bettorId && slotIndex !== undefined
          ? key === `${bettorId}:${slotIndex}` : true;
        if (exactSlot && target && slot.targetPlayerId === target) {
          slots.set(key, { ...slot, targetPlayerId: undefined, placedAt: undefined, prioritySequence: undefined });
        }
      }
    }
  }
  const result: Record<string, Array<Record<string, unknown>>> = {};
  for (const slot of slots.values()) (result[String(slot.bettorId)] ??= []).push(slot);
  for (const playerSlots of Object.values(result)) playerSlots.sort((left, right) => Number(left.index) - Number(right.index));
  return result;
}

function occupiedPool(slots: Record<string, Array<Record<string, unknown>>>): string[] {
  return Object.entries(slots).flatMap(([playerId, entries]) => entries
    .filter((entry) => typeof entry.targetPlayerId === "string")
    .map((entry) => `${playerId}:${entry.index}:${entry.targetPlayerId}:${entry.prioritySequence ?? ""}`))
    .sort();
}

export function verifyExportLedger(payload: unknown): ExportLedgerVerification {
  const parsed = typeof payload === "string" ? JSON.parse(payload) as unknown : payload;
  const root = record(parsed, "The export must be a JSON object.");
  if (!Array.isArray(root.events) || root.events.length === 0) throw new Error("The export has no events.");
  const events = root.events.map((value, index) => {
    const event = record(value, `Event ${index + 1} is invalid.`);
    const sequence = event.sessionSequence;
    if (!Number.isSafeInteger(sequence) || sequence !== index + 1) {
      throw new Error(`Event sequence break at position ${index + 1}; received ${String(sequence)}.`);
    }
    if (!optionalString(event.eventId)) throw new Error(`Event ${index + 1} has no eventId.`);
    const timestamp = String(event.timestamp ?? "");
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(timestamp) || !Number.isFinite(Date.parse(timestamp))) {
      throw new Error(`Event ${index + 1} has an invalid UTC timestamp.`);
    }
    return event;
  });
  const game = record(root.game, "The export has no game metadata.");
  if (game.finalLedgerSequence !== events.length) throw new Error("The final ledger sequence does not match the event count.");
  const ids = events.map((event) => String(event.eventId));
  if (new Set(ids).size !== ids.length) throw new Error("The export contains duplicate event IDs.");

  const firstEventIds = new Map<string, string>();
  for (const event of events) {
    const commandId = String(event.commandId ?? "");
    if (event.type === "HOST_ACTION_UNDONE") {
      const correction = record(event.data, "The undo has no original event reference.");
      const originalCommandId = optionalString(correction.originalCommandId);
      const originalEventId = originalCommandId && firstEventIds.get(originalCommandId);
      if (!originalEventId || correction.originalEventId !== originalEventId || event.causationEventId !== originalEventId) {
        throw new Error("The undo did not reference the first event in the original command.");
      }
    }
    if (!firstEventIds.has(commandId)) firstEventIds.set(commandId, String(event.eventId));
  }

  const replayed = replayEventsWithSecrets(events.map(toEventDraft));
  const projection = replayed.projection;
  const expected = record(root.replayProjection, "The export has no final replayProjection.");
  if (canonical(projection) !== canonical(expected)) {
    throw new Error("Replaying the exported event ledger did not reproduce the final projection.");
  }

  const finalState = record(root.finalState, "The export has no final state.");
  const finalSecret: SecretReplayProjection = finalState.boxContents
    ? { boxContents: record(finalState.boxContents, "The final box assignment is invalid.") as SecretReplayProjection["boxContents"] }
    : {};
  const expectedSecret = root.secretReplayProjection === undefined
    ? finalSecret
    : record(root.secretReplayProjection, "The export has an invalid secret replay projection.") as SecretReplayProjection;
  if (canonical(expectedSecret) !== canonical(finalSecret)) {
    throw new Error("The secret replay witness does not match the exported final state.");
  }
  if (canonical(replayed.secretProjection) !== canonical(expectedSecret)) {
    throw new Error("Replaying the exported secret events did not reproduce the Mystery Box assignment.");
  }

  const replayedPool = replayPool(events);
  const expectedPool = projection.poolSlots as unknown as Record<string, Array<Record<string, unknown>>>;
  if (canonical(occupiedPool(replayedPool)) !== canonical(occupiedPool(expectedPool))) {
    throw new Error("Replaying pool edit and invalidation events did not reproduce final pool priority.");
  }
  return {
    projection,
    secretProjection: replayed.secretProjection,
    eventCount: events.length,
    firstSequence: 1,
    lastSequence: events.length,
    poolMatches: true,
  };
}
