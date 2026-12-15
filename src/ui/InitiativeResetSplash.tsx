import "./round-divider.css";

export type InitiativeResetStage = {
  kind: "initiative-reset";
  key: string;
  pass: number;
};

export function InitiativeResetSplash({ pass }: { pass: number }) {
  return (
    <section
      className="round-divider round-divider--presentation"
      aria-labelledby="initiative-reset-heading"
      aria-live="polite"
      aria-atomic="true"
      data-room-stage="initiative-reset"
    >
      <div className="round-divider__glow" aria-hidden="true" />
      <div className="round-divider__content">
        <p className="round-divider__kicker">Round 3 initiative</p>
        <h1 id="initiative-reset-heading">Pass {pass}</h1>
        <p className="round-divider__name">Everyone still trading can be drawn again.</p>
        <div className="round-divider__body">
          <div className="round-divider__message">
            <p>At the start of a new pass, unlocked ordinary gifts held by players gain lock odds.</p>
            <p>Most of the increase from a turn cools off when that turn ends.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
