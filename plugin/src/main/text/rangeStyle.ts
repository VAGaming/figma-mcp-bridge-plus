import { serializePaints, solidPaint } from "../appearance/paints";
import { runBatch } from "../batch";
import { requireFigmaDesign } from "../figma/editor";
import type { OperationInput } from "../registry";
import { createStyleResolver } from "../styles/resolve";
import { loadFontsForText, loadFontWithFallback } from "./fonts";
import { getTextTargetById } from "./targets";
import type { TextTarget } from "./targets";

const TOOL_NAME = "set_text_range_style";

type RangeParams = OperationInput<typeof TOOL_NAME>["params"];
type CharacterRange = { start: number; end: number };

const findTextStyle = async (ref: string): Promise<TextStyle> => {
  requireFigmaDesign(`${TOOL_NAME} with textStyleId`);
  const style = await createStyleResolver(TOOL_NAME)(ref, "TEXT");
  if (style.type !== "TEXT") throw new Error(`${TOOL_NAME}: "${ref}" is not a text style`);
  return style;
};

/** Loads the requested font, taking an omitted family or style from the font the range will have. */
const loadRangeFont = async (
  { fontFamily, fontStyle }: RangeParams,
  current: FontName | PluginAPI["mixed"],
  describeRange: string
) => {
  if (fontFamily === undefined && fontStyle === undefined) return undefined;
  const base = typeof current === "symbol" ? undefined : current;
  const family = fontFamily ?? base?.family;
  const style = fontStyle ?? base?.style;
  if (family === undefined || style === undefined) {
    throw new Error(`${TOOL_NAME}: ${describeRange} mix fonts; pass both fontFamily and fontStyle`);
  }
  const { font, substituted } = await loadFontWithFallback(family, style);
  return {
    font,
    fallback: substituted
      ? { requested: `${family} ${style}`, used: `${font.family} ${font.style}` }
      : undefined,
  };
};

const readSegments = (text: TextTarget["text"], { start, end }: CharacterRange) =>
  text
    .getStyledTextSegments(
      [
        "fontName",
        "fontSize",
        "fills",
        "textDecoration",
        "textCase",
        "letterSpacing",
        "lineHeight",
        "textStyleId",
        "hyperlink",
      ],
      start,
      end
    )
    .map((segment) => ({ ...segment, fills: serializePaints(segment.fills) }));

const applyProperties = (
  text: TextTarget["text"],
  { start, end }: CharacterRange,
  params: RangeParams
) => {
  const { fontSize, fillHex, textDecoration, textCase, letterSpacingPx, lineHeightPx, hyperlink } =
    params;
  if (fontSize !== undefined) text.setRangeFontSize(start, end, fontSize);
  if (fillHex !== undefined) {
    text.setRangeFills(start, end, [solidPaint(fillHex, params.fillOpacity)]);
  }
  if (textDecoration !== undefined) text.setRangeTextDecoration(start, end, textDecoration);
  if (textCase !== undefined) text.setRangeTextCase(start, end, textCase);
  if (letterSpacingPx !== undefined) {
    text.setRangeLetterSpacing(start, end, { unit: "PIXELS", value: letterSpacingPx });
  }
  if (lineHeightPx !== undefined) {
    text.setRangeLineHeight(
      start,
      end,
      lineHeightPx === "AUTO" ? { unit: "AUTO" } : { unit: "PIXELS", value: lineHeightPx }
    );
  }
  if (hyperlink !== undefined) {
    text.setRangeHyperlink(
      start,
      end,
      hyperlink === null ? null : { type: "URL", value: hyperlink }
    );
  }
};

/** Styles characters `start` (inclusive) to `end` (exclusive) of each text node. */
export const setTextRangeStyle = async ({ nodeIds, params }: OperationInput<typeof TOOL_NAME>) => {
  const textStyle =
    params.textStyleId === undefined ? undefined : await findTextStyle(params.textStyleId);

  return runBatch(TOOL_NAME, nodeIds, async (nodeId) => {
    const { node, text } = await getTextTargetById(nodeId, TOOL_NAME);
    const { length } = text.characters;
    const range = { start: params.start ?? 0, end: params.end ?? length };
    const describeRange = `characters ${range.start}-${range.end}`;
    if (range.start >= range.end || range.end > length) {
      throw new Error(
        `${TOOL_NAME}: ${describeRange} do not fit ${nodeId}, which has ${length} characters`
      );
    }

    // Load every font first, so a missing one cannot leave the range half styled.
    await loadFontsForText(text);
    if (textStyle) await figma.loadFontAsync(textStyle.fontName);
    const loaded = await loadRangeFont(
      params,
      textStyle?.fontName ?? text.getRangeFontName(range.start, range.end),
      `${describeRange} of ${nodeId}`
    );

    const previousSegments = readSegments(text, range);
    if (textStyle) await text.setRangeTextStyleIdAsync(range.start, range.end, textStyle.id);
    if (loaded) text.setRangeFontName(range.start, range.end, loaded.font);
    applyProperties(text, range, params);

    return {
      nodeId: node.id,
      nodeName: node.name,
      ...range,
      previousSegments,
      segments: readSegments(text, range),
      ...(loaded?.fallback ? { fontFallback: loaded.fallback } : {}),
    };
  });
};
