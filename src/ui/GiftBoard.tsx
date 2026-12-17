import { giftsForPhase } from "./DirectoryFilters";
import { compareGiftNames, type GiftView, type NormalizedSnapshot } from "./model";
import "./gift-board.css";

function displayedOdds(gift: GiftView, showOdds: boolean): string {
  if (!showOdds || gift.isBox) return "—";
  if (/\blocked\b/i.test(gift.state)) return "Locked";
  return gift.lockOdds === undefined ? "—" : `${gift.lockOdds.toFixed(1)}%`;
}

export function GiftBoard({ snapshot }: { snapshot: NormalizedSnapshot }) {
  const phase = snapshot.phase.toLowerCase();
  const showOdds = ["round3", "reveal", "settlement", "finished"].includes(phase);
  const gifts = [...giftsForPhase(snapshot.gifts, phase)].sort(compareGiftNames);
  const lockedPlayers = new Set(snapshot.players.filter((player) => player.status === "locked").map((player) => player.id));
  const midpoint = Math.ceil(gifts.length / 2);
  const columns = gifts.length > 10 ? [gifts.slice(0, midpoint), gifts.slice(midpoint)] : [gifts];

  return (
    <section className="gift-board" aria-labelledby="gift-board-title">
      <h1 id="gift-board-title">Gift board</h1>
      {gifts.length ? (
        <div className={`gift-board__tables${columns.length === 2 ? " gift-board__tables--split" : ""}`} role="group" aria-label="Gift listings" tabIndex={0}>
          {columns.map((column, index) => (
            <table className="gift-board__table" aria-label={columns.length === 1 ? "Gifts" : index === 0 ? "Gifts, first column" : "Gifts, second column"} key={index}>
              <thead><tr><th scope="col">Gift</th><th scope="col">Held by</th><th scope="col">Lock odds</th></tr></thead>
              <tbody>
                {column.map((gift) => {
                  const holderLocked = Boolean(gift.holderId && lockedPlayers.has(gift.holderId));
                  const odds = displayedOdds(gift, showOdds);
                  return (
                    <tr key={gift.id}>
                      <th scope="row">{gift.name}</th>
                      <td className={holderLocked ? "gift-board__holder--locked" : undefined}>
                        {gift.holderKind === "wrapped" ? "Unopened" : gift.holderName}
                        {holderLocked && odds !== "Locked" && <span className="sr-only"> (locked)</span>}
                      </td>
                      <td className="gift-board__odds">{odds}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}
        </div>
      ) : <p className="gift-board__empty">No gifts to show yet.</p>}
    </section>
  );
}
