import { describe, expect, it } from "vite-plus/test";

import { generateReference, rolloverCapForCycleCredits } from "@/lib/eft";

/**
 * EFT reference format and credit rollover cap (spec story 25 and the
 * preserved EFT state machine). Collision retry is NOT part of this
 * function: it lives in the caller at src/routes/api/eft/request.ts, which
 * re-draws a reference up to five times against the unique index.
 */

const VALID_REFERENCE = /^VEK-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

describe("EFT payment reference generation", () => {
  it("always emits VEK- followed by six unambiguous characters", () => {
    const sample = Array.from({ length: 200 }, () => generateReference());
    for (const ref of sample) {
      expect(ref).toMatch(VALID_REFERENCE);
      expect(ref.slice(4)).not.toMatch(/[01IO]/);
    }
  });

  it("draws distinct references across calls so a collision can be retried", () => {
    const sample = new Set(Array.from({ length: 50 }, () => generateReference()));
    expect(sample.size).toBeGreaterThan(45);
  });
});

describe("EFT credit rollover cap", () => {
  it.each([
    ["tc_starter_monthly_v2", 5, 10],
    ["tc_pro_monthly_v2", 20, 40],
    ["tc_scale_monthly_v2", 50, 100],
    ["tc_credits_1_v2 (PAYG)", 1, 2],
    ["no subscription cycle", 0, 0],
  ] as const)("caps %s at %i credits", (_name, cycleCredits, expected) => {
    expect(rolloverCapForCycleCredits(cycleCredits)).toBe(expected);
  });

  it("grows with the cycle so a larger plan keeps proportionally more", () => {
    expect(rolloverCapForCycleCredits(20)).toBeGreaterThan(rolloverCapForCycleCredits(5));
    expect(rolloverCapForCycleCredits(50)).toBeGreaterThan(rolloverCapForCycleCredits(20));
  });
});
