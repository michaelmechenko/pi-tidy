import { InteractiveMode, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, type KeyId, type ScrollView, type TuiAltScreen } from "@earendil-works/pi-tui";
import { foldsOn, type FoldTarget } from "./fold-targets.ts";
import { tidyEnabled } from "./live.ts";
import { getTheme } from "./theme-access.ts";
import { rawIndexOfVisible, visibleText } from "./draw/frame-draw.ts";

interface Viewport {
  top: number;
  height: number;
}

/** Ordered by document row, including headers above and below the viewport. */
export function nextFold(
  folds: readonly FoldTarget[], selected: object | undefined, direction: -1 | 1, viewport: Viewport,
): FoldTarget | undefined {
  const index = folds.findIndex((fold) => fold.key === selected);
  if (index >= 0) return folds[index + direction] ?? folds[index];
  const bottom = viewport.top + viewport.height;
  const onScreen = (fold: FoldTarget) => fold.row >= viewport.top && fold.row < bottom;
  if (direction > 0) return folds.find(onScreen) ?? folds.find((fold) => fold.row >= bottom);
  for (let i = folds.length - 1; i >= 0; i--) {
    if (folds[i]!.row < bottom) return folds[i];
  }
}

export function revealTop(row: number, { top, height }: Viewport, contextAbove = 0): number {
  if (height <= 0) return top;
  const first = Math.max(0, row - Math.min(contextAbove, height - 1));
  if (first < top) return first;
  if (row >= top + height) return row - height + 1;
  return top;
}

export function keepFold(previous: readonly FoldTarget[], current: readonly FoldTarget[], key: object | undefined): FoldTarget | undefined {
  if (!key) return;
  const same = current.find((fold) => fold.key === key);
  if (same) return same;
  const lost = previous.find((fold) => fold.key === key);
  if (!lost) return;
  for (let parent = lost.parent; parent;) {
    const stillThere = current.find((fold) => fold.key === parent);
    if (stillThere) return stillThere;
    parent = previous.find((fold) => fold.key === parent)?.parent;
  }
  // A folded turn can suppress an entire group of separate render components.
  // Fall back to surviving neighbors from the old document, not stale offsets.
  const keys = new Map(current.map((fold) => [fold.key, fold]));
  const index = previous.indexOf(lost);
  for (let offset = 1; offset < previous.length; offset++) {
    const nearby = keys.get(previous[index - offset]?.key) ?? keys.get(previous[index + offset]?.key);
    if (nearby) return nearby;
  }
  return current.reduce<FoldTarget | undefined>((best, fold) =>
    !best || Math.abs(fold.row - lost.row) < Math.abs(best.row - lost.row) ? fold : best, undefined);
}

// On Pi 1.6, the document and chat are stock Containers. Their layout records
// already contain every child's rendered lines, including offscreen ones. Read
// those records rather than calling render twice or embedding anchors in text.
interface ContainerLayout {
  width: number;
  children: readonly object[];
  parts: readonly (readonly string[])[];
  lines: readonly string[];
}
interface TranscriptContainer {
  childLines?: ContainerLayout;
  render(width: number): readonly string[];
}
interface InteractiveHost {
  renderer?: TuiAltScreen;
  editor?: object;
  transcriptScrollView?: ScrollView;
  documentContainer?: TranscriptContainer;
  chatContainer?: TranscriptContainer;
  keybindings?: { getEffectiveConfig(): Record<string, string | string[]> };
  session?: { extensionRunner?: { getShortcuts(bindings: Record<string, string | string[]>): ReadonlyMap<string, unknown> } };
}

function locateFolds(document: TranscriptContainer, chat: TranscriptContainer, width: number): FoldTarget[] | undefined {
  const root = document.childLines;
  const inner = chat.childLines;
  if (root?.width !== width || inner?.width !== width ||
      !Array.isArray(root.children) || !Array.isArray(inner.children) ||
      !Array.isArray(root.parts) || !Array.isArray(inner.parts) || !Array.isArray(inner.lines)) return;
  const chatIndex = root.children.indexOf(chat);
  if (chatIndex < 0 || root.parts[chatIndex]?.length !== inner.lines.length) return;
  let row = 0;
  for (let i = 0; i < chatIndex; i++) row += root.parts[i]!.length;
  const folds: FoldTarget[] = [];
  for (const [index, part] of inner.parts.entries()) {
    for (const fold of foldsOn(part, inner.children[index])) {
      if (fold.row >= 0 && fold.row < part.length) folds.push({ ...fold, row: row + fold.row });
    }
    row += part.length;
  }
  return folds.sort((a, b) => a.row - b.row);
}

