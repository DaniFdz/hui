/**
 * Appearance preferences that are not themes: the style (a preset of type, geometry and label voice that never
 * touches a colour), independent interface/chat typefaces, the shared type scale and the accent preset validator. The
 * font catalogue and stacks mirror OpenClaw 2026.9.5; `appearance/store.ts` owns persistence, on this device.
 */

const FALLBACK_STACKS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace',
} as const;

export const TYPEFACES = [
  {
    id: "instrument-sans",
    label: "Instrument Sans",
    note: "Contemporary and crisp",
    kind: "sans",
    stack: `"Instrument Sans", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "geist",
    label: "Geist",
    note: "Clean and precise",
    kind: "sans",
    stack: `"Geist", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "dm-sans",
    label: "DM Sans",
    note: "Warm and versatile",
    kind: "sans",
    stack: `"DM Sans", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "ibm-plex-sans",
    label: "IBM Plex Sans",
    note: "Engineered and humanist",
    kind: "sans",
    stack: `"IBM Plex Sans", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "space-grotesk",
    label: "Space Grotesk",
    note: "Geometric with character",
    kind: "sans",
    stack: `"Space Grotesk", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "atkinson-hyperlegible",
    label: "Atkinson Hyperlegible",
    note: "Distinct shapes for easy reading",
    kind: "sans",
    stack: `"Atkinson Hyperlegible Next", ${FALLBACK_STACKS.sans}`,
  },
  {
    id: "fraunces",
    label: "Fraunces",
    note: "Expressive reading serif",
    kind: "serif",
    stack: `"Fraunces", ${FALLBACK_STACKS.serif}`,
  },
  {
    id: "lora",
    label: "Lora",
    note: "Calm, literary serif",
    kind: "serif",
    stack: `"Lora", ${FALLBACK_STACKS.serif}`,
  },
  {
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    note: "Clear, evenly spaced letters",
    kind: "mono",
    stack: `"JetBrains Mono", ${FALLBACK_STACKS.mono}`,
  },
  {
    id: "system",
    label: "System",
    note: "No webfont",
    kind: "sans",
    stack: FALLBACK_STACKS.sans,
  },
] as const;

export type TypefaceId = (typeof TYPEFACES)[number]["id"];

/**
 * The styles a device can wear. A style changes type, geometry and label voice, and never a colour: palettes, surfaces,
 * the accent and the themes stay the device's own choice. `styles/style-presets.css` is the one sheet that draws a
 * style, keyed by `data-style` on the document element (`appearance/store.ts` writes it); the Grok preset is a proof of
 * concept.
 */
export const STYLES = [
  { id: "hui", label: "HUI", note: "Today's look" },
  { id: "grok", label: "Grok (POC)", note: "Space Grotesk and Geist, 4/7/10 corners, mono labels. Colors stay yours." },
] as const;

export type AppearanceStyle = (typeof STYLES)[number]["id"];

export const DEFAULT_STYLE: AppearanceStyle = "hui";

/** A stored or typed style, or HUI's own for anything this build does not know. */
export function normalizeStyle(value: unknown): AppearanceStyle {
  return STYLES.find((style) => style.id === value)?.id ?? DEFAULT_STYLE;
}

/** The accent presets: an empty value hands the accent back to the theme. */
export const ACCENTS = [
  { id: "default", label: "Theme default", value: "" },
  { id: "claw", label: "Claw red", value: "#ff5c5c" },
  { id: "coral", label: "Coral", value: "#ff8066" },
  { id: "amber", label: "Amber", value: "#f5b942" },
  { id: "mint", label: "Mint", value: "#52c99a" },
  { id: "teal", label: "Teal", value: "#35b9b0" },
  { id: "blue", label: "Blue", value: "#5b9cf6" },
  { id: "violet", label: "Violet", value: "#a78bfa" },
  { id: "pink", label: "Pink", value: "#f472b6" },
  { id: "slate", label: "Slate gray", value: "#8795a8" },
] as const;

/** Percentages. Same stops OpenClaw uses, so the two feel alike. */
export const TEXT_SCALE_STOPS = [90, 100, 110, 125, 140] as const;

export type TextScaleStop = (typeof TEXT_SCALE_STOPS)[number];

export type Appearance = {
  fontUi: TypefaceId;
  fontChat: TypefaceId;
  textScale: TextScaleStop;
};

export const DEFAULT_APPEARANCE: Appearance = {
  fontUi: "instrument-sans",
  fontChat: "instrument-sans",
  textScale: 100,
};

function normalizeTypeface(value: unknown): TypefaceId {
  const candidate = typeof value === "string" ? value : "";
  return TYPEFACES.find((face) => face.id === candidate)?.id ?? DEFAULT_APPEARANCE.fontUi;
}

/**
 * Inputs come from a hand-editable config file. A missing chat preference
 * inherits the interface preference so the former single-font setting migrates
 * without changing how an existing installation looks.
 */
export function normalizeAppearance(fontUi: unknown, fontChat: unknown, textScale: unknown): Appearance {
  const normalizedUi = normalizeTypeface(fontUi);
  const scale = Number(textScale);
  return {
    fontUi: normalizedUi,
    fontChat: fontChat === undefined ? normalizedUi : normalizeTypeface(fontChat),
    textScale: TEXT_SCALE_STOPS.find((stop) => stop === scale) ?? DEFAULT_APPEARANCE.textScale,
  };
}

/** What choosing a style writes through the Appearance page: the style, and the two font settings it may move. */
export type StyleChange = { style: AppearanceStyle; fontUi: TypefaceId; fontChat: TypefaceId };

/** The pairing Grok brings: the interface in Space Grotesk and chat prose in Geist. */
const GROK_FONTS = { fontUi: "space-grotesk", fontChat: "geist" } as const satisfies Pick<Appearance, "fontUi" | "fontChat">;

/**
 * The patch `onChangeAppearance` takes when a device chooses `next`, given what it holds now. A style cannot reach the
 * typefaces from CSS: `applyAppearance` writes them as inline properties on the document element, which beat any
 * stylesheet rule, so Grok writes its pairing through the same two font settings the Typography section edits.
 *
 * Leaving Grok hands a font back to HUI's default only while it still holds Grok's own value, so a face chosen since
 * stays; nothing else is stored to remember what came before. A known limit of this proof of concept: a face chosen
 * before Grok is not remembered, and choosing Grok replaces it. Choosing HUI while already on HUI leaves both fonts
 * alone, because the picker names a row that is already chosen and no Grok value is then left to hand back; `current`
 * without a `style` is treated as leaving Grok.
 */
export function styleChange(
  next: AppearanceStyle,
  current: Pick<Appearance, "fontUi" | "fontChat"> & { style?: AppearanceStyle },
): StyleChange {
  if (next === "grok") return { style: "grok", ...GROK_FONTS };
  const leavingGrok = current.style !== "hui";
  return {
    style: "hui",
    fontUi: leavingGrok && current.fontUi === GROK_FONTS.fontUi ? DEFAULT_APPEARANCE.fontUi : current.fontUi,
    fontChat: leavingGrok && current.fontChat === GROK_FONTS.fontChat ? DEFAULT_APPEARANCE.fontChat : current.fontChat,
  };
}

/**
 * A complete hex accent override, or an empty string for the theme's own accent. A preset's own value passes
 * unchanged, so a stored choice always names one of `ACCENTS` or a colour this browser's picker produced.
 */
export function normalizeAccent(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase();
  return ACCENTS.some((item) => item.value === normalized) || /^#[0-9a-f]{6}$/u.test(normalized) ? normalized : "";
}

function typeface(id: TypefaceId): (typeof TYPEFACES)[number] {
  return TYPEFACES.find((face) => face.id === id) ?? TYPEFACES[0];
}

/** The font family a face draws with, or an empty string for the platform's own face. */
export function typefaceFamily(id: string): string {
  return /^"([^"]+)"/u.exec(typeface(id as TypefaceId).stack)?.[1] ?? "";
}

export function applyAppearance(value: Appearance): void {
  const style = document.documentElement.style;
  const ui = typeface(value.fontUi);
  const chat = typeface(value.fontChat);
  style.setProperty("--font-sans", ui.stack);
  style.setProperty("--font-body", ui.stack);
  style.setProperty("--font-display", ui.stack);
  style.setProperty("--font-chat", chat.stack);
  if (chat.kind === "serif") style.setProperty("--chat-font-smoothing", "auto");
  else style.removeProperty("--chat-font-smoothing");
  style.setProperty("--text-scale", String(value.textScale / 100));
  style.setProperty("--control-ui-text-scale", String(value.textScale / 100));
}
