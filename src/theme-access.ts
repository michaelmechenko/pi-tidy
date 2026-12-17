/**
 * Access to pi's global theme singleton.
 *
 * The theme lives on globalThis (pi shares it across module loaders), but the
 * `theme` proxy itself is not part of the package's public exports — only the
 * `Theme` class is. Reading the well-known symbol is the supported-in-practice
 * way for an extension to reach the live instance outside a render callback.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as tui from "@earendil-works/pi-tui";
import { settingsPath } from "./config.ts";

const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");

export interface ThemeLike {
  readonly name?: string;
  readonly sourcePath?: string;
  readonly colors?: { readonly customMessageBg: tui.Color };
  /** Pi resolves this from the theme declaration or its colours; absent on older hosts. */
  readonly appearance?: "light" | "dark";
  fg(color: string, text: string): string;
  bold(text: string): string;
  /** Present on the live theme; every built-in theme implements it. */
  bg?(color: string, text: string): string;
  italic?(text: string): string;
  /** `"truecolor"` or `"256color"`; absent on test fixtures. */
  getColorMode?(): string;
}

export function getTheme(): ThemeLike | undefined {
  return (globalThis as Record<symbol, ThemeLike | undefined>)[THEME_KEY];
}

// Pi exposes the reply color, but the canvas lives in the theme file's export section.
// Named themes loaded directly (rather than through the registry) lack sourcePath,
// and the file name in settings need not match the theme's internal name.
function pageBackground(theme: ThemeLike): tui.Color | undefined {
  try {
    let path = theme.sourcePath;
    if (!path) {
      if (!theme.name) return;
      const settings = settingsPath();
      const name = JSON.parse(readFileSync(settings, "utf8")).theme;
      if (typeof name !== "string" || !name || /[/\\]/.test(name)) return;
      path = join(dirname(settings), "themes", name + ".json");
    }
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (theme.name && data.name !== theme.name) return;
    const page = data.export?.pageBg;
    if (page != null) return tui.parseColor(data.vars?.[page] ?? page);
  } catch {
    // Built-in, unavailable or invalid theme files use the appearance fallback.
  }
}

const codeFills = new WeakMap<ThemeLike, { reply: tui.Color; mode: string; fill: string }>();

/** Theme instances are replaced on reload. Never read the theme file per frame. */
export function codeBackground(theme: ThemeLike): string | undefined {
  const reply = theme.colors?.customMessageBg;
  if (!reply || !tui.mixColors) return;
  const mode = theme.getColorMode?.() === "256color" ? "256color" : "truecolor";
  const cached = codeFills.get(theme);
  if (cached?.reply === reply && cached.mode === mode) return cached.fill;
  const page = pageBackground(theme);
  const canvas = page ?? tui.parseColor(theme.appearance === "light" ? "#ffffff" : "#000000");
  const fill = tui.backgroundAnsi(tui.mixColors(reply, canvas, page ? 0.5 : 0.2, "srgb"), mode);
  codeFills.set(theme, { reply, mode, fill });
  return fill;
}