function viewport(scroll: ScrollView, anchored = false): Viewport {
  // Pi may paint its jump-to-latest chip over the viewport's last row when
  // follow-end is off. Don't place the active header behind that chip.
  const reserve = scroll.followEnd && (anchored || !scroll.isFollowingEnd) && scroll.viewportHeight > 1 ? 1 : 0;
  return { top: scroll.scrollTop, height: scroll.viewportHeight - reserve };
}

export function highlightFold(line: string, foreground: string): string {
  const plain = visibleText(line);
  // Start at a disclosure glyph after the gutter, not one inside a filename.
  // Tool headers without a glyph start at their horizontal rule (or title),
  // after any number of enclosing vertical rails, joints and spaces.
  const gutter = /^[ │┃├└┼┬─╭╰╷╵┊╎]*(?=[▸▾▶])/.exec(plain) ?? /^[ │┃├└┼┬╭╰╷╵┊╎]*/.exec(plain)!;
  const start = rawIndexOfVisible(line, gutter[0].length);
  if (start < 0) return line;
  const prefix = line.slice(0, start);
  // Retain the renderer's styles but reapply the selection after inline SGR.
  const body = line.slice(prefix.length);
  const tail = /(?:\x1b\[[\d;:]*m| )*$/.exec(body)![0];
  const text = body.slice(0, body.length - tail.length);
  if (!text) return line;
  const style = `\x1b[4m${foreground}`;
  return `${prefix}${style}${text.replace(/\x1b\[[\d;:]*m/g, (sgr) => sgr + style)}\x1b[24;39m${tail}`;
}

const contextHost = Symbol.for("pi-tidy:fold-navigation-host");
interface InteractivePrototype {
  createExtensionUIContext?: () => Record<string, unknown>;
  [contextHost]?: WeakMap<object, InteractiveHost>;
}

// The input listener and ScrollView API are native; only discovery of the
// document, editor and their layout records is private and feature-detected.
function interactiveHosts(): WeakMap<object, InteractiveHost> | undefined {
  const proto = (InteractiveMode as unknown as { prototype?: InteractivePrototype })?.prototype;
  const create = proto?.createExtensionUIContext;
  if (!proto || typeof create !== "function") return;
  if (proto[contextHost]) return proto[contextHost];
  const hosts = proto[contextHost] = new WeakMap<object, InteractiveHost>();
  proto.createExtensionUIContext = function (this: InteractiveHost) {
    const ui = create.call(this);
    if (typeof ui.onTerminalInput === "function") hosts.set(ui.onTerminalInput, this);
    return ui;
  };
  return hosts;
}

function attach(host: InteractiveHost, subscribe: (listener: (data: string) => { consume: true } | undefined) => () => void) {
  const { documentContainer: document, chatContainer: chat, transcriptScrollView: scroll } = host;
  if (!document || typeof document.render !== "function" || !chat || typeof scroll?.scrollTo !== "function") return;
  const render = document.render;
  // Don't preempt explicitly configured Pi actions or another extension's
  // shortcut just because fullscreen listeners run before the editor.
  const bindings = host.keybindings?.getEffectiveConfig?.() ?? {};
  const claimed = [...Object.values(bindings).flat(), ...host.session?.extensionRunner?.getShortcuts?.(bindings).keys() ?? []];
  let folds: FoldTarget[] | undefined;
  let selected: object | undefined;
  let anchoring = false;
  let observedTop: number | undefined;
  let pending = false;
  let closed = false;
  let painted: { base: readonly string[]; row: number; foreground: string; lines: readonly string[] } | undefined;

  const clear = () => {
    if (selected) host.renderer?.requestRender();
    selected = undefined;
    anchoring = false;
    observedTop = undefined;
    painted = undefined;
  };

  const noticeManualScroll = () => {
    if (!selected || (observedTop === scroll.scrollTop && !(anchoring && scroll.isFollowingEnd))) return;
    anchoring = false;
    observedTop = scroll.scrollTop;
    const row = folds?.find((fold) => fold.key === selected)?.row;
    const { top, height } = viewport(scroll);
    if (row !== undefined && (row < top || row >= top + height)) clear();
  };

  const wrapped = function (this: TranscriptContainer, width: number): readonly string[] {
    const lines = render.call(this, width);
    const ui = host.renderer;
    if (!ui || ui.mode !== "fullscreen" || !tidyEnabled.get()) {
      folds = undefined;
      clear();
      return lines;
    }
    // Scroll-only paints can bypass the document wrapper. Check the native
    // viewport here and before input; never jump back to a fold scrolled away.
    noticeManualScroll();
    const current = locateFolds(document, chat, width);
    const header = current && keepFold(folds ?? [], current, selected);
    folds = current;
    selected = header?.key;
    if (!header) {
      anchoring = false;
      painted = undefined;
      return lines;
    }
    if (anchoring && !pending) {
      // The host computes the fixed input height and clamps scroll after this
      // document render. Use that viewport, not its height from the prior frame.
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (closed || !anchoring || selected !== header.key || host.renderer !== ui) return;
        scroll.scrollTo(revealTop(header.row, viewport(scroll, true), header.contextAbove), { disableFollow: true });
        observedTop = scroll.scrollTop;
      });
    }
    const line = lines[header.row];
    if (line === undefined) return lines;
    const foreground = getTheme()?.fg("warning", " ").split(" ", 1)[0] ?? "";
    if (painted?.base === lines && painted.row === header.row && painted.foreground === foreground) return painted.lines;
    const marked = [...lines];
    marked[header.row] = highlightFold(line, foreground);
    painted = { base: lines, row: header.row, foreground, lines: marked };
    return marked;
  };
  document.render = wrapped;

  const unsubscribe = subscribe((data) => {
    const ui = host.renderer;
    if (!ui || ui.mode !== "fullscreen" || !tidyEnabled.get() || !folds ||
        typeof ui.getFocusedComponent !== "function" || typeof ui.hasOverlay !== "function" ||
        typeof ui.renderNow !== "function") return;
    const focus = ui.getFocusedComponent();
    if (!focus || focus !== host.editor || focus.capturesViewportInput || ui.hasOverlay()) return;
    const prev = matchesKey(data, "ctrl+shift+k");
    const next = matchesKey(data, "ctrl+shift+j");
    const toggle = matchesKey(data, "ctrl+shift+enter");
    if (!prev && !next && !toggle) {
      if (matchesKey(data, "escape")) clear(); // Pi must still see Escape.
      return;
    }
    if (claimed.some((key) => matchesKey(data, key as KeyId))) return;
    if (isKeyRelease(data) || (toggle && isKeyRepeat(data))) return { consume: true };
    noticeManualScroll();
    const header = toggle ? folds.find((fold) => fold.key === selected) : nextFold(folds, selected, prev ? -1 : 1, viewport(scroll));
    if (header) {
      selected = header.key;
      anchoring = true;
      scroll.scrollTo(revealTop(header.row, viewport(scroll, true), header.contextAbove), { disableFollow: true });
      observedTop = scroll.scrollTop;
      if (toggle) {
        header.toggle();
        // A subsequent input packet must see the current fold tree, never
        // a child that this action just hid. Commit a normal host frame now.
        ui.renderNow();
      } else ui.requestRender();
    }
    // Also consume an exact toggle with no selection, never submit the draft.
    return { consume: true };
  });
  return { clear, close() {
    closed = true;
    unsubscribe();
    clear();
    if (document.render === wrapped) document.render = render;
  } };
}

export function installFoldNavigation(pi: ExtensionAPI): void {
  const hosts = interactiveHosts();
  if (!hosts) return;
  let navigation: ReturnType<typeof attach>;
  pi.on("session_start", (_event, ctx) => {
    navigation?.close();
    const subscribe = ctx.ui.onTerminalInput;
    const host = subscribe && hosts.get(subscribe);
    navigation = host && attach(host, subscribe.bind(ctx.ui));
  });
  pi.on("session_shutdown", () => { navigation?.close(); navigation = undefined; });
  pi.on("session_tree", () => navigation?.clear());
  pi.on("input", () => { navigation?.clear(); });
}
