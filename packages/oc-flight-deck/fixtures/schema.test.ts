import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG, DEFAULT_GO_PANEL_LOOK, DEFAULT_TPS_DISPLAY, DEFAULT_TPS_LABEL, DEFAULT_TPS_SCOPE, DEFAULT_TPS_TTFT, resolveConfig } from "../src/tui/config.js";
import { parseJsonc } from "../src/tui/file-config.js";
import { STAT_FIELDS } from "../src/tui/stats.js";


const root = join(import.meta.dir, "..");
const schema = JSON.parse(readFileSync(join(root, "flight-deck.schema.json"), "utf8")) as {
  properties: Record<string, any>;
};
const props = schema.properties;

const example = readFileSync(join(root, "flight-deck.example.jsonc"), "utf8");

describe("the schema describes the real config", () => {
  test("every top-level key in the code is documented", () => {
    const documented = new Set(Object.keys(props));
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      expect(documented.has(key)).toBe(true);
    }
  });

  test("and the schema documents nothing that is not real", () => {
    const real = new Set([...Object.keys(DEFAULT_CONFIG), "$schema"]);
    for (const key of Object.keys(props)) {
      expect(real.has(key)).toBe(true);
    }
  });

  test("every documented default matches the code", () => {
    expect(props["refresh"]!.default).toBe(DEFAULT_CONFIG.refresh);
    expect(props["sidebar"]!.properties.enabled.default).toBe(DEFAULT_CONFIG.sidebar.enabled);
    expect(props["sidebar"]!.properties.lines.default).toEqual([...DEFAULT_CONFIG.sidebar.lines]);
    expect(props["sidebar"]!.properties.footer.properties.lines.default).toEqual([
      ...DEFAULT_CONFIG.sidebar.footer.lines,
    ]);
    expect(props["sidebar"]!.properties.footer.properties.go.default).toBe(DEFAULT_CONFIG.sidebar.footer.go);
    expect(props["sidebar"]!.properties.footer.properties.go.default).toBe(false);
    const goBranches = props["sidebar"]!.properties.footer.properties.go.anyOf as Array<any>;
    expect(goBranches.some((branch) => branch.type === "boolean")).toBe(true);
    const goObject = goBranches.find((branch) => branch.type === "object");
    expect(goObject.additionalProperties).toBe(false);
    expect(goObject.properties.header.default).toBe(DEFAULT_GO_PANEL_LOOK.header);
    expect(goObject.properties.header.default).toBe(false);
    expect(goObject.properties.barWidth.default).toBe(DEFAULT_GO_PANEL_LOOK.barWidth);
    expect(goObject.properties.barWidth.default).toBe(10);
    expect(goObject.properties.labelWidth.default).toBe(DEFAULT_GO_PANEL_LOOK.labelWidth);
    expect(goObject.properties.labelWidth.default).toBe(6);
    expect(goObject.properties.percent.default).toBe(DEFAULT_GO_PANEL_LOOK.percent);
    expect(goObject.properties.reset.default).toBe(DEFAULT_GO_PANEL_LOOK.reset);
    expect(goObject.properties.sweep.default).toBe(DEFAULT_GO_PANEL_LOOK.sweep);
    expect(goObject.properties.sweep.default).toBe(false);
    expect(goObject.properties.align.default).toBe(DEFAULT_GO_PANEL_LOOK.align);
    expect(goObject.properties.align.default).toBe("right");
    expect(goObject.properties.align.enum).toEqual(["left", "right", "center"]);
    expect(goObject.properties.labels.properties.rolling.default).toBe(
      DEFAULT_GO_PANEL_LOOK.labels.rolling,
    );
    expect(goObject.properties.labels.properties.rolling.default).toBe("rolling");
    expect(goObject.properties.labels.properties.weekly.default).toBe("weekly");
    expect(goObject.properties.labels.properties.monthly.default).toBe("monthly");
    expect(goObject.properties.labels.additionalProperties).toBe(false);
    expect(goObject.properties.blink.default).toBe(DEFAULT_GO_PANEL_LOOK.blink);
    expect(goObject.properties.blink.default).toBe(true);
    expect(goObject.properties.blinkMs.default).toBe(DEFAULT_GO_PANEL_LOOK.blinkMs);
    expect(goObject.properties.blinkMs.default).toBe(700);
    expect(goObject.properties.blinkMs.minimum).toBe(200);
    expect(goObject.properties.blinkMs.maximum).toBe(5000);
    expect(props["sidebar"]!.properties.rows.default).toEqual([...DEFAULT_CONFIG.sidebar.rows]);
    expect(props["sidebar"]!.properties.tps.properties.scope.default).toBe(DEFAULT_CONFIG.sidebar.tps.scope);
    expect(props["sidebar"]!.properties.tps.properties.scope.default).toBe(DEFAULT_TPS_SCOPE);
    expect(props["sidebar"]!.properties.tps.properties.scope.default).toBe("family");
    expect(props["sidebar"]!.properties.tps.properties.scope.enum).toEqual(["family", "session"]);
    expect(props["sidebar"]!.properties.tps.properties.display.default).toBe(DEFAULT_CONFIG.sidebar.tps.display);
    expect(props["sidebar"]!.properties.tps.properties.display.default).toBe(DEFAULT_TPS_DISPLAY);
    expect(props["sidebar"]!.properties.tps.properties.display.default).toBe("rt");
    expect(props["sidebar"]!.properties.tps.properties.display.enum).toEqual(["avg", "rt", "both"]);
    expect(props["sidebar"]!.properties.tps.properties.label.type).toBe("string");
    expect(props["sidebar"]!.properties.tps.properties.label.maxLength).toBe(16);
    expect(props["sidebar"]!.properties.tps.properties.label.default).toBe(DEFAULT_CONFIG.sidebar.tps.label);
    expect(props["sidebar"]!.properties.tps.properties.label.default).toBe(DEFAULT_TPS_LABEL);
    expect(props["sidebar"]!.properties.tps.properties.label.default).toBe("tok/s");
    expect(props["sidebar"]!.properties.tps.properties.ttft.type).toBe("boolean");
    expect(props["sidebar"]!.properties.tps.properties.ttft.default).toBe(DEFAULT_CONFIG.sidebar.tps.ttft);
    expect(props["sidebar"]!.properties.tps.properties.ttft.default).toBe(DEFAULT_TPS_TTFT);
    expect(props["sidebar"]!.properties.tps.properties.ttft.default).toBe(true);
    expect(props["sidebar"]!.properties.persist.default).toBe(DEFAULT_CONFIG.sidebar.persist);
    expect(props["sidebar"]!.properties.placeholder.default).toBe(DEFAULT_CONFIG.sidebar.placeholder);
    expect(props["sidebar"]!.properties.maxLines.default).toBe(DEFAULT_CONFIG.sidebar.maxLines);
    expect(DEFAULT_CONFIG.sidebar.persist).toBe(true);
    expect(DEFAULT_CONFIG.sidebar.placeholder).toBe("0");
    expect(props["footer"]!.properties.text.default).toBe(DEFAULT_CONFIG.footer.text);

    expect(props["caution"]!.properties.enabled.default).toBe(DEFAULT_CONFIG.caution.enabled);
    expect(props["caution"]!.properties.toolWatchSeconds.default).toBe(DEFAULT_CONFIG.caution.toolWatchSeconds);
    expect(props["caution"]!.properties.toolCautionSeconds.default).toBe(DEFAULT_CONFIG.caution.toolCautionSeconds);
    expect(props["caution"]!.properties.turnWatchSeconds.default).toBe(DEFAULT_CONFIG.caution.turnWatchSeconds);
    expect(props["caution"]!.properties.turnCautionSeconds.default).toBe(DEFAULT_CONFIG.caution.turnCautionSeconds);
    expect(props["caution"]!.properties.repeatThreshold.default).toBe(DEFAULT_CONFIG.caution.repeatThreshold);
    expect(props["caution"]!.properties.exemptTools.default).toEqual([...DEFAULT_CONFIG.caution.exemptTools]);
    expect(props["caution"]!.properties.toast.default).toBe(DEFAULT_CONFIG.caution.toast);

    expect(props["notifications"]!.properties.enabled.default).toBe(DEFAULT_CONFIG.notifications.enabled);
    expect(props["notifications"]!.properties.config.default).toBe(DEFAULT_CONFIG.notifications.config);
    expect(props["notifications"]!.properties.copy.default).toBe(DEFAULT_CONFIG.notifications.copy);
    expect(props["notifications"]!.properties.caution.default).toBe(DEFAULT_CONFIG.notifications.caution);

    expect(props["layout"]!.properties.labelWidth.default).toBe(DEFAULT_CONFIG.layout.labelWidth);
    expect(props["layout"]!.properties.barWidth.default).toBe(DEFAULT_CONFIG.layout.barWidth);
    expect(props["layout"]!.properties.sparkWidth.default).toBe(DEFAULT_CONFIG.layout.sparkWidth);

    const timestamp = props["format"]!.properties.timestamp;
    expect(timestamp.default).toEqual(DEFAULT_CONFIG.format.timestamp);
    expect(timestamp.properties.dateStyle.default).toBe(DEFAULT_CONFIG.format.timestamp.dateStyle);
    expect(timestamp.properties.dateStyle.default).toBe("short");
    expect(timestamp.properties.dateStyle.enum).toEqual(["none", "short", "medium"]);
    expect(timestamp.properties.timeStyle.default).toBe(DEFAULT_CONFIG.format.timestamp.timeStyle);
    expect(timestamp.properties.timeStyle.default).toBe("medium");
    expect(timestamp.properties.timeStyle.enum).toEqual(["none", "short", "medium"]);
    expect(timestamp.properties.locale.default).toBe("");
    expect(timestamp.properties.timeZone.default).toBe("");
    expect(timestamp.properties.hour12.type).toBe("boolean");
    for (const key of ["locale", "dateStyle", "timeStyle", "hour12", "timeZone"]) {
      expect(timestamp.properties[key].description.length).toBeGreaterThanOrEqual(20);
    }

    expect(props["glyphs"]!.properties.watch.default).toBe(DEFAULT_CONFIG.glyphs.watch);
    expect(props["glyphs"]!.properties.caution.default).toBe(DEFAULT_CONFIG.glyphs.caution);
    expect(props["glyphs"]!.properties.clear.default).toBe(DEFAULT_CONFIG.glyphs.clear);

    expect(props["style"]!.properties.lines.default).toEqual(DEFAULT_CONFIG.style.lines);
    expect(props["style"]!.properties.lines.properties.color.default).toBe(DEFAULT_CONFIG.style.lines.color);
    expect(props["style"]!.properties.lines.properties.attributes.default).toEqual([
      ...DEFAULT_CONFIG.style.lines.attributes,
    ]);
    expect(props["style"]!.properties.rows.default).toEqual({
      "*": {
        color: DEFAULT_CONFIG.style.rows.wildcard.color,
        attributes: [...DEFAULT_CONFIG.style.rows.wildcard.attributes],
      },
    });
    expect(props["style"]!.properties.lines.properties.color.enum).toEqual([
      "default",
      "subdued",
      "warning",
      "error",
      "success",
      "info",
    ]);
    expect(props["style"]!.properties.lines.properties.attributes.items.enum).toEqual([
      "bold",
      "dim",
      "italic",
      "underline",
      "blink",
      "inverse",
      "hidden",
      "strikethrough",
    ]);
    const rowStyle = props["style"]!.properties.rows.additionalProperties;
    expect(rowStyle.properties.color.enum).toEqual(props["style"]!.properties.lines.properties.color.enum);
    expect(rowStyle.properties.color.default).toBe(DEFAULT_CONFIG.style.rows.wildcard.color);
    expect(rowStyle.properties.attributes.default).toEqual([
      ...DEFAULT_CONFIG.style.rows.wildcard.attributes,
    ]);
    expect(rowStyle.properties.attributes.items.enum).toEqual(
      props["style"]!.properties.lines.properties.attributes.items.enum,
    );
    expect([...props["style"]!.properties.rows.propertyNames.enum].sort()).toEqual(
      ["*", ...STAT_FIELDS, "cost", "total", "session"].sort(),
    );
    for (const option of [
      props["style"]!.properties.lines.properties.color,
      props["style"]!.properties.lines.properties.attributes,
      rowStyle.properties.color,
      rowStyle.properties.attributes,
    ]) {
      expect(option.description.length).toBeGreaterThanOrEqual(20);
    }
  });

  test("the rows enum is the real list of fields, plus the documented aliases", () => {
    expect([...props["sidebar"]!.properties.rows.items.enum].sort()).toEqual(
      [...STAT_FIELDS, "cost", "total", "session"].sort(),
    );
  });

  test("every option carries a description, because that is the point", () => {
    const undocumented: string[] = [];
    for (const [key, value] of Object.entries(props) as Array<[string, any]>) {
      if (key === "$schema") continue;
      if (typeof value.description !== "string" || value.description.length < 20) {
        undocumented.push(key);
        continue;
      }
      for (const [child, childValue] of Object.entries(value.properties ?? {}) as Array<[string, any]>) {
        if (typeof childValue.description !== "string" || childValue.description.length < 20) {
          undocumented.push(`${key}.${child}`);
        }
      }
    }
    expect(undocumented).toEqual([]);
  });

  test("no option is described as required, because none of them are", () => {
    expect(schema as unknown as { required?: unknown }).not.toHaveProperty("required");
  });
});

