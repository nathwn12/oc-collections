import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, resolveConfig } from "../src/tui/config.js";
import { parseJsonc } from "../src/tui/file-config.js";
import { STAT_FIELDS } from "../src/tui/stats.js";
import flightDeck from "../src/tui/index.js";
import hostPlugin from "../src/index.js";
import { footerLine, sidebarLines } from "../src/tui/presentation.js";

const root = join(import.meta.dir, "..");
const created: string[] = [];
let savedXdg: string | undefined;

beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME;
  const xdg = mkdtempSync(join(tmpdir(), "flight-deck-xdg-"));
  created.push(xdg);
  process.env.XDG_CONFIG_HOME = xdg;
});

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  savedXdg = undefined;
  while (created.length > 0) {
    const directory = created.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

function stubContext(options: Record<string, unknown> = {}) {
  const slots: { readonly path: string; readonly placement: string; readonly release: () => void }[] = [];
  const memoryCalls: string[] = [];
  const totalsDirectory = mkdtempSync(join(tmpdir(), "flight-deck-scaffold-totals-"));
  created.push(totalsDirectory);
  const mergedOptions = { lifetimeTotalsPath: join(totalsDirectory, "totals.json"), ...options };
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-scaffold-"));
  created.push(directory);
  const context = {
    options: mergedOptions,
    location: { directory },
    theme: { text: { default: "#ffffff", subdued: "#888888" } },
    data: {
      location: { default: () => ({ directory }), vcs: { info: () => undefined }, model: { list: () => [] } },
      session: {
        get: () => undefined,
        list: () => [],
        status: () => undefined,
        family: () => [],
        message: { list: () => [] },
        permission: { list: () => [] },
      },
      shell: { list: () => [] },
    },
    storage: {
      memory: (key: string, options: { initial: { frame: number } }) => {
        memoryCalls.push(key);
        const state = { frame: options.initial.frame };
        return [state, (mutation: (draft: { frame: number }) => void) => mutation(state)];
      },
    },
    ui: {
      slot: (claim: { append?: string; prepend?: string }) => {
        const release = () => {
          const index = slots.findIndex((slot) => slot.release === release);
          if (index >= 0) slots.splice(index, 1);
        };
        const placement = claim.prepend !== undefined ? "prepend" : "append";
        slots.push({ path: claim.append ?? claim.prepend ?? "unknown", placement, release });
        return release;
      },
      toast: { show: () => {} },
    },
  } as unknown as Parameters<typeof flightDeck.setup>[0];
  return { context, slots, memoryCalls };
}

describe("flight deck plugin", () => {
  test("install contract: optional peers stay optional, no runtime host copies, dev pin exact", async () => {
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    for (const peer of ["@opencode/plugin", "@opentui/core", "@opentui/solid", "solid-js"]) {
      expect(packageJson.peerDependenciesMeta?.[peer]?.optional, peer).toBe(true);
    }
    const dependencies = packageJson.dependencies ?? {};
    for (const hostModule of ["@opencode/plugin", "@opentui/core", "@opentui/solid", "jsonc-parser"]) {
      expect(dependencies[hostModule], hostModule).toBeUndefined();
    }
    expect(packageJson.devDependencies?.["@opencode/plugin"]).toBe("2.4.6");
  });

  test("ships a live readout with no orchestration surface", async () => {
    const rootEntry = Bun.resolveSync("oc-flight-deck", root);
    const tuiEntry = Bun.resolveSync("oc-flight-deck/tui", root);
    expect(rootEntry).toBe(join(root, "dist", "index.js"));
    expect(tuiEntry).toBe(join(root, "dist", "tui", "index.js"));
    expect(existsSync(rootEntry)).toBe(true);
    expect(existsSync(tuiEntry)).toBe(true);
    const host = (await import(pathToFileURL(rootEntry).href)) as { default: { id: string } };
    expect(host.default.id).toBe("oc-flight-deck.host");
    expect(() => Bun.resolveSync("oc-flight-deck/nope", root)).toThrow();

    expect(existsSync(join(root, "opencode.jsonc"))).toBe(false);
    expect(existsSync(join(root, "flight-deck.example.jsonc"))).toBe(true);

    for (const gone of ["src/server", "src/core", "src/config", "ocfd.example.jsonc", "ocfd.schema.json"]) {
      expect(existsSync(join(root, ...gone.split("/")))).toBe(false);
    }

    const readme = await readFile(join(root, "README.md"), "utf8");
    const guide = await readFile(join(root, "docs", "GUIDE.md"), "utf8");
    expect(readme).toMatch(/"plugins"\s*:\s*\[\s*"oc-flight-deck(@[^"]*)?"\s*\]/);
    expect(readme).toMatch(/\brestart\b/i);
    expect(readme).toContain("https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md");
    expect(guide).toContain("flight-deck.jsonc");
    expect(guide).toContain("~/.config/opencode/flight-deck.jsonc");
    expect(guide).toContain("https://opencode.ai/v2/docs/build/plugins/cli");
    const install = await readFile(join(root, "INSTALL.md"), "utf8");
    expect(install).toContain("One route: the npm registry");
    expect(install).not.toContain("local clone");
    expect(install).not.toContain("git+");
    expect(readme).not.toContain("Q:\\");
    expect(readme).not.toContain("Q:/");
    const guideConfig = guide.slice(guide.indexOf("## Configure it"));
    for (const field of STAT_FIELDS) {
      expect(guideConfig).toMatch(new RegExp("^(\\| `" + field + "` \\||- \\*\\*`" + field + "`\\*\\*)", "m"));
    }
    expect(guideConfig).toContain("| `session` |");
    for (const key of [
      "refresh", "sidebar.enabled", "sidebar.rows", "sidebar.lines",
      "sidebar.footer.lines", "sidebar.footer.go", "sidebar.persist", "sidebar.placeholder",
      "sidebar.maxLines", "sidebar.tps.scope", "sidebar.tps.display", "footer.enabled",
      "footer.text", "caution.enabled", "caution.toolWatchSeconds", "caution.toolCautionSeconds",
      "caution.turnWatchSeconds", "caution.turnCautionSeconds", "caution.repeatThreshold",
      "caution.exemptTools", "caution.toast", "notifications.enabled", "notifications.config",
      "notifications.copy", "notifications.caution", "layout.labelWidth", "layout.barWidth",
      "layout.sparkWidth", "layout.labels", "format.duration", "glyphs.watch", "glyphs.caution",
      "glyphs.clear", "glyphs.paused", "style.lines", "style.rows",
    ]) {
      expect(guideConfig).toContain("**`" + key + "`**");
    }

    const example = await readFile(join(root, "flight-deck.example.jsonc"), "utf8");
    const exampleResolution = resolveConfig(parseJsonc(example));
    expect(exampleResolution.issues).toEqual([]);
    expect(exampleResolution.config).toEqual(DEFAULT_CONFIG);
    expect(Object.keys(parseJsonc(example) as Record<string, unknown>).sort()).toEqual([
      "$schema",
      "caution",
      "footer",
      "format",
      "glyphs",
      "layout",
      "notifications",
      "refresh",
      "sidebar",
      "style",
    ]);
    for (const field of STAT_FIELDS) {
      expect(example).toContain(field);
    }

    const source = await readFile(join(root, "src", "tui", "index.tsx"), "utf8");
    expect(source).toContain("context.theme");
    expect(source).not.toMatch(/client\.rpc|context\.keymap|context\.storage|fetch\(/);
    const tickerSource = await readFile(join(root, "src", "tui", "ticker.ts"), "utf8");
    expect(tickerSource).not.toMatch(/storage\.store|fetch\(|writeFile|readFile/);

    const framed = sidebarLines(DEFAULT_CONFIG, {
      agent: "orchestrator",
      model: { id: "gpt-5" },
      cost: 0.25,
      tokens: { input: 1200, output: 340 },
    });
    expect(framed[0]).toContain("status");
    expect(DEFAULT_CONFIG.sidebar.footer.lines).toEqual([]);
    expect(framed).toContain("agent     orchestrator");
    expect(framed).toContain("model     gpt-5");
    expect(framed).not.toContain("branch");
    expect(framed).toContain("spend     $0.250");
    expect(framed).toContain("tokens    1k in · 340 out");
    expect(footerLine(DEFAULT_CONFIG)).toBeUndefined();
    expect(sidebarLines(DEFAULT_CONFIG)).not.toContain("visual rail");

    expect(hostPlugin.id).toBe("oc-flight-deck.host");
    const hostSource = await readFile(join(root, "src", "index.ts"), "utf8");
    expect(hostSource).not.toMatch(/ctx\.(rpc|tool|event|storage)|session\.hook/);
  });

  test("registers the sidebar slot by default and removes it on cleanup", async () => {
    const { context, slots } = stubContext();
    expect(flightDeck.id).toBe("oc-flight-deck");
    const cleanup = await flightDeck.setup(context);
    expect(cleanup).toBeTypeOf("function");
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content"]);
    await cleanup?.();
    expect(slots).toEqual([]);
    expect(() => cleanup?.()).not.toThrow();
    expect(slots).toEqual([]);
  });

  test("registers only the sidebar slot when the footer list is empty", async () => {
    const { context, slots } = stubContext({ sidebar: { footer: { lines: [] } } });
    const cleanup = await flightDeck.setup(context);
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content"]);
    await cleanup?.();
  });

  test("claims the footer slot for the Go panel alone, with no fixed lines", async () => {
    const savedKey = process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENCODE_GO_API_KEY;
    try {
      const { context, slots, memoryCalls } = stubContext({ sidebar: { footer: { go: true } } });
      const cleanup = await flightDeck.setup(context);
      expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content", "sidebar.footer"]);
      expect(slots.find((slot) => slot.path === "sidebar.footer")?.placement).toBe("prepend");
      expect(memoryCalls.filter((key) => key === "flight-deck.go")).toHaveLength(1);
      await cleanup?.();
    } finally {
      if (savedKey !== undefined) process.env.OPENCODE_GO_API_KEY = savedKey;
    }
  });

  test("claims the footer slot for the Go panel look object as well", async () => {
    const savedKey = process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENCODE_GO_API_KEY;
    try {
      const { context, slots, memoryCalls } = stubContext({
        sidebar: { footer: { go: { header: true, barWidth: 10, sweep: true } } },
      });
      const cleanup = await flightDeck.setup(context);
      expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content", "sidebar.footer"]);
      expect(memoryCalls.filter((key) => key === "flight-deck.go")).toHaveLength(1);
      await cleanup?.();
    } finally {
      if (savedKey !== undefined) process.env.OPENCODE_GO_API_KEY = savedKey;
    }
  });

  test("registers both sidebar slots when the branding pair is opted in", async () => {
    const { context, slots } = stubContext({
      sidebar: { footer: { lines: ["▸ FLIGHT DECK", "─────────────────"] } },
    });
    const cleanup = await flightDeck.setup(context);
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content", "sidebar.footer"]);
    await cleanup?.();
  });

  test("claims the prompt footer as well, once configured", async () => {
    const { context, slots } = stubContext({ footer: { text: "Flight Deck" } });
    const cleanup = await flightDeck.setup(context);
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content", "prompt.footer.status"]);
    await cleanup?.();
  });

  test("starts the host ticker through the wiring, and skips it when told to", async () => {
    const on = stubContext();
    const cleanup = await flightDeck.setup(on.context);
    expect(on.memoryCalls).toEqual(["flight-deck.frame"]);
    await cleanup?.();

    const off = stubContext({ refresh: 0 });
    const offCleanup = await flightDeck.setup(off.context);
    expect(off.memoryCalls).toEqual([]);
    await offCleanup?.();
  });

  test("never starts a ticker when nothing on the rail animates", async () => {
    const statics = stubContext({ sidebar: { rows: ["agent", "model"] } });
    const cleanup = await flightDeck.setup(statics.context);
    expect(statics.memoryCalls).toEqual([]);
    await cleanup?.();
  });
});
