import { describe, expect, test } from "bun:test";
import { guardToken } from "../src/tui/guard-tokens.js";

// Direct literal coverage for the guard row token. Every expected string is
// hand-derived from the documented contract: a section is usable only with a
// strict boolean "available", any usable unavailable section reads
// "unknown", otherwise breaches beat orphans beat findings beat "ok", and
// counts are floored non-negative numbers or array lengths.

const NO_DATA: ReadonlyArray<readonly [string, unknown]> = [
  ["undefined", undefined],
  ["null", null],
  ["a number", 42],
  ["a string", "guard"],
  ["an array at the top", []],
  ["an empty object", {}],
  ["a section with no available flag", { airworthiness: {} }],
  ["a non-boolean available flag", { airworthiness: { available: "yes" } }],
  ["a truthy numeric available flag", { airworthiness: { available: 1 } }],
  ["a null section", { warden: null }],
  ["an undefined available flag", { flightPlan: { available: undefined } }],
  ["an array section", { airworthiness: [{ available: true }] }],
];

describe("guardToken with no usable data", () => {
  test("returns undefined so the row renders its placeholder", () => {
    for (const [name, value] of NO_DATA) {
      expect(guardToken(value), name).toBeUndefined();
    }
  });

  test("returns undefined when a getter throws instead of propagating", () => {
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "airworthiness", {
      get() {
        throw new Error("hostile getter");
      },
    });
    expect(guardToken(hostile)).toBeUndefined();
  });
});

describe("guardToken unavailable sections", () => {
  const CASES: ReadonlyArray<readonly [string, unknown]> = [
    ["airworthiness unavailable", { airworthiness: { available: false } }],
    ["warden unavailable despite breaches", { warden: { available: false, breaches: 9 } }],
    [
      "flightPlan unavailable beats findings elsewhere",
      { flightPlan: { available: false }, airworthiness: { available: true, findings: 5 } },
    ],
    [
      "one unavailable section among available ones",
      {
        airworthiness: { available: false },
        warden: { available: true, breaches: 3 },
        flightPlan: { available: true },
      },
    ],
  ];

  test("reads unknown and never a false ok", () => {
    for (const [name, value] of CASES) {
      expect(guardToken(value), name).toBe("unknown");
    }
  });
});

describe("guardToken precedence", () => {
  const CASES: ReadonlyArray<readonly [unknown, string]> = [
    [{ flightPlan: { available: true } }, "ok"],
    [
      {
        airworthiness: { available: true, findings: 0 },
        warden: { available: true, breaches: 0, orphans: 0 },
        flightPlan: { available: true },
      },
      "ok",
    ],
    [{ airworthiness: { available: true, findings: 1 } }, "1 finding"],
    [{ warden: { available: true, orphans: 4 } }, "4 orphan"],
    [{ warden: { available: true, breaches: 2 } }, "2 breach"],
    // Breaches beat orphans beat findings when all three are positive.
    [
      {
        airworthiness: { available: true, findings: 9 },
        warden: { available: true, breaches: 1, orphans: 8 },
      },
      "1 breach",
    ],
    [
      {
        airworthiness: { available: true, findings: 9 },
        warden: { available: true, breaches: 0, orphans: 8 },
      },
      "8 orphan",
    ],
    // The token never pluralises: one and many read the same noun.
    [{ warden: { available: true, breaches: 1 } }, "1 breach"],
  ];

  test("worst signal wins, otherwise ok", () => {
    for (const [value, expected] of CASES) {
      expect(guardToken(value)).toBe(expected);
    }
  });
});

describe("guardToken counts", () => {
  const CASES: ReadonlyArray<readonly [unknown, string]> = [
    // Fractional counts floor.
    [{ warden: { available: true, breaches: 2.7 } }, "2 breach"],
    // Arrays count by length.
    [{ warden: { available: true, breaches: ["a", "b", "c"] } }, "3 breach"],
    [{ warden: { available: true, orphans: ["a", "b"] } }, "2 orphan"],
    [{ airworthiness: { available: true, findings: ["a", "b", "c"] } }, "3 finding"],
    // Format boundaries: 999 stays plain, 1000 rolls to k, 999500 rolls to M.
    [{ warden: { available: true, breaches: 999 } }, "999 breach"],
    [{ warden: { available: true, breaches: 1000 } }, "1k breach"],
    [{ warden: { available: true, breaches: 999_500 } }, "1M breach"],
    // Garbage counts drop to zero and fall through to the next signal.
    [{ warden: { available: true, breaches: -3, orphans: 0 }, airworthiness: { available: true, findings: 0 } }, "ok"],
    [
      { warden: { available: true, breaches: "3" }, airworthiness: { available: true, findings: 2 } },
      "2 finding",
    ],
    [{ warden: { available: true, breaches: Number.NaN, orphans: 1 } }, "1 orphan"],
    [{ warden: { available: true, breaches: Number.POSITIVE_INFINITY, orphans: 0 } }, "ok"],
    // findings falls back to counts only when findings is not a usable count.
    [{ airworthiness: { available: true, counts: ["a", "b"] } }, "2 finding"],
    [{ airworthiness: { available: true, findings: "x", counts: 7 } }, "7 finding"],
    [{ airworthiness: { available: true, findings: -2, counts: 5 } }, "5 finding"],
    // A usable zero findings wins over counts: the first defined count decides.
    [{ airworthiness: { available: true, findings: 0, counts: 7 } }, "ok"],
  ];

  test("coerces numbers and arrays, drops garbage, formats large counts", () => {
    for (const [value, expected] of CASES) {
      expect(guardToken(value)).toBe(expected);
    }
  });

  test("ignores counts on sections that are not usable", () => {
    // Warden has no available flag, so its breaches do not count.
    expect(
      guardToken({
        warden: { breaches: 9 },
        airworthiness: { available: true, findings: 2 },
      }),
    ).toBe("2 finding");
    expect(
      guardToken({
        warden: { available: "yes", breaches: 9 },
        airworthiness: { available: true, findings: 0 },
      }),
    ).toBe("ok");
  });
});
