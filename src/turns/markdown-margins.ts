import { Markdown } from "@earendil-works/pi-tui";
import { liveSlot } from "../live.ts";

export type MarkdownMargins = readonly (number | undefined)[];
const recorded = liveSlot("markdown-margin-rows", new WeakMap<readonly string[], MarkdownMargins>()).get();

export function markdownMargin(child: unknown): number | undefined {
  if (!(child instanceof Markdown)) return;
  // Pi's Markdown owns the symmetric gutter. Don't guess from a line's
  // spaces: those can include list/code indentation or width fill.
  const padding = (child as unknown as { paddingX?: number }).paddingX;
  return typeof padding === "number" && Number.isSafeInteger(padding) && padding >= 0 ? padding : undefined;
}

export function recordMarkdownMargins(lines: readonly string[], margins: MarkdownMargins): void {
  recorded.set(lines, margins);
}

export function replyMarkdownMargins(lines: readonly string[], component: unknown): MarkdownMargins {
  const mapped = recorded.get(lines);
  if (mapped) return mapped;
  // Unwrapped native rendering holds the child rows from this same pass.
  const container = (component as { contentContainer?: { childLines?: {
    children?: readonly unknown[];
    parts?: readonly (readonly string[])[];
  } } }).contentContainer?.childLines;
  const { children, parts } = container ?? {};
  if (!children || !parts || parts.reduce((sum, part) => sum + part.length, 0) !== lines.length) return [];
  return parts.flatMap((part, index) => Array<number | undefined>(part.length).fill(markdownMargin(children[index])));
}
