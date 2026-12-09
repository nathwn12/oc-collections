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
  // `setup()` reads one global config file, so every test points the lookup at
  // an empty throwaway directory: the real machine config can never leak in.
  savedXdg = process.env.XDG_CONFIG_HOME;
  const xdg = mkdtempSync(join(tmpdir(), "flight-deck-xdg-"));
  created.push(xdg);
  process.env.XDG_CONFIG_HOME = xdg;
});

afterEach(() => {
  // An unset variable must go back to being unset, never the string "undefined".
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
  // Keep the lifetime ledger off the machine's real data path.
  const totalsDirectory = mkdtempSync(join(tmpdir(), "flight-deck-scaffold-totals-"));
  created.push(totalsDirectory);
  const mergedOptions = { lifetimeTotalsPath: join(totalsDirectory, "totals.json"), ...options };
  // A workspace for `location.directory`; config isolation comes from the
  // `$XDG_CONFIG_HOME` the enclosing `beforeEach` points at a throwaway dir.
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
      // Session-scoped shells keep the spinner turning while a command runs.
      shell: { list: () => [] },
    },
    // The animation tick lives in the host's memory store, so the stub provides
    // one the way a real host does: a readable frame plus a mutation that lands
    // on that same object. Calls are recorded so the wiring can be asserted
    // behaviourally instead of by grepping the source for a function name.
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
        // `prepend` is first inside the target's boundary, `append` last: the
        // footer claim prepends so the panel sits above the host's `~` row.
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
  // Characterization, not behavior: for an npm-shipped plugin the manifest IS
  // the install-time behavior. Optional peers mean the host provides
  // @opencode/plugin and @opentui/* at load time; a runtime copy in
  // "dependencies" makes npm install a second copy the host refuses or
  // shadows, and the exact dev pin keeps the local build on the one SDK it
  // builds against. Flipping any value below must turn this test red.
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
    expect(packageJson.devDependencies?.["@opencode/plugin"]).toBe("2.4.2");
  });

  test("ships a live readout with no orchestration surface", async () => {
    // The exports surface is proven through the runtime resolver, not by
    // reading package.json text back: both shipped entries resolve to the
    // compiled files, the root entry loads and reports the host id, and a
    // subpath outside the surface does not resolve. The TUI entry is resolved
    // but not loaded: outside the host its opentui runtime-module imports
    // cannot load, which is the host side of the contract, not this package.
    const rootEntry = Bun.resolveSync("oc-flight-deck", root);
    const tuiEntry = Bun.resolveSync("oc-flight-deck/tui", root);
    expect(rootEntry).toBe(join(root, "dist", "index.js"));
    expect(tuiEntry).toBe(join(root, "dist", "tui", "index.js"));
    expect(existsSync(rootEntry)).toBe(true);
    expect(existsSync(tuiEntry)).toBe(true);
    const host = (await import(pathToFileURL(rootEntry).href)) as { default: { id: string } };
    expect(host.default.id).toBe("oc-flight-deck.host");
    expect(() => Bun.resolveSync("oc-flight-deck/nope", root)).toThrow();

    // There is deliberately no repo-local opencode.jsonc.
    //
    // A committed `"plugins": ["."]` makes the repo declare the plugin while it
    // may also be installed globally, which registers the same plugin id twice
    // and shows one of them as failed in the host's plugin list. Loading from
    // source is a per-developer choice, documented in the README's Development
    // section, not a property of the repo.
    expect(existsSync(join(root, "opencode.jsonc"))).toBe(false);
    expect(existsSync(join(root, "flight-deck.example.jsonc"))).toBe(true);

    // Server/core/config orchestration surfaces are gone, including the
    // config example and schema that only served coordination.
    for (const gone of ["src/server", "src/core", "src/config", "ocfd.example.jsonc", "ocfd.schema.json"]) {
      expect(existsSync(join(root, ...gone.split("/")))).toBe(false);
    }

    // The public README installs the plugin and never leaks a specific
    // development machine. Headings are the README's own business, so these
    // assert the substance a reader acts on: the plugin entry, the restart, and
    // the absolute link to the full document. The config reference itself moved
    // to docs/GUIDE.md when the README became npm's front door, so it is read
    // there as its own file: the one config file's real path (including the XDG
    // variant) and the official API link. The example file carries the longer
    // header.
    const readme = await readFile(join(root, "README.md"), "utf8");
    const guide = await readFile(join(root, "docs", "GUIDE.md"), "utf8");
    expect(readme).toMatch(/"plugins"\s*:\s*\[\s*"oc-flight-deck(@[^"]*)?"\s*\]/);
    expect(readme).toMatch(/\brestart\b/i);
    // A front door that stops pointing at the guide strands the reference.
    expect(readme).toContain("https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md");
    expect(guide).toContain("flight-deck.jsonc");
    expect(guide).toContain("~/.config/opencode/flight-deck.jsonc");
    expect(guide).toContain("https://opencode.ai/v2/docs/build/plugins/cli");
    // npm is the only install route: INSTALL.md documents the registry entry
    // and no longer offers git or local-clone routes. The README keeps only
    // the front door — per-tool tours and local routes stay out of READMEs by
    // README-STANDARD.md §5 and the Tier A skeleton.
    const install = await readFile(join(root, "INSTALL.md"), "utf8");
    expect(install).toContain("One route: the npm registry");
    expect(install).not.toContain("local clone");
    expect(install).not.toContain("git+");
    expect(readme).not.toContain("Q:\\");
    expect(readme).not.toContain("Q:/");
    // The guide is the only guide to the config now: a row or a section that
    // vanishes from it is reader-visible loss, not a doc nit. Pin the section
    // itself, in the file that now carries it: a key that drifts out of
    // `## Configure it` still fails, exactly as it did when the slice came from
    // the README.
    const guideConfig = guide.slice(guide.indexOf("## Configure it"));
    // Every row is documented in the guide, as a table row or a definition bullet.
    for (const field of STAT_FIELDS) {
      expect(guideConfig).toMatch(new RegExp("^(\\| `" + field + "` \\||- \\*\\*`" + field + "`\\*\\*)", "m"));
    }
    expect(guideConfig).toContain("| `session` |");
    // Every top-level setting is named with its backticked key and default.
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

    // The shipped example config must parse and still describe the real
    // defaults, so the documentation cannot silently drift from the code.
    const example = await readFile(join(root, "flight-deck.example.jsonc"), "utf8");
    const exampleResolution = resolveConfig(parseJsonc(example));
    expect(exampleResolution.issues).toEqual([]);
    expect(exampleResolution.config).toEqual(DEFAULT_CONFIG);
    // Every knob must be reachable from the file, not just from the host.
    // `$schema` is not a setting: it is how an editor or an AI finds the
    // authoritative list of the ones that are.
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
    // Every row the code can render has to stay named in the example's
    // commented catalogue. A summary that lists only the default rows is
    // exactly how `spark`, `reasoning`, `turns`, `total`, and `guard` vanished
    // from the docs before while this guard stayed green — and the README no
    // longer carries the tour (README-STANDARD.md §5), so the example is
    // where the guarantee lives.
    for (const field of STAT_FIELDS) {
      expect(example).toContain(field);
    }

    // The TUI boundary, by disposition - no substring mirrors of behavior:
    // Deleted as already covered by behavior tests: "@opencode/plugin/tui"
    // (this file imports the module and asserts flightDeck.id below),
    // "context.ui.slot" (the slot tests below record claims through the stub),
    // the exact resolveConfig(mergeOptions(...)) call and "loadConfigFile()"
    // (file-config.test.ts behavior, plus the example resolution above),
    // "context.data.session.get" (render.test.ts renders live rows through its
    // stub get), and the ticker positives setInterval/clearInterval/
    // storage.memory (ticker.test.ts through the startTicker seam).
    // Host contract (characterization): "context.theme" is the host theme API
    // path index.tsx reads; theme colors are invisible to char-frame tests, so
    // the minimal token is pinned here.
    // Host boundary (characterization): no RPC/keymap/durable-storage/network
    // tokens in the TUI entry - those surfaces do not exist on the host TUI
    // context and bundling a call into one breaks host loading. Whole-module
    // absence is the contract, so no finite behavior exercise substitutes.
    // Dropped tokens: "server/"/"config/" paths (module load in this file and
    // the gone-surface asserts above cover the path boundary) and generic
    // ".set(" / ".remove(" (local Map/Set calls are not host writes; the real
    // write surface, context.storage, is kept above).
    const source = await readFile(join(root, "src", "tui", "index.tsx"), "utf8");
    expect(source).toContain("context.theme");
    expect(source).not.toMatch(/client\.rpc|context\.keymap|context\.storage|fetch\(/);
    // Ticker positives deleted (ticker.test.ts covers startTicker behavior);
    // its negative boundary stays characterization, narrowed by dropping the
    // over-broad `client.` token: ephemeral in-process state only, never the
    // durable store, never a request, never a file.
    const tickerSource = await readFile(join(root, "src", "tui", "ticker.ts"), "utf8");
    expect(tickerSource).not.toMatch(/storage\.store|fetch\(|writeFile|readFile/);

    // Every default row is live host state, not text we invented.
    const framed = sidebarLines(DEFAULT_CONFIG, {
      agent: "orchestrator",
      model: { id: "gpt-5" },
      cost: 0.25,
      tokens: { input: 1200, output: 340 },
    });
    expect(framed[0]).toContain("status");
    // The branding pair is a documented opt-in; the default footer is empty.
    expect(DEFAULT_CONFIG.sidebar.footer.lines).toEqual([]);
    expect(framed).toContain("agent     orchestrator");
    expect(framed).toContain("model     gpt-5");
    // `branch` is off the default rail now: a VCS call is opt-in.
    expect(framed).not.toContain("branch");
    expect(framed).toContain("spend     $0.250");
    expect(framed).toContain("tokens    1k in · 340 out");
    // The prompt footer is opt-in; the sidebar already carries the data.
    expect(footerLine(DEFAULT_CONFIG)).toBeUndefined();
    expect(sidebarLines(DEFAULT_CONFIG)).not.toContain("visual rail");

    // Host entry, behavior: the exported plugin object carries the wiring id
    // the host registers it under - imported and asserted, not grepped.
    expect(hostPlugin.id).toBe("oc-flight-deck.host");
    // Inert entry (characterization): no orchestration tokens on the host
    // context. Whole-module absence is the contract (see boundary note above).
    const hostSource = await readFile(join(root, "src", "index.ts"), "utf8");
    expect(hostSource).not.toMatch(/ctx\.(rpc|tool|event|storage)|session\.hook/);
  });

  test("registers the sidebar slot by default and removes it on cleanup", async () => {
    const { context, slots } = stubContext();
    expect(flightDeck.id).toBe("oc-flight-deck");
    const cleanup = await flightDeck.setup(context);
    expect(cleanup).toBeTypeOf("function");
    // The empty footer default registers no footer slot, and the prompt footer
    // is opt-in: a default setup claims only the sidebar itself.
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content"]);
    await cleanup?.();
    expect(slots).toEqual([]);
    // Cleanup must stay harmless if the host calls it twice.
    expect(() => cleanup?.()).not.toThrow();
    expect(slots).toEqual([]);
  });

  test("registers only the sidebar slot when the footer list is empty", async () => {
    // An explicitly empty `sidebar.footer.lines` opts the footer slot out
    // entirely, so the claim list must not grow one. Pins the registration
    // gate itself: a regression to always-registering fails here.
    const { context, slots } = stubContext({ sidebar: { footer: { lines: [] } } });
    const cleanup = await flightDeck.setup(context);
    expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content"]);
    await cleanup?.();
  });

  test("claims the footer slot for the Go panel alone, with no fixed lines", async () => {
    // `sidebar.footer.go` is independent of `lines`: the live panel is reason
    // enough to claim the slot, so the empty default list no longer means "no
    // footer at all".
    //
    // No credential store in the stub context, so the poll stores null and
    // touches nothing. The env var is cleared defensively: a key present in
    // the developer's environment must never turn a test into a real request.
    const savedKey = process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENCODE_GO_API_KEY;
    try {
      const { context, slots, memoryCalls } = stubContext({ sidebar: { footer: { go: true } } });
      const cleanup = await flightDeck.setup(context);
      expect(slots.map((slot) => slot.path)).toEqual(["sidebar.content", "sidebar.footer"]);
      // First inside the footer's boundary: the panel renders ABOVE the host's
      // own `~` location row, which stays the absolute last line.
      expect(slots.find((slot) => slot.path === "sidebar.footer")?.placement).toBe("prepend");
      // The one bridge, not two: the panel and the `go` row share the store.
      expect(memoryCalls.filter((key) => key === "flight-deck.go")).toHaveLength(1);
      await cleanup?.();
    } finally {
      if (savedKey !== undefined) process.env.OPENCODE_GO_API_KEY = savedKey;
    }
  });

  test("claims the footer slot for the Go panel look object as well", async () => {
    // An object enables the panel exactly like `true`, with a custom look, so
    // it must claim the slot and start the one shared bridge too.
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
    // The documented opt-in: setting `sidebar.footer.lines` to the branding
    // pair claims the footer slot alongside the sidebar itself.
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
    // Always clean up: setup starts a real interval otherwise, which would outlive
    // the test and surface as an unrelated async failure later in the run.
    await cleanup?.();
  });

  // Behavioural rather than textual: grepping for `storage.memory` proves nothing
  // about whether the wiring actually reaches it. A revert to a private
  // `createSignal` ticker would keep every source guard green while re-breaking
  // the feature — these fail instead.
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
    // No `status` and no `elapsed`: there is nothing for a clock to move, so the
    // host renderer must not be woken ten times a second for it.
    const statics = stubContext({ sidebar: { rows: ["agent", "model"] } });
    const cleanup = await flightDeck.setup(statics.context);
    expect(statics.memoryCalls).toEqual([]);
    await cleanup?.();
  });
});
