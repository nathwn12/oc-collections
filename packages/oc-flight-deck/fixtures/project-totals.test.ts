import { describe, expect, test } from "bun:test";
import { createProjectTotals } from "../src/tui/project-totals.js";

// Direct literal coverage for the project spend roll-up. The fake context is
// the host seam the unit reads: session.get for the current session's project
// id and session.list for every session the host knows about. Expected
// totals below are hand-summed from the fixture rows.

interface FakeHost {
  readonly projectTotals: (sessionID: string) => { cost: number; count: number } | undefined;
  readonly listCalls: () => number;
}

function fakeHost(providers: {
  readonly get: (sessionID: string) => unknown;
  readonly list: () => unknown;
}): FakeHost {
  let calls = 0;
  const context = {
    data: {
      session: {
        get: (sessionID: string) => providers.get(sessionID),
        list: () => {
          calls += 1;
          return providers.list();
        },
      },
    },
  } as unknown as Parameters<typeof createProjectTotals>[0];
  return { projectTotals: createProjectTotals(context).projectTotals, listCalls: () => calls };
}

describe("projectTotals scoping", () => {
  test("sums only sessions in the current session project", () => {
    const { projectTotals } = fakeHost({
      get: () => ({ projectID: "proj_a" }),
      list: () => [
        { projectID: "proj_a", cost: 1.5 },
        { projectID: "proj_a", cost: 2.25 },
        { projectID: "proj_b", cost: 10 },
        { cost: 999 },
      ],
    });
    expect(projectTotals("ses_a")).toEqual({ cost: 3.75, count: 2 });
  });

  test("trims project ids on both sides before comparing", () => {
    const { projectTotals } = fakeHost({
      get: () => ({ projectID: "  proj_a  " }),
      list: () => [
        { projectID: "proj_a", cost: 1 },
        { projectID: " proj_a", cost: 2 },
        { projectID: "proj_b", cost: 4 },
      ],
    });
    expect(projectTotals("ses_a")).toEqual({ cost: 3, count: 2 });
  });

  test("falls back to the unfiltered list when the host reports no project id", () => {
    const sessions = [
      { projectID: "proj_a", cost: 5 },
      { projectID: "proj_b", cost: 7 },
      null,
    ];
    for (const current of [undefined, {}, { projectID: "" }, { projectID: "   " }, { projectID: 42 }]) {
      const { projectTotals } = fakeHost({ get: () => current, list: () => sessions });
      expect(projectTotals("ses_a")).toEqual({ cost: 12, count: 3 });
    }
  });
});

describe("projectTotals costs", () => {
  test("counts only finite non-negative costs but keeps every scoped row", () => {
    const { projectTotals } = fakeHost({
      get: () => ({ projectID: "proj_a" }),
      list: () => [
        { projectID: "proj_a", cost: -4 },
        { projectID: "proj_a", cost: Number.NaN },
        { projectID: "proj_a", cost: "9" },
        { projectID: "proj_a", cost: Number.POSITIVE_INFINITY },
        { projectID: "proj_a" },
        { projectID: "proj_a", cost: 2.5 },
      ],
    });
    expect(projectTotals("ses_a")).toEqual({ cost: 2.5, count: 6 });
  });

  test("reads an empty or absent session list as zero", () => {
    for (const list of [[], undefined, null]) {
      const { projectTotals } = fakeHost({ get: () => ({ projectID: "proj_a" }), list: () => list });
      expect(projectTotals("ses_a")).toEqual({ cost: 0, count: 0 });
    }
  });

  test("reads undefined when the host read throws", () => {
    const getThrows = fakeHost({
      get: () => {
        throw new Error("get failed");
      },
      list: () => [],
    });
    expect(getThrows.projectTotals("ses_a")).toBeUndefined();

    const listThrows = fakeHost({
      get: () => ({ projectID: "proj_a" }),
      list: () => {
        throw new Error("list failed");
      },
    });
    expect(listThrows.projectTotals("ses_a")).toBeUndefined();
  });
});

describe("projectTotals cache", () => {
  test("holds the walk for 5000ms per project, then recomputes at the boundary", () => {
    const savedNow = Date.now;
    let now = 100_000;
    Date.now = () => now;
    try {
      let rows: unknown[] = [{ projectID: "proj_a", cost: 1 }];
      const { projectTotals, listCalls } = fakeHost({
        get: () => ({ projectID: "proj_a" }),
        list: () => rows,
      });

      expect(projectTotals("ses_a")).toEqual({ cost: 1, count: 1 });
      expect(listCalls()).toBe(1);

      rows = [{ projectID: "proj_a", cost: 99 }];
      now += 4_999;
      expect(projectTotals("ses_a")).toEqual({ cost: 1, count: 1 });
      expect(listCalls()).toBe(1);

      // Exactly at the TTL the cached entry is stale (the hold is < 5000ms).
      now += 1;
      expect(projectTotals("ses_a")).toEqual({ cost: 99, count: 1 });
      expect(listCalls()).toBe(2);
    } finally {
      Date.now = savedNow;
    }
  });

  test("a different project id busts the cache immediately", () => {
    const savedNow = Date.now;
    Date.now = () => 100_000;
    try {
      let current: unknown = { projectID: "proj_a" };
      const { projectTotals, listCalls } = fakeHost({
        get: () => current,
        list: () => [
          { projectID: "proj_a", cost: 1 },
          { projectID: "proj_b", cost: 2 },
        ],
      });

      expect(projectTotals("ses_a")).toEqual({ cost: 1, count: 1 });
      current = { projectID: "proj_b" };
      expect(projectTotals("ses_b")).toEqual({ cost: 2, count: 1 });
      expect(listCalls()).toBe(2);
    } finally {
      Date.now = savedNow;
    }
  });
});
