import { afterEach, beforeEach, expect, test } from "bun:test";
import { setTextRangeStyle } from "./rangeStyle";

type CharStyle = Pick<
  StyledTextSegment,
  | "fontName"
  | "fontSize"
  | "fills"
  | "textDecoration"
  | "textCase"
  | "letterSpacing"
  | "lineHeight"
  | "textStyleId"
  | "hyperlink"
>;

const MIXED = Symbol("mixed");
const regular: FontName = { family: "Inter", style: "Regular" };
const bold: FontName = { family: "Inter", style: "Bold" };
const black: Paint[] = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }];

const plain: CharStyle = {
  fontName: regular,
  fontSize: 16,
  fills: black,
  textDecoration: "NONE",
  textCase: "ORIGINAL",
  letterSpacing: { unit: "PIXELS", value: 0 },
  lineHeight: { unit: "AUTO" },
  textStyleId: "",
  hyperlink: null,
};

const heading = {
  id: "S:heading,",
  type: "TEXT",
  name: "Heading/H1",
  fontName: { family: "Playfair", style: "Bold" },
  fontSize: 32,
};

const available = [
  "Inter Regular",
  "Inter Bold",
  "Inter Semi Bold",
  "Playfair Bold",
  "Playfair Italic",
];
const fontLabel = ({ family, style }: FontName) => `${family} ${style}`;

let loaded: Set<string>;

/** A text layer that keeps one style per character and, like Figma, needs its fonts loaded. */
const textNode = (id: string, characters: string, overrides: Record<number, CharStyle> = {}) => {
  const chars = [...characters].map((_, index) => ({ ...plain, ...overrides[index] }));
  const fontsBetween = (start: number, end: number) => [
    ...new Map(chars.slice(start, end).map((c) => [fontLabel(c.fontName), c.fontName])).values(),
  ];
  const write = (start: number, end: number, change: Partial<CharStyle>) => {
    const needed = [
      ...fontsBetween(0, chars.length),
      ...(change.fontName ? [change.fontName] : []),
    ].map(fontLabel);
    const missing = needed.find((font) => !loaded.has(font));
    if (missing) throw new Error(`Cannot write to node with unloaded font "${missing}"`);
    for (let i = start; i < end; i++) chars[i] = { ...chars[i], ...change };
  };
  const setter =
    <K extends keyof CharStyle>(field: K) =>
    (start: number, end: number, value: CharStyle[K]) =>
      write(start, end, { [field]: value });
  return {
    id,
    type: "TEXT",
    name: `Text ${id}`,
    characters,
    chars,
    fontName: regular,
    getRangeAllFontNames: fontsBetween,
    getRangeFontName: (start: number, end: number) => {
      const fonts = fontsBetween(start, end);
      return fonts.length === 1 ? fonts[0] : MIXED;
    },
    setRangeFontName: setter("fontName"),
    setRangeFontSize: setter("fontSize"),
    setRangeFills: setter("fills"),
    setRangeTextDecoration: setter("textDecoration"),
    setRangeTextCase: setter("textCase"),
    setRangeLetterSpacing: setter("letterSpacing"),
    setRangeLineHeight: setter("lineHeight"),
    setRangeHyperlink: setter("hyperlink"),
    setRangeTextStyleIdAsync: async (start: number, end: number, styleId: string) => {
      // Finishes later, so a caller that forgets to wait has its overrides overwritten.
      await Promise.resolve();
      write(start, end, {
        textStyleId: styleId,
        fontName: heading.fontName,
        fontSize: heading.fontSize,
      });
    },
    /** Merges neighbouring characters whose requested fields match. */
    getStyledTextSegments: (fields: (keyof CharStyle)[], start = 0, end = chars.length) => {
      const segments: Array<Record<string, unknown> & { end: number }> = [];
      let previous = "";
      for (let i = start; i < end; i++) {
        const style = Object.fromEntries(fields.map((field) => [field, chars[i][field]]));
        const signature = JSON.stringify(style);
        const last = segments[segments.length - 1];
        if (last && signature === previous) {
          last.end = i + 1;
          last.characters = characters.slice(Number(last.start), i + 1);
        } else {
          segments.push({ ...style, start: i, end: i + 1, characters: characters[i] });
        }
        previous = signature;
      }
      return segments;
    },
  };
};

let greeting: ReturnType<typeof textNode>;
let nodes: Array<{ id: string; type: string; name: string; text?: unknown }>;

const run = (nodeIds: string[], params: Parameters<typeof setTextRangeStyle>[0]["params"]) =>
  setTextRangeStyle({ nodeIds, params });

/** The value of one field for each character, e.g. to see exactly where a change stopped. */
const perChar = <K extends keyof CharStyle>(field: K) => greeting.chars.map((c) => c[field]);

