import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";

const originals = new WeakMap<MarkdownTheme, MarkdownTheme>();

/** Only direct message text, not thinking, tool previews or a shared Markdown theme.
 * Pi's hr callback receives the rule at its final width, even inside lists and quotes. */
export function styleMessageRules(children: readonly unknown[] | undefined, enabled: boolean): void {
  if (!children) return;
  for (const child of children) {
    if (!(child instanceof Markdown)) continue;
    const markdown = child as unknown as { theme?: MarkdownTheme };
    const theme = markdown.theme;
    if (typeof theme?.hr !== "function") continue;
    const original = originals.get(theme);
    if (original) {
      if (enabled) continue;
      markdown.theme = original;
    } else {
      if (!enabled) continue;
      markdown.theme = { ...theme, hr: (line) => theme.hr(line.replaceAll("─", "-")) };
      originals.set(markdown.theme, theme);
    }
    child.invalidate();
  }
}
