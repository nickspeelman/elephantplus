import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  currentDrawOddsPercent,
  GiftRows,
  PlayerRows,
} from "../src/ui/components";
import { filterGifts, filterPlayers, giftsForPhase, PlayerStatusControl } from "../src/ui/DirectoryFilters";
import type { GiftView, PlayerView } from "../src/ui/model";

function gift(overrides: Partial<GiftView> = {}): GiftView {
  return {
    id: "g1",
    name: "Lamp",
    holderId: "p1",
    holderName: "Maya",
    holderKind: "player",
    state: "Available",
    isBox: false,
    ...overrides,
  };
}

function player(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    id: "p1",
    name: "Maya",
    pronouns: "she/her",
    status: "trading",
    decidingNow: false,
    scheduledNow: false,
    poolFavorite: false,
    tiedPoolFavorite: false,
    ...overrides,
  };
}

function markupFor(element: ReactNode): string {
  return renderToStaticMarkup(element);
}

function textFor(markup: string): string {
  return markup.replace(/<[^>]+>/g, "");
}

describe("shared directory odds", () => {
  it("hides Mystery Boxes before Round 3 and keeps Always unlocked available", () => {
    const ordinary = gift();
    const box = gift({ id: "box-red", name: "Mystery Box Red", state: "Always unlocked", isBox: true });

    expect(giftsForPhase([ordinary, box], "round2")).toEqual([ordinary]);
    expect(giftsForPhase([ordinary, box], "round3")).toEqual([ordinary, box]);

    const markup = markupFor(createElement(GiftRows, { gifts: [box], phase: "round3" }));
    expect(markup).toContain("status-chip--available\">Available</span>");
    expect(textFor(markup)).toContain("Always unlocked");
  });

  it("filters opening gifts by what can be opened and later gifts by their shown availability", () => {
    const lamp = gift();
    const wrapped = gift({ id: "wrapped", holderId: undefined, holderKind: "wrapped", state: "Wrapped" });
    const shielded = gift({ id: "shielded", state: "Shielded" });
    const locked = gift({ id: "locked", state: "Locked" });
    const notLegal = gift({ id: "own", unavailableReason: "The acting player already holds this gift." });
    const box = gift({ id: "box", state: "Always unlocked", isBox: true });

    expect(filterGifts([lamp, wrapped, box], "opening", "available")).toEqual([wrapped]);
    expect(filterGifts([lamp, wrapped, box], "opening", "unavailable")).toEqual([lamp]);
    expect(filterGifts([lamp, shielded, box], "round2", "unavailable")).toEqual([shielded]);
    expect(filterGifts([lamp, locked, notLegal, box], "round3", "available")).toEqual([lamp, box]);
    expect(filterGifts([lamp, locked, notLegal, box], "round3", "unavailable")).toEqual([locked, notLegal]);
  });

  it("filters players in Round 3 by trading status with drawn players still trading", () => {
    const awaiting = player({ id: "awaiting", drawStatus: "awaiting-draw" });
    const drawn = player({ id: "drawn", drawStatus: "already-drawn-this-pass" });
    const locked = player({ id: "locked", status: "locked", drawStatus: "out-of-draw" });
    const roster = [awaiting, drawn, locked];

    expect(filterPlayers(roster, "round2", "locked")).toEqual(roster);
    expect(filterPlayers(roster, "round3", "trading")).toEqual([awaiting, drawn]);
    expect(filterPlayers(roster, "round3", "locked")).toEqual([locked]);
    expect(filterPlayers(roster, "round3", "both")).toEqual(roster);
    const control = { value: "both" as const, onChange: () => {} };
    expect(markupFor(createElement(PlayerStatusControl, { ...control, phase: "round2" }))).toBe("");
    expect(markupFor(createElement(PlayerStatusControl, { ...control, phase: "round3" }))).toContain("Still trading");
  });

  it("greys a locked player without removing their gift link or draw status", () => {
    const locked = player({ status: "locked", giftId: "g1", giftName: "Lamp", drawStatus: "out-of-draw" });
    const trading = player({ id: "p2", name: "Lee", drawStatus: "awaiting-draw", drawWeight: 1 });
    const markup = markupFor(createElement(PlayerRows, {
      players: [locked, trading],
      heldGifts: [gift({ state: "Locked" })],
      phase: "round3",
      ownPlayerId: locked.id,
      onGiftSelect: () => {},
    }));

    expect(markup).toContain('class="player-row is-you is-locked"');
    expect(markup).toContain('class="player-row"');
    expect(markup).toContain('<button class="row-link" type="button">Lamp</button>');
    expect(textFor(markup)).toContain("Locked · out of the draw");
    expect(textFor(markup)).toContain("Awaiting draw");
  });

  it("renders authoritative defensive and conditional take odds compactly", () => {
    const markup = markupFor(createElement(GiftRows, { gifts: [gift({
      lockOdds: 4.7,
      defensiveLockOdds: 4.7,
      takeLockOdds: 0,
    })], phase: "round3" }));

    const text = textFor(markup);
    expect(text).toContain("4.7% Defensive Lock");
    expect(text).toContain("0.0% Take Lock");
    expect(markup).toContain('class="info-button" type="button" aria-label="Explain lock odds for Lamp"');
  });

  it("labels a general value Lock Odds and does not repeat a committed offer probability", () => {
    const general = markupFor(createElement(GiftRows, { gifts: [gift({ lockOdds: 4.7 })], phase: "round3" }));
    expect(textFor(general)).toContain("4.7% Lock Odds");
    expect(textFor(general)).not.toContain("Defensive Lock");

    const offered = markupFor(createElement(GiftRows, { gifts: [gift({
      defensiveOfferPending: true,
      defensiveLockOdds: 4.7,
      takeLockOdds: 0,
    })], phase: "round3" }));
    expect(textFor(offered).toLowerCase()).toContain("defensive lock offered");
    expect(textFor(offered)).not.toContain("4.7%");
    expect(textFor(offered)).toContain("0.0% Take Lock");
  });

  it("shows base and take lock odds for a host gift without a defensive roll", () => {
    const markup = markupFor(createElement(GiftRows, {
      gifts: [gift({ holderId: undefined, holderName: "Host", holderKind: "host", lockOdds: 100, takeLockOdds: 100 })],
      phase: "round3",
      selectable: true,
    }));
    expect(textFor(markup)).toContain("100.0% Base Lock Odds");
    expect(textFor(markup)).toContain("100.0% Take Lock");
    expect(textFor(markup)).not.toContain("Defensive Lock");
  });

  it("keeps selectable target info outside the target button", () => {
    const markup = markupFor(createElement(GiftRows, {
      gifts: [gift({ defensiveLockOdds: 4.7, takeLockOdds: 0 })],
      phase: "round3",
      selectable: true,
    }));
    const targetStart = markup.indexOf("gift-row--button");
    const targetClose = markup.indexOf("</button>", targetStart);
    const infoStart = markup.indexOf('class="info-button"');
    expect(targetStart).toBeGreaterThan(-1);
    expect(infoStart).toBeGreaterThan(-1);
    expect(infoStart).toBeLessThan(targetStart);
    expect(targetClose).toBeGreaterThan(targetStart);
  });

  it("uses an accessible shield icon without repeating its reason as a default line", () => {
    const markup = markupFor(createElement(GiftRows, {
      gifts: [gift({ state: "Shielded", unavailableReason: "Already held by the decision-maker." })],
      phase: "round2",
    }));
    expect(markup).toContain("status-chip--unavailable\">Unavailable</span>");
    expect(markup).toContain('class="gift-shield" role="img" aria-label="Shielded until someone chooses to pass or Round 2 ends."');
    expect(markup).not.toContain('class="unavailable"');
  });

  it("computes draw odds from the full eligible roster even when one row is displayed", () => {
    const maya = player({ drawStatus: "awaiting-draw", drawWeight: 2, drawRank: 1 });
    const lee = player({ id: "p2", name: "Lee", pronouns: "they/them", drawStatus: "awaiting-draw", drawWeight: 1, drawRank: 2 });
    const jo = player({ id: "p3", name: "Jo", pronouns: "he/him", drawStatus: "already-drawn-this-pass", drawWeight: 9 });
    const roster = [maya, lee, jo];

    expect(currentDrawOddsPercent(maya, roster)).toBeCloseTo(66.6666667);
    const markup = markupFor(createElement(PlayerRows, { players: [maya], drawRoster: roster, phase: "round3" }));
    expect(textFor(markup)).toContain("66.7% Draw Odds");
    expect(textFor(markup)).toContain("Awaiting draw");
    expect(textFor(markup)).not.toContain("2.00× Weight");

    const hostMarkup = markupFor(createElement(PlayerRows, {
      players: [maya],
      drawRoster: roster,
      phase: "round3",
      showDrawWeight: true,
    }));
    expect(textFor(hostMarkup)).toContain("2.00× Weight");
  });
});