beforeEach(() => {
  loaded = new Set();
  greeting = textNode("1:1", "Hi bold");
  nodes = [greeting, { id: "1:9", type: "FRAME", name: "Card" }];
  Object.assign(globalThis, {
    figma: {
      editorType: "figma",
      getNodeByIdAsync: async (id: string) => nodes.find((node) => node.id === id) ?? null,
      getLocalPaintStylesAsync: async () => [],
      getLocalTextStylesAsync: async () => [heading],
      getLocalEffectStylesAsync: async () => [],
      getLocalGridStylesAsync: async () => [],
      getStyleByIdAsync: async () => null,
      listAvailableFontsAsync: async () =>
        available.map((label) => {
          const [family, ...style] = label.split(" ");
          return { fontName: { family, style: style.join(" ") } };
        }),
      loadFontAsync: async (font: FontName) => {
        if (!available.includes(fontLabel(font))) throw new Error("font not found");
        loaded.add(fontLabel(font));
      },
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

test("styles only the characters in the range and reports them before and after", async () => {
  expect(await run(["1:1"], { start: 3, end: 7, fontStyle: "Bold", fillHex: "#FF0000" })).toEqual({
    nodeId: "1:1",
    nodeName: "Text 1:1",
    start: 3,
    end: 7,
    previousSegments: [
      {
        ...plain,
        start: 3,
        end: 7,
        characters: "bold",
        fills: [{ type: "SOLID", color: "#000000", opacity: 1 }],
      },
    ],
    segments: [
      {
        ...plain,
        start: 3,
        end: 7,
        characters: "bold",
        fontName: bold,
        fills: [{ type: "SOLID", color: "#ff0000", opacity: 1 }],
      },
    ],
  });
  expect(perChar("fontName")).toEqual([regular, regular, regular, bold, bold, bold, bold]);
});

test("applies every other property to the range", async () => {
  await run(["1:1"], {
    start: 0,
    end: 2,
    fontSize: 24,
    lineHeightPx: 30,
    letterSpacingPx: 1.5,
    textCase: "UPPER",
    textDecoration: "UNDERLINE",
    hyperlink: "https://example.com/",
  });
  const styled: CharStyle = {
    ...plain,
    fontSize: 24,
    lineHeight: { unit: "PIXELS", value: 30 },
    letterSpacing: { unit: "PIXELS", value: 1.5 },
    textCase: "UPPER",
    textDecoration: "UNDERLINE",
    hyperlink: { type: "URL", value: "https://example.com/" },
  };
  expect(greeting.chars).toEqual([styled, styled, plain, plain, plain, plain, plain]);
});

test("covers the whole text by default, and can reset line height and links", async () => {
  greeting = textNode("1:1", "Hi", {
    0: {
      ...plain,
      lineHeight: { unit: "PIXELS", value: 40 },
      hyperlink: { type: "URL", value: "https://example.com/" },
    },
  });
  nodes[0] = greeting;
  await run(["1:1"], {
    lineHeightPx: "AUTO",
    hyperlink: null,
    fillHex: "#00FF00",
    fillOpacity: 0.5,
  });
  const green: Paint[] = [{ type: "SOLID", color: { r: 0, g: 1, b: 0 }, opacity: 0.5 }];
  expect(greeting.chars).toEqual([
    { ...plain, fills: green },
    { ...plain, fills: green },
  ]);
});

test("links a text style by name and lets the other fields override it", async () => {
  await run(["1:1"], {
    start: 0,
    end: 2,
    textStyleId: "Heading/H1",
    fontStyle: "Italic",
    fontSize: 20,
  });
  expect(greeting.chars[0]).toEqual({
    ...plain,
    textStyleId: "S:heading,",
    fontName: { family: "Playfair", style: "Italic" },
    fontSize: 20,
  });
  expect(greeting.chars[2]).toEqual(plain);
});

test("asks for both font fields when the range mixes fonts", async () => {
  greeting = textNode("1:1", "Hi", { 1: { ...plain, fontName: bold } });
  nodes[0] = greeting;
  await expect(run(["1:1"], { fontStyle: "Regular" })).rejects.toThrow(
    "set_text_range_style: characters 0-2 of 1:1 mix fonts; pass both fontFamily and fontStyle"
  );
  await run(["1:1"], { fontFamily: "Playfair", fontStyle: "Bold" });
  expect(perChar("fontName")).toEqual([heading.fontName, heading.fontName]);
});

test("changes nothing when a font is missing", async () => {
  await expect(
    run(["1:1"], { textStyleId: "Heading/H1", fontFamily: "Inter", fontStyle: "Ultra" })
  ).rejects.toThrow('Font "Inter Ultra" is not available');
  expect(greeting.chars).toEqual([plain, plain, plain, plain, plain, plain, plain]);
});

test("reports the font it used when the style name differs only in spacing", async () => {
  expect(await run(["1:1"], { end: 2, fontStyle: "SemiBold" })).toMatchObject({
    fontFallback: { requested: "Inter SemiBold", used: "Inter Semi Bold" },
  });
});

test("rejects a range that does not fit the text", async () => {
  await expect(run(["1:1"], { start: 5, end: 8, fontSize: 20 })).rejects.toThrow(
    "set_text_range_style: characters 5-8 do not fit 1:1, which has 7 characters"
  );
  await expect(run(["1:1"], { start: 7, fontSize: 20 })).rejects.toThrow(
    "characters 7-7 do not fit 1:1"
  );
});

test("reports nodes without text in a batch and still styles the others", async () => {
  expect(await run(["1:9", "1:1"], { end: 2, fontSize: 20 })).toMatchObject({
    updatedCount: 1,
    failedCount: 1,
    results: [{ nodeId: "1:9" }, { nodeId: "1:1", start: 0, end: 2 }],
  });
  expect(perChar("fontSize")).toEqual([20, 20, 16, 16, 16, 16, 16]);
});

test("styles FigJam sticky text, but not with a text style", async () => {
  const sticky = { id: "2:1", type: "STICKY", name: "Note", text: greeting };
  nodes.push(sticky);
  Object.assign(figma, { editorType: "figjam" });
  expect(await run(["2:1"], { end: 2, fontSize: 20 })).toMatchObject({ nodeId: "2:1" });
  expect(perChar("fontSize")).toEqual([20, 20, 16, 16, 16, 16, 16]);
  await expect(run(["2:1"], { textStyleId: "Heading/H1" })).rejects.toThrow(
    "set_text_range_style with textStyleId is only available in Figma Design"
  );
});
