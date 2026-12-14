import type { ReactNode } from "react";
import "./round-divider.css";

const roundNames: Record<2 | 3, string> = {
  2: "Token trades",
  3: "Locking & Zonk pool",
};

export function RoundDivider({
  round,
  message,
  children,
  presentation = false,
}: {
  round: 2 | 3;
  message?: ReactNode;
  children?: ReactNode;
  presentation?: boolean;
}) {
  return (
    <section
      className={`round-divider ${presentation ? "round-divider--presentation" : ""}`}
      aria-labelledby={`round-divider-${round}`}
      aria-live="polite"
    >
      <div className="round-divider__glow" aria-hidden="true" />
      <div className="round-divider__content">
        <p className="round-divider__kicker">Round {round - 1} complete</p>
        <h1 id={`round-divider-${round}`}>Round {round}</h1>
        <p className="round-divider__name">{roundNames[round]}</p>
        {(message || children) && (
          <div className="round-divider__body">
            {message && <div className="round-divider__message">{message}</div>}
            {children}
          </div>
        )}
      </div>
    </section>
  );
}

export function ArchivedGame({ presentation = false }: { presentation?: boolean }) {
  return (
    <section className={`archived-game ${presentation ? "archived-game--presentation" : ""}`} role="status">
      <p className="archived-game__kicker">ELEPHANT+</p>
      <h1>Game closed</h1>
      <p>This game has been closed by the host.</p>
    </section>
  );
}