describe("the example config points at the schema", () => {
  test("so an editor or an AI can find the authoritative list", () => {
    expect(example).toContain('"$schema"');
    expect(example).toContain("flight-deck.schema.json");
  });
});

interface SchemaNode {
  readonly type?: string;
  readonly anyOf?: readonly SchemaNode[];
  readonly properties?: Record<string, SchemaNode>;
  readonly additionalProperties?: boolean | SchemaNode;
  readonly items?: SchemaNode;
  readonly enum?: readonly unknown[];
  readonly propertyNames?: SchemaNode;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxItems?: number;
  readonly required?: readonly string[];
}

function schemaErrors(node: SchemaNode, value: unknown, path: string): string[] {
  const at = path === "" ? "config" : path;
  if (node.anyOf !== undefined) {
    for (const branch of node.anyOf) {
      if (schemaErrors(branch, value, path).length === 0) return [];
    }
    return schemaErrors(node.anyOf[0] as SchemaNode, value, path);
  }
  if (node.enum !== undefined) {
    return (node.enum as readonly unknown[]).includes(value) ? [] : [`${at} is not one of the allowed values`];
  }
  switch (node.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${at} must be an object`];
      const record = value as Record<string, unknown>;
      const errors: string[] = [];
      const props = node.properties ?? {};
      if (node.propertyNames !== undefined) {
        for (const key of Object.keys(record)) {
          errors.push(...schemaErrors(node.propertyNames, key, `${at} property name`));
        }
      }
      for (const [key, child] of Object.entries(props)) {
        if (key in record) errors.push(...schemaErrors(child, record[key], `${at}.${key}`));
      }
      for (const [key, childValue] of Object.entries(record)) {
        if (key in props) continue;
        if (node.additionalProperties === false) {
          errors.push(`${at}.${key} is not a known option`);
        } else if (typeof node.additionalProperties === "object") {
          errors.push(...schemaErrors(node.additionalProperties, childValue, `${at}.${key}`));
        }
      }
      for (const key of node.required ?? []) {
        if (!(key in record)) errors.push(`${at}.${key} is required`);
      }
      return errors;
    }
    case "boolean":
      return typeof value === "boolean" ? [] : [`${at} must be true or false`];
    case "string": {
      if (typeof value !== "string") return [`${at} must be a string`];
      const errors: string[] = [];
      if (node.minLength !== undefined && value.length < node.minLength) {
        errors.push(`${at} must be at least ${node.minLength} characters`);
      }
      if (node.maxLength !== undefined && value.length > node.maxLength) {
        errors.push(`${at} must be at most ${node.maxLength} characters`);
      }
      return errors;
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return [`${at} must be an integer`];
      const errors: string[] = [];
      if (node.minimum !== undefined && value < node.minimum) errors.push(`${at} must be at least ${node.minimum}`);
      if (node.maximum !== undefined && value > node.maximum) errors.push(`${at} must be at most ${node.maximum}`);
      return errors;
    }
    case "array": {
      if (!Array.isArray(value)) return [`${at} must be an array`];
      const errors: string[] = [];
      if (node.maxItems !== undefined && value.length > node.maxItems) {
        errors.push(`${at} must have at most ${node.maxItems} items`);
      }
      if (node.items !== undefined) {
        value.forEach((entry, index) => {
          errors.push(...schemaErrors(node.items as SchemaNode, entry, `${at}[${index}]`));
        });
      }
      return errors;
    }
    default:
      return [];
  }
}

describe("the shipped example validates against the shipped schema", () => {
  test("the example parses and every key, type and default checks out", () => {
    const parsed = parseJsonc(example) as Record<string, unknown>;
    expect(schemaErrors(schema as unknown as SchemaNode, parsed, "")).toEqual([]);
    const sidebar = parsed["sidebar"] as Record<string, unknown>;
    expect(sidebar["persist"]).toBe(true);
    expect(sidebar["placeholder"]).toBe("0");
    expect(sidebar["maxLines"]).toBe(DEFAULT_CONFIG.sidebar.maxLines);
    expect(sidebar["tps"]).toEqual({ scope: "family", display: "rt", label: "tok/s", ttft: true });
    const style = parsed["style"] as Record<string, unknown>;
    expect(resolveConfig(parsed).config.style).toEqual(DEFAULT_CONFIG.style);
    expect(style["rows"]).toEqual({ "*": { color: "subdued", attributes: [] } });
    const format = parsed["format"] as Record<string, unknown>;
    expect(format["duration"]).toBe("spaced");
    expect(format["timestamp"]).toEqual({ locale: "", dateStyle: "short", timeStyle: "medium" });
    expect(resolveConfig(parsed).config.format.timestamp).toEqual(DEFAULT_CONFIG.format.timestamp);
  });

  test("hostile values are rejected by the schema or normalized safely by parseConfig", () => {
    const persist = { sidebar: { persist: "yes" } };
    expect(schemaErrors(schema as unknown as SchemaNode, persist, "")).not.toEqual([]);
    const persistResolution = resolveConfig(persist);
    expect(persistResolution.config.sidebar.persist).toBe(true);
    expect(persistResolution.issues.join(" ")).toContain("sidebar.persist");

    const placeholder = { sidebar: { placeholder: "x\u001b[31my" } };
    const placeholderResolution = resolveConfig(placeholder);
    expect(placeholderResolution.config.sidebar.placeholder).toBe("x [31my");
    expect(placeholderResolution.issues.join(" ")).toContain("sidebar.placeholder");
    expect(placeholderResolution.issues.join(" ")).toContain("control characters");

    const rows = { sidebar: { rows: [42] } };
    expect(schemaErrors(schema as unknown as SchemaNode, rows, "")).not.toEqual([]);
    const rowsResolution = resolveConfig(rows);
    expect(rowsResolution.config.sidebar.rows).toEqual(DEFAULT_CONFIG.sidebar.rows);
    expect(rowsResolution.issues.join(" ")).toContain("sidebar.rows[0]");

    const maxLines = { sidebar: { maxLines: 25 } };
    expect(schemaErrors(schema as unknown as SchemaNode, maxLines, "")).not.toEqual([]);
    const maxLinesResolution = resolveConfig(maxLines);
    expect(maxLinesResolution.config.sidebar.maxLines).toBe(DEFAULT_CONFIG.sidebar.maxLines);
    expect(maxLinesResolution.issues.join(" ")).toContain("sidebar.maxLines");

    const timestampStyle = { format: { timestamp: { dateStyle: "long" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, timestampStyle, "")).not.toEqual([]);
    const timestampStyleResolution = resolveConfig(timestampStyle);
    expect(timestampStyleResolution.config.format.timestamp.dateStyle).toBe(
      DEFAULT_CONFIG.format.timestamp.dateStyle,
    );
    expect(timestampStyleResolution.issues.join(" ")).toContain("format.timestamp.dateStyle");
    const windowsZone = { format: { timestamp: { timeZone: "Pacific Standard Time" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, windowsZone, "")).toEqual([]);
    const windowsZoneResolution = resolveConfig(windowsZone);
    expect(windowsZoneResolution.config.format.timestamp.timeZone).toBeUndefined();
    expect(windowsZoneResolution.issues.join(" ")).toContain("format.timestamp.timeZone");

    const footerGo = { sidebar: { footer: { go: "yes" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, footerGo, "")).not.toEqual([]);
    const footerGoResolution = resolveConfig(footerGo);
    expect(footerGoResolution.config.sidebar.footer.go).toBe(DEFAULT_CONFIG.sidebar.footer.go);
    expect(footerGoResolution.issues.join(" ")).toContain("sidebar.footer.go");

    const goObject = { sidebar: { footer: { go: { header: true, barWidth: 10, labelWidth: 8 } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goObject, "")).toEqual([]);
    expect(resolveConfig(goObject).issues).toEqual([]);
    const goNew = {
      sidebar: { footer: { go: { labels: { weekly: "this week" }, blink: false, blinkMs: 1000 } } },
    };
    expect(schemaErrors(schema as unknown as SchemaNode, goNew, "")).toEqual([]);
    expect(resolveConfig(goNew).issues).toEqual([]);
    const goExtra = { sidebar: { footer: { go: { header: true, colour: "red" } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goExtra, "")).not.toEqual([]);
    const goLabelExtra = { sidebar: { footer: { go: { labels: { weekly: "ok", yearly: "no" } } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goLabelExtra, "")).not.toEqual([]);
    expect(resolveConfig(goLabelExtra).issues).toEqual([]);
    const goBreath = { sidebar: { footer: { go: { blinkMs: 6000 } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goBreath, "")).not.toEqual([]);
    expect(resolveConfig(goBreath).issues.join(" ")).toContain("sidebar.footer.go.blinkMs");
    const goWide = { sidebar: { footer: { go: { barWidth: 100 } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goWide, "")).not.toEqual([]);
    expect(resolveConfig(goWide).issues.join(" ")).toContain("sidebar.footer.go.barWidth");
    const goAlign = { sidebar: { footer: { go: { align: "middle" } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goAlign, "")).not.toEqual([]);
    expect(resolveConfig(goAlign).issues.join(" ")).toContain("sidebar.footer.go.align");
    const goAlignOk = { sidebar: { footer: { go: { align: "center" } } } };
    expect(schemaErrors(schema as unknown as SchemaNode, goAlignOk, "")).toEqual([]);
    expect(resolveConfig(goAlignOk).issues).toEqual([]);

    const tpsScope = { sidebar: { tps: { scope: "swarm" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, tpsScope, "")).not.toEqual([]);
    const tpsScopeResolution = resolveConfig(tpsScope);
    expect(tpsScopeResolution.config.sidebar.tps.scope).toBe(DEFAULT_CONFIG.sidebar.tps.scope);
    expect(tpsScopeResolution.issues.join(" ")).toContain("sidebar.tps.scope");
    const tpsScopeOk = { sidebar: { tps: { scope: "session" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, tpsScopeOk, "")).toEqual([]);
    expect(resolveConfig(tpsScopeOk).issues).toEqual([]);

    const tpsDisplay = { sidebar: { tps: { display: "turbo" } } };
    expect(schemaErrors(schema as unknown as SchemaNode, tpsDisplay, "")).not.toEqual([]);
    const tpsDisplayResolution = resolveConfig(tpsDisplay);
    expect(tpsDisplayResolution.config.sidebar.tps.display).toBe(DEFAULT_CONFIG.sidebar.tps.display);
    expect(tpsDisplayResolution.issues.join(" ")).toContain("sidebar.tps.display");
    expect(tpsDisplayResolution.issues.join(" ")).toContain('must be "avg", "rt" or "both"; using "rt"');
    for (const display of ["avg", "rt", "both"]) {
      const ok = { sidebar: { tps: { display } } };
      expect(schemaErrors(schema as unknown as SchemaNode, ok, "")).toEqual([]);
      expect(resolveConfig(ok).issues).toEqual([]);
    }
  });
});
