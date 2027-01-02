import { canonicalField } from "./stat-fields.js";

const TextAttributes = {
  NONE: 0,
  BOLD: 1,
  DIM: 2,
  ITALIC: 4,
  UNDERLINE: 8,
  BLINK: 16,
  INVERSE: 32,
  HIDDEN: 64,
  STRIKETHROUGH: 128,
} as const;

export const STYLE_COLORS = ["default", "subdued", "warning", "error", "success", "info"] as const;

export type StyleColor = (typeof STYLE_COLORS)[number];

export const STYLE_ATTRIBUTES = [
  "bold",
  "dim",
  "italic",
  "underline",
  "blink",
  "inverse",
  "hidden",
  "strikethrough",
] as const;

export type StyleAttribute = (typeof STYLE_ATTRIBUTES)[number];

export interface LineStyle {
  readonly color: StyleColor;
  readonly attributes: readonly StyleAttribute[];
}

export interface StyleConfig {
  readonly lines: LineStyle;
  readonly rows: {
    readonly wildcard: LineStyle;
    readonly overrides: Readonly<Partial<Record<string, LineStyle>>>;
  };
}

export const DEFAULT_STYLE: StyleConfig = {
  lines: { color: "default", attributes: [] },
  rows: { wildcard: { color: "subdued", attributes: [] }, overrides: {} },
};

export function rowStyle(style: StyleConfig, field: string): LineStyle {
  return style.rows.overrides[canonicalField(field)] ?? style.rows.wildcard;
}

export interface ThemeLike {
  readonly text?: {
    readonly default?: unknown;
    readonly subdued?: unknown;
    readonly base?: unknown;
    readonly muted?: unknown;
    readonly feedback?: Readonly<
      Partial<Record<"error" | "warning" | "success" | "info", { readonly default?: unknown; readonly base?: unknown }>>
    >;
  };
}

export function themeColor(color: StyleColor, theme: ThemeLike): unknown {
  const text = theme.text;
  if (text === undefined) return undefined;
  switch (color) {
    case "default":
      return text.default ?? text.base;
    case "subdued":
      return text.subdued ?? text.muted;
    default: {
      const feedback = text.feedback?.[color];
      return feedback?.default ?? feedback?.base;
    }
  }
}

const ATTRIBUTE_BITS: Readonly<Record<StyleAttribute, number>> = {
  bold: TextAttributes.BOLD,
  dim: TextAttributes.DIM,
  italic: TextAttributes.ITALIC,
  underline: TextAttributes.UNDERLINE,
  blink: TextAttributes.BLINK,
  inverse: TextAttributes.INVERSE,
  hidden: TextAttributes.HIDDEN,
  strikethrough: TextAttributes.STRIKETHROUGH,
};

export function attributeMask(attributes: readonly StyleAttribute[]): number | undefined {
  let mask = 0;
  for (const attribute of attributes) mask |= ATTRIBUTE_BITS[attribute];
  return mask === 0 ? undefined : mask;
}
