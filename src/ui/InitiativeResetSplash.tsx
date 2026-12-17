import "./round-divider.css";

export type InitiativeResetStage = {
  kind: "initiative-reset";
  key: string;
  pass: number;
};

export function InitiativeResetSplash({ pass }: { pass: number }) {
  return (
    <section
      className="round-divider round-divider--presentation round-divider--initiative"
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
        <div className="round-divider__body round-divider__pass-notes">
          <p><strong>Base lock odds rise.</strong> Unlocked ordinary gifts, including those on the host table, start the new pass with higher odds.</p>
          <p><strong>The base is the floor.</strong> Most odds gained in a swap chain cool off when that turn ends.</p>
          <p><strong>Host trade on the last turn?</strong> Unlocked gifts keep their full gains, then get the pass boost.</p>
        </div>
      </div>
    </section>
  );
}
