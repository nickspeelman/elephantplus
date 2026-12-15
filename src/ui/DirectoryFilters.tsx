import type { GiftView, PlayerView } from "./model";

export type GiftStatusFilter = "both" | "available" | "unavailable";
export type PlayerStatusFilter = "both" | "trading" | "locked";

export function giftsForPhase(gifts: GiftView[], phase?: string): GiftView[] {
  if (!phase) return gifts;
  const normalized = phase.toLowerCase();
  const boxesArePublic = normalized.includes("round3")
    || normalized.includes("reveal")
    || normalized.includes("settlement")
    || normalized.includes("finished");
  return boxesArePublic ? gifts : gifts.filter((gift) => !gift.isBox);
}

export function giftIsAvailable(gift: GiftView, phase?: string): boolean {
  if (phase?.toLowerCase() === "opening") return gift.holderKind === "wrapped";
  if (gift.unavailableReason) return false;
  const state = gift.state.toLowerCase();
  return !(
    /\blocked\b/.test(state)
    || state.includes("shielded")
    || state.includes("wrapped")
    || state.includes("unavailable")
    || state.includes("out of trading")
  );
}

export function filterGifts(gifts: GiftView[], phase: string, filter: GiftStatusFilter): GiftView[] {
  const visible = giftsForPhase(gifts, phase);
  return filter === "both" ? visible : visible.filter((gift) => giftIsAvailable(gift, phase) === (filter === "available"));
}

export function filterPlayers(players: PlayerView[], phase: string, filter: PlayerStatusFilter): PlayerView[] {
  return phase.toLowerCase() === "round3" && filter !== "both"
    ? players.filter((player) => player.status.toLowerCase() === filter)
    : players;
}

function StatusControl<Choice extends string>({ label, choices, value, onChange }: {
  label: string;
  choices: readonly { value: Choice; label: string }[];
  value: Choice;
  onChange: (value: Choice) => void;
}) {
  return (
    <div className="segmented directory-status-control" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          type="button"
          key={choice.value}
          className={value === choice.value ? "is-active" : undefined}
          aria-pressed={value === choice.value}
          onClick={() => onChange(choice.value)}
        >{choice.label}</button>
      ))}
    </div>
  );
}

export function GiftStatusControl({ value, onChange }: { value: GiftStatusFilter; onChange: (value: GiftStatusFilter) => void }) {
  return <StatusControl label="Gift availability" value={value} onChange={onChange} choices={[
    { value: "both", label: "Both" },
    { value: "available", label: "Available" },
    { value: "unavailable", label: "Unavailable" },
  ]} />;
}

export function PlayerStatusControl({ phase, value, onChange }: {
  phase: string;
  value: PlayerStatusFilter;
  onChange: (value: PlayerStatusFilter) => void;
}) {
  if (phase.toLowerCase() !== "round3") return null;
  return <StatusControl label="Player trading status" value={value} onChange={onChange} choices={[
    { value: "both", label: "Both" },
    { value: "trading", label: "Still trading" },
    { value: "locked", label: "Locked" },
  ]} />;
}
