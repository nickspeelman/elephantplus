import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  currentDrawOddsPercent,
  GiftRows,
  giftsForPhase,
  PlayerRows,
} from "../src/ui/components";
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
    expect(markup).toContain('class="gift-shield" role="img" aria-label="Shielded until another player passes."');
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
