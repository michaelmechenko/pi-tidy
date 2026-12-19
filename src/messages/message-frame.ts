/**
 * Rounded transparent frames for the message boxes pi draws outside tool
 * calls: compaction / branch summaries, extension custom messages and your
 * messages. In the "rail" style the same boxes lose their sides and corners.
 *
 * Options live in global slots (see live.ts): every call updates them, and only
 * the first one installs the prototype patches, so a `/reload` with different
 * settings — including `frameMessages: false` — takes effect without a restart.
 */

import {
  BranchSummaryMessageComponent,
  CompactionSummaryMessageComponent,
  CustomMessageComponent,
  getMarkdownTheme,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Markdown, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  alignedInset,
  blankEdges,
  clipToWidth,
  DASHED_FRAME,
  DOTTED_FRAME,
  drawFrame,
  formatMessageTime,
  type HeaderStyle,
  italicDim,
  labeledTopBorder,
  type MessageAlign,
  messageHeader,
  sameLines,
  stripBackgroundFills,
  trimBlankEdges,
  trimTrailingSpaces,
  visibleText,
} from "../draw/frame-draw.ts";
import { paint } from "../draw/paint.ts";
import { MESSAGE_ICONS, TOOL_ICONS } from "../draw/icons.ts";
import { foldKey, foldsOn, recordFoldOutput, withFolds } from "../fold-targets.ts";
import { dottedToolBorders, liveSlot, optionsRevision, tidyEnabled } from "../live.ts";
import { inlineNotice, noticeBodyText, noticeLabel, noticeText, type NoticeView } from "./extension-notice.ts";
import { tmuxReceipt } from "./job-receipts.ts";
import { noticeOpen, noticeRun, noticeSummary } from "./notice-fold.ts";
import { noticeFrames, takeClaim } from "../turns/delegate-notices.ts";
import { getTheme, type ThemeLike } from "../theme-access.ts";
import { installUserMessageTimes, USER_MESSAGE_TIME } from "./user-message.ts";

// ═══════════════════════════════════════════════════════════════════════════
// Message boxes (compaction / branch summary)
// ═══════════════════════════════════════════════════════════════════════════

interface MessageBoxInternals {
  children: Array<{ render(width: number): string[] }>;
  message?: object;
  expanded: boolean;
  setExpanded(expanded: boolean): void;
  render(width: number): string[];
  __msgFrameCache?: { width: number; sample: string; revision: number; lines: string[]; out: string[] };
}

interface MessageBoxOptions {
  enabled: boolean;
  borderColors: { compaction: string; branch: string };
  icons: boolean;
}

const messageOptions = liveSlot<MessageBoxOptions | undefined>("message-box-options", undefined);

/**
 * Compaction and branch-summary boxes are plain `Box`es
 * with a filled `customMessageBg` background — ToolExecutionComponent never
 * sees them, so the tool frame patch leaves them in pi's default style. They
 * get the same rounded, transparent frame here, each drawn in its own color
 * from `borderColors` to keep them distinct from the tool state colors and
 * from each other. Children are rendered directly, skipping the Box's
 * background fill and padding, so the frame is the only chrome; on any
 * mismatch the original Box render runs.
 *
 * `enabled: false` leaves pi's drawing alone; its summaries still fold.
 */
export function patchMessageBoxes(
  borderColors: { compaction: string; branch: string },
  icons = false,
  enabled = true,
): void {
  messageOptions.set({ enabled, borderColors, icons });
  for (const [cls, kind] of [
    [CompactionSummaryMessageComponent, "compaction"],
    [BranchSummaryMessageComponent, "branch"],
  ] as const) {
    const proto = cls.prototype as unknown as MessageBoxInternals & { __toolboxFramed?: boolean };
    if (proto.__toolboxFramed) continue;
    proto.__toolboxFramed = true;

    const originalRender = proto.render;
    const icon = MESSAGE_ICONS[kind];

    function renderSummary(this: MessageBoxInternals, width: number): string[] {
      const options = messageOptions.get();
      const theme = getTheme();
      if (!tidyEnabled.get()) return originalRender.call(this, width);
      const tag = (out: string[], row: number) => row < out.length ? withFolds(out, [{
        key: foldKey(this.message ?? this, kind), row, toggle: () => this.setExpanded(!this.expanded),
      }]) : out;
      const native = () => {
        const rows = originalRender.call(this, width);
        return tag(rows, blankEdges(rows).start);
      };
      if (!theme || !options?.enabled) return native();
      try {
        const { icons } = options;
        const borderColor = options.borderColors[kind];
        const w = Math.max(4, width);
        // Frame + one cell of horizontal padding on each side (+2 for the icon).
        const contentWidth = Math.max(1, icons ? w - 6 : w - 4);
        const content: string[] = [];
        for (const child of this.children) {
          for (const line of child.render(contentWidth)) {
            content.push(stripBackgroundFills(line));
          }
        }
        if (content.length === 0) return [];
        // The border color escape acts as a theme sample — a theme switch
        // with identical content must not hit the cache.
        const sample = theme.fg(borderColor, "·");
        const cache = this.__msgFrameCache;
        const revision = optionsRevision();
        if (
          cache &&
          cache.width === w &&
          cache.sample === sample &&
          cache.revision === revision &&
          sameLines(cache.lines, content)
        )
          return cache.out;
        // pi draws the kind label on a row of its own above the body
        // (`[branch]`, `[compaction]`). That row is a title, not
        // content, so it goes into the top border and the `Spacer(1)` under it
        // goes with it — the border is the separation now.
        const lifted = content[0] !== undefined && visibleText(content[0]).trim() === `[${kind}]`
          ? trimTrailingSpaces(content[0]).trim()
          : "";
        const body = lifted ? trimBlankEdges(content.slice(1)) : content;
        const label = lifted && icons ? `${theme.fg(borderColor, icon)} ${lifted}` : lifted;
        const padded = body.map((line, i) => (icons && i === 0 && !label ? ` ${icon} ${line}` : ` ${line}`));
        // No blank row above the frame: pi puts a `Spacer(1)` in front of a
        // compaction and branch box already (interactive-mode), and the
        // border is a separation in itself. A second row read as a stray gap
        // (issue #29).
        const out = drawFrame(padded, w, theme, borderColor);
        if (label) out[0] = labeledTopBorder(w, theme, borderColor, clipToWidth(label, Math.max(1, w - 6)));
        this.__msgFrameCache = { width: w, sample, revision, lines: content, out: tag(out, label ? 0 : 1) };
        return out;
      } catch {
        return native();
      }
    }
    proto.render = function (this: MessageBoxInternals, width: number): string[] {
      return recordFoldOutput(this, renderSummary.call(this, width));
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Container boxes (user messages / extension custom messages)
// ═══════════════════════════════════════════════════════════════════════════

// OSC 133 zone markers UserMessageComponent puts on its first/last line —
// terminals use them for prompt navigation, so the framed output keeps them
// in the same positions.
const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

interface ContainerBoxInternals {
  children: Array<{ render(width: number): string[] }>;
  message?: Parameters<typeof noticeLabel>[0];
  _expanded?: boolean;
  /** CustomMessageComponent's default box; absent on UserMessageComponent. */
  box?: { render(width: number): string[] };
  /** Set when an extension renderer supplies its own styled component. */
  customComponent?: CustomRender;
  render(width: number): string[];
  /** Where the extension component's rows ended up inside the frame we drew. */
  __customFrame?: { target: CustomRender; top: number; trimTop: number; inset: number; width: number; height: number; rows: number };
  /** Map pointer coordinates back to pi's original user Markdown layout. */
  __userFrame?: { x: number; bodyWidth: number; width: number; height: number; trimTop: number; rows: number };
  /** A notice Tidy drew itself: the rows a click on it may land on. */
  __noticeFrame?: { rows: number; toggle: () => void };
  __msgFrameCache?: { width: number; sample: string; revision: number; labelMinute: number; labelTime: number | undefined; lines: string[]; out: string[] };
}

interface CustomRender {
  render(width: number): string[];
  handleMouse?(event: unknown): unknown;
}

/**
 * User and extension custom messages are `Container`s whose visible box is an
 * inner `Box` with a filled background. The frame replaces that chrome: the
 * inner box renders one frame-width narrower, its background fills and
 * vertical padding rows are stripped, and the rounded border takes over —
 * the box's own horizontal padding is kept as the insets.
 */
export interface ContainerBoxOptions {
  icons?: boolean;
  /**
   * Draw your messages too (`userMessageStyle` is not "off"). While false, this
   * patch leaves UserMessageComponent alone (and is not installed if it never was).
   */
  includeUser?: boolean;
  /** Your messages are a rail (`userMessageStyle: "rail"`), whatever `tidy.style` is. */
  userOpen?: boolean;
  /** Align the framed user message and its label; other message kinds stay left. */
  userAlign?: MessageAlign;
  /** The widest a framed user message's text gets: `"auto"`, a fraction of the width, or columns. */
  userMaxWidth?: number | "auto";
  /** The user message's edges take the whole width instead of hugging its text (#92). */
  userFill?: boolean;
  userCenterBody?: boolean;
  userTopColor?: string;
  userTopRule?: boolean;
  userDashedBorder?: boolean;
  /** Text for the top edge, independent of icons. */
  userLabel?: string;
  /** The framed user message's time next to its label or icon. */
  userTime?: boolean;
  /** `tidy.messageTimeFormat`. */
  timeFormat?: string;
  /** `tidy.messageHeaderStyle`. */
  headerStyle?: HeaderStyle;
  /**
   * `frameMessages`: false turns the installed patches into pass-throughs for every
   * kind but the user message, which `includeUser` decides alone.
   */
  enabled?: boolean;
}

interface ResolvedContainerOptions {
  enabled: boolean;
  borderColors: { user: string; custom: string };
  icons: boolean;
  includeUser: boolean;
  userOpen: boolean;
  userAlign: MessageAlign;
  userMaxWidth: number | "auto";
  userFill: boolean;
  userCenterBody: boolean;
  userTopColor?: string;
  userTopRule: boolean;
  userDashedBorder: boolean;
  userLabel: string;
  userTime: boolean;
  timeFormat: string;
  headerStyle: HeaderStyle;
}

const containerOptions = liveSlot<ResolvedContainerOptions | undefined>("container-box-options", undefined);

/**
 * A user message's frame hugs its text: a one-word prompt gets a small box
 * instead of a full-width one, and a long one still stops at the full width, or
 * at `userMessageMaxWidth` when that is narrower. The text keeps the one-cell
 * inset it has on the left on its right as well.
 * The box stays wider than its label: `╭─ ` and ` ─╮` alone leave the top border
 * a stub on each side, which reads as a cramped label and not as a border (#49).
 */
function hugContent(content: string[], width: number, labelWidth: number): { lines: string[]; width: number; widest: number } {
  const lines = content.map(trimTrailingSpaces);
  const widest = lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
  const floor = labelWidth > 0 ? labelWidth + 10 : 0;
  return { lines, widest, width: Math.min(width, Math.max(widest + 3, floor)) };
}

/**
 * How wide a framed user message's text renders, in cells: everything inside the
 * border by default, otherwise the `userMessageMaxWidth` cap. A cap below 1 is a
 * fraction of the width pi gave the message. The frame then hugs the wrapped
 * text, and `hugContent` still keeps room for the label.
 */
function userTextWidth(maxWidth: number | "auto", width: number): number {
  const inside = width - 2;
  if (maxWidth === "auto") return inside;
  const columns = maxWidth <= 1 ? maxWidth * width : maxWidth;
  return Math.max(1, Math.min(inside, Math.floor(columns)));
}

/** Rows of a notice's own text shown before it is opened. */
const NOTICE_LINES = 1;
/** Markdown costs more than the frame around it, so its rows are kept per message. */
const noticeBodies = new WeakMap<object, { key: string; lines: readonly string[] }>();

/** The notice's own text as rows, before choosing the preview or the full body. */
function noticeBody(message: object, width: number, theme: ThemeLike, view: NoticeView): readonly string[] {
  const text = view.body.trim();
  if (!text) return [];
  const key = `${width}:${view.plain}:${text}`;
  const cached = noticeBodies.get(message);
  if (cached?.key === key) return cached.lines;
  const lines = view.plain ? wrapTextWithAnsi(text, width) : new Markdown(text, 0, 0, getMarkdownTheme(), { color: (line: string) => theme.fg("customMessageText", line) }).render(width);
  noticeBodies.set(message, { key, lines });
  return lines;
}

/**
 * A notice Tidy draws itself: `╭─ <icon> worker needs attention ─╮`, the text
 * the model read as the body, and a click that opens the rest of it. The
 * extension's own component is not drawn — its first row is the label that just
 * went into the border, and its `(ctrl+o to expand)` was chrome Tidy does not
 * put on a row that is already a header.
 */
function frameNotice(
  component: ContainerBoxInternals,
  view: NoticeView,
  width: number,
  live: ResolvedContainerOptions,
  theme: ThemeLike,
): string[] {
  const { icons } = live;
  const notice = view.label;
  const tone = notice.tone ?? live.borderColors.custom;
  const w = Math.max(4, width);
  const contentWidth = Math.max(1, w - 4);
  const message = component.message ?? component;
  const global = component._expanded === true;
  const saved = noticeOpen.get(message);
  if (saved && saved.global !== global) noticeOpen.delete(message);
  const isOpen = () => noticeOpen.get(message)?.open ?? global;
  const toggle = () => { noticeOpen.set(message, { global, open: !isOpen() }); };
  const run = noticeRun(component);
  const owner = run?.owner === component;
  let header: string | undefined;
  if (run && owner) {
    run.open = isOpen();
    run.toggle = toggle;
    header = noticeSummary(run, theme, width, notice.tone === "warning");
    run.drawn = true;
    if (!run.open) {
      component.__noticeFrame = { rows: 1, toggle };
      return withFolds([header], [{ key: foldKey(message, "notice"), row: 0, toggle }]);
    }
  } else if (run?.drawn && !run.open) return [];

  const rows = noticeBody(message, contentWidth, theme, view);
  const body = run?.open || isOpen() ? rows : rows.slice(0, NOTICE_LINES);
  const label = [
    icons ? theme.fg(tone, view.icon === "custom" ? MESSAGE_ICONS.custom : TOOL_ICONS[view.icon ?? "subagent"]!) : "",
    notice.name ?? "",
    notice.status ? theme.fg(tone, notice.status) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const clipped = clipToWidth(label, Math.max(1, w - (icons ? 7 : 6)));
  const type = component.message?.customType;
  const dotted = dottedToolBorders.get() && (!!view.fold || (typeof type === "string" && type.startsWith("subagent")));
  const edge = dotted ? "muted" : tone;
  const stroke = dotted ? DOTTED_FRAME : undefined;
  const out = drawFrame(body.map((line) => ` ${line}`), w, theme, edge, undefined, undefined, stroke);
  // The glyph fills the cell the width table gives it, so the label is one cell
  // wider than measured whenever it leads with one.
  out[0] = labeledTopBorder(w, theme, edge, clipped, "left", 1, visibleWidth(clipped) + (icons ? 1 : 0), undefined, stroke);
  if (header !== undefined) out.unshift(header);
  component.__noticeFrame = { rows: out.length, toggle: run?.toggle ?? toggle };
  if (run?.drawn && !owner) return out;
  return owner || rows.length > NOTICE_LINES ? withFolds(out, [{ key: foldKey(message, "notice"), row: 0, toggle }]) : out;
}

function clickNotice(notice: NonNullable<ContainerBoxInternals["__noticeFrame"]>, event: any) {
  if (event?.y < 0 || event?.y >= notice.rows || event?.type !== "click") return;
  if ((event.button !== "left" && event.button !== 0) || event.shift || event.alt || event.ctrl || (event.clickCount ?? 1) !== 1) return;
  notice.toggle();
  return { handled: true, render: true };
}

/** CustomEntryComponent isn't exported. Decorate only the instance Pi actually
 * inserted. Its spacer is part of the instance, so a claimed entry takes zero rows. */
export function frameEntry(
  component: ContainerBoxInternals & { handleMouse?(event: unknown): unknown },
  view: () => NoticeView | undefined,
): void {
  const render = component.render;
  const mouse = component.handleMouse;
  component.render = function (width) {
    this.__noticeFrame = undefined;
    const live = containerOptions.get();
    const theme = getTheme();
    if (framing(live, false) && tidyEnabled.get() && theme && this.customComponent) {
      try {
        const notice = view();
        return recordFoldOutput(this, notice ? frameNotice(this, notice, width, live, theme) : []);
      } catch {
        this.__noticeFrame = undefined;
      }
    }
    return recordFoldOutput(this, render.call(this, width));
  };
  component.handleMouse = function (event) {
    if (this.__noticeFrame && tidyEnabled.get() && containerOptions.get()?.enabled) return clickNotice(this.__noticeFrame, event);
    return mouse?.call(this, event);
  };
}

function customKindIcon(component: ContainerBoxInternals, icons: boolean): string {
  if (!icons) return "";
  const type = (component as unknown as { message?: { customType?: unknown } }).message?.customType;
  // pi-subagents names its fourteen notice types `subagent-…`/`subagent_…`; the
  // rest are extensions with no glyph of their own, and get the custom one.
  return typeof type === "string" && type.startsWith("subagent") ? TOOL_ICONS.subagent! : MESSAGE_ICONS.custom;
}

/** A row carrying a kitty or iTerm2 image, as pi-tui's `isImageLine` (not exported) tells them. */
function isImageRow(row: string): boolean {
  return row.includes("\x1b_G") || row.includes("\x1b]1337;File=");
}

/**
 * Frame a message whose body an extension renderer drew.
 *
 * The rows are the extension's, so they keep their own ordering and are only
 * trimmed of the blank edges its box wanted around itself — the frame is the
 * separation now. The component renders one frame narrower than the row it
 * lands on, and everything inside it moved down one row and right two cells,
 * which is what `customMouse` maps back.
 */
function frameCustom(
  component: ContainerBoxInternals,
  custom: CustomRender,
  width: number,
  live: ResolvedContainerOptions,
  theme: ThemeLike,
): string[] {
  const { icons } = live;
  const borderColor = live.borderColors.custom;
  const w = Math.max(4, width);
  // Two sides and two insets. The icon sits on the border, not in the body.
  const contentWidth = Math.max(1, w - 4);
  const raw = custom.render(contentWidth);
  let start = 0;
  let end = raw.length;
  // An image's blank rows are the room it is drawn into, below its row in kitty
  // and above it in iTerm2: trimmed, the image spills over the rows around the
  // frame (#91). A body with an image keeps every row it drew.
  if (!raw.some(isImageRow)) {
    while (start < end && visibleText(raw[start]!).trim() === "") start++;
    while (end > start && visibleText(raw[end - 1]!).trim() === "") end--;
  }
  const content = raw.slice(start, end);
  component.__customFrame = content.length
    ? { target: custom, top: 1, trimTop: start, inset: 2, width: contentWidth, height: raw.length, rows: content.length }
    : undefined;
  if (content.length === 0) return [];
  const out = drawFrame(content.map((line) => ` ${line}`), w, theme, borderColor);
  const glyph = customKindIcon(component, icons);
  if (glyph) out[0] = labeledTopBorder(w, theme, borderColor, theme.fg(borderColor, glyph));
  return withFolds(out, foldsOn(raw)
    .filter((target) => target.row >= start && target.row < end)
    .map((target) => ({ ...target, row: target.row - start + 1 })));

}

export function patchContainerBoxes(
  borderColors: { user: string; custom: string },
  options: ContainerBoxOptions = {},
): void {
  const {
    icons = false, includeUser = false, userOpen = false, enabled = true, userAlign = "left",
    userMaxWidth = "auto", userFill = false, userCenterBody = false, userTopColor,
    userTopRule = false, userDashedBorder = false, userLabel = "", userTime = true,
    timeFormat = "auto", headerStyle = "inline",
  } = options;
  noticeFrames.set(enabled);
  containerOptions.set({
    enabled, borderColors, icons, includeUser, userOpen, userAlign, userMaxWidth, userFill,
    userCenterBody, userTopColor, userTopRule, userDashedBorder, userLabel, userTime, timeFormat, headerStyle,
  });
  if (!enabled && !includeUser) return;
  if (includeUser) installUserMessageTimes();

  const patch = (cls: { prototype: unknown }, kind: "user" | "custom") => {
    const proto = cls.prototype as ContainerBoxInternals & { __toolboxFramed?: boolean };
    if (proto.__toolboxFramed) return;
    proto.__toolboxFramed = true;

    const originalRender = proto.render;
    const icon = MESSAGE_ICONS[kind];
    const isUserMessage = kind === "user";

    proto.render = function (this: ContainerBoxInternals, width: number): string[] {
      this.__noticeFrame = undefined;
      const live = containerOptions.get();
      const theme = getTheme();
      if (!theme || !framing(live, isUserMessage) || !tidyEnabled.get()) {
        return originalRender.call(this, width);
      }
      try {
        // pi-subagents' notices are drawn from the message itself: the label in
        // the border, the text the model read as the body. Its own component is
        // not drawn — the first row of it is that label, and its
        // `(ctrl+o to expand)` was chrome on a row that is already a header.
        const message = this.message;
        // A sub-agent notice the call that launched it already drew this frame
        // (delegate-notices.ts): drawn there, it is not drawn twice.
        if (takeClaim(message)) {
          this.__customFrame = undefined;
          return [];
        }
        const view = tmuxReceipt(message) ?? inlineNotice(message);
        if (view) {
          this.__customFrame = undefined;
          return frameNotice(this, view, width, live, theme);
        }
        const notice = noticeLabel(message);
        // A notice with nothing to say keeps its renderer: an empty frame would
        // hide whatever its rows were.
        if (notice && (notice.name || notice.status || noticeText(message).trim())) {
          this.__customFrame = undefined;
          return frameNotice(this, { label: notice, body: noticeBodyText(message, notice) }, width, live, theme);
        }
        // Everything else: the extension owns the rows, Tidy owns the frame around
        // them. Its fills go and its blank edges are trimmed, and its kind goes in
        // the top border instead of the `[type]` row pi's own box would draw.
        const custom = this.customComponent;
        if (custom && typeof custom.render === "function") {
          // Unknown Intercom shapes already draw a frame. Keep Pi's native layout
          // and mouse routing; a second frame would crowd its preview.
          if (message?.customType === "intercom_message") {
            this.__customFrame = undefined;
            return originalRender.call(this, width);
          }
          return frameCustom(this, custom, width, live, theme);
        }
        const box = this.box ?? this.children[0];
        if (!box) return originalRender.call(this, width);

        const { icons } = live;
        const align = isUserMessage ? live.userAlign : "left";
        const borderColor = live.borderColors[kind];
        const showHeader = isUserMessage && (icons || !!live.userLabel);
        const userTime = showHeader && live.userTime ? (this as any)[USER_MESSAGE_TIME] : undefined;
        // The clock is painted into the border every frame, but its text only
        // changes when the day it belongs to rolls over. Key the cache on the
        // minute the label was built for and format the two dates on a miss,
        // not on every rendered row.
        const labelMinute = typeof userTime === "number" ? Math.floor(Date.now() / 60_000) : 0;
        const w = Math.max(4, width);
        // A custom message's icon takes two cells of its first row; rendering
        // the box narrower keeps every line lossless. A user message carries
        // its icon in the label instead, and its text stops at its own cap.
        const iconInRow = icons && !isUserMessage;
        const boxWidth = isUserMessage ? userTextWidth(live.userMaxWidth, w) : w - 2;
        const raw = box.render(iconInRow ? w - 4 : boxWidth).map(stripBackgroundFills);
        const { start, end } = blankEdges(raw);
        let content = start === 0 && end === raw.length ? raw : raw.slice(start, end);
        if (content.length === 0) {
          this.__userFrame = undefined;
          return [];
        }
        // A custom message's `[type]` row is a title too, and goes into the top
        // border with the spacer under it. Only the custom kind: a user
        // message's first row is its own text, which may well be a bare
        // `[word]`, and a label there would be the user's, not ours.
        const customType = (this as any).message?.customType;
        const labelText = !isUserMessage && typeof customType === "string" ? `[${customType}]` : "";
        const lifted = labelText && visibleText(content[0]).trim() === labelText ? trimTrailingSpaces(content[0]).trim() : "";
        if (lifted) content = trimBlankEdges(content.slice(1));
        if (iconInRow && !lifted) content[0] = ` ${icon} ${content[0].replace(/^ +/, "")}`;
        const label = lifted && icons ? `${theme.fg(borderColor, icon)} ${lifted}` : lifted;

        const topColor = isUserMessage && live.userTopColor ? live.userTopColor : borderColor;
        const sample = theme.fg(borderColor, "·")
          + (topColor !== borderColor ? paint(theme, topColor, "·") : "")
          + (showHeader && live.userLabel ? theme.fg("accent", "·") : "")
          + (typeof userTime === "number" ? theme.fg("dim", "·") : "");
        const cache = this.__msgFrameCache;
        const revision = optionsRevision();
        if (
          cache &&
          cache.width === w &&
          cache.sample === sample &&
          cache.revision === revision &&
          cache.labelMinute === labelMinute &&
          cache.labelTime === userTime &&
          (!isUserMessage || (this.__userFrame?.trimTop === start && this.__userFrame.height === raw.length)) &&
          sameLines(cache.lines, content)
        )
          return cache.out;

        const stroke = isUserMessage && live.userDashedBorder ? DASHED_FRAME : undefined;
        const header = showHeader
          ? messageHeader(
              theme,
              topColor,
              live.userLabel
                ? theme.fg("accent", icons ? `${icon} ${live.userLabel}` : live.userLabel)
                : theme.fg(borderColor, icon),
              typeof userTime === "number" ? italicDim(theme, formatMessageTime(userTime, live.timeFormat)) : "",
              live.headerStyle,
              w,
              stroke,
            )
          : undefined;

        // A leading blank row separates the box from the transcript above it.
        // Custom messages need it: pi adds no spacer of its own there. A user
        // message gets a `Spacer(1)` from pi already, and its top border is a
        // separation in itself, so a second row reads as a stray gap.
        let out: string[];
        if (isUserMessage) {
          // The label belongs to the frame, so the text copies without it.
          const framed = hugContent(content, w, visibleWidth(header?.label ?? ""));
          const frameWidth = live.userFill ? w : framed.width;
          // Pi's box already includes a one-cell left inset. Center the longest
          // line once, not each row. Keep wrapping and the child's coordinates native.
          const center = live.userCenterBody && live.userFill && live.userOpen;
          const offset = center ? Math.max(0, Math.floor((w - framed.widest - 3) / 2)) : 0;
          // End the transparent margin before Pi's inset so clean copy can
          // distinguish it from authored spaces, including on wrapped rows.
          const margin = center ? " ".repeat(offset) + "\x1b[49m" : "";
          const body = margin ? framed.lines.map(line => margin + line) : framed.lines;
          const frame = drawFrame(body, frameWidth, theme, borderColor, undefined, live.userOpen, stroke, topColor);
          if (header) frame[0] = labeledTopBorder(frameWidth, theme, topColor, header.label, align, header.lead, undefined, live.userOpen, stroke);
          const indent = " ".repeat(alignedInset(w - frameWidth, align));
          this.__userFrame = {
            x: indent.length + 1 + offset,
            bodyWidth: Math.min(center ? framed.widest : frameWidth - 2, boxWidth),
            width: boxWidth, height: raw.length, trimTop: start, rows: framed.lines.length,
          };
          out = indent ? frame.map((line) => indent + line) : frame;
          if (live.userTopRule && !live.userDashedBorder && !live.userOpen && !live.userFill) {
            const remaining = w - visibleWidth(out[0]!);
            if (remaining > 0) out[0] += paint(theme, topColor, "╌".repeat(remaining));
          }
        } else {
          const framed = drawFrame(content, w, theme, borderColor);
          if (label) framed[0] = labeledTopBorder(w, theme, borderColor, clipToWidth(label, Math.max(1, w - 6)));
          out = ["", ...framed];
        }
        if (isUserMessage) {
          out[0] = OSC133_ZONE_START + out[0];
          out[out.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + out[out.length - 1];
        }
        this.__msgFrameCache = { width: w, sample, revision, labelMinute, labelTime: userTime, lines: content, out };
        return out;
      } catch {
        this.__userFrame = undefined;
        this.__customFrame = undefined;
        return originalRender.call(this, width);
      }
    };

    // The rows inside the frame are the extension's, and the border moved them
    // down one row and right two cells. pi's own handler would measure the
    // child, not the frame, so without this a click lands a row above what it
    // points at, and its column is off by the border.
    const inheritedMouse = (proto as unknown as { handleMouse?: (event: any) => unknown }).handleMouse;
    (proto as unknown as Record<string, unknown>).handleMouse = function (this: ContainerBoxInternals, event: any) {
      const live = containerOptions.get();
      if (!framing(live, isUserMessage) || !tidyEnabled.get()) return inheritedMouse?.call(this, event);
      // A notice Tidy drew has no component under the pointer: the whole frame
      // is the switch, and the rows are its own.
      const notice = this.__noticeFrame;
      if (notice) return clickNotice(notice, event);
      const user = this.__userFrame;
      if (isUserMessage && user) {
        const x = event.x - user.x;
        const y = event.y - 1; // top edge
        if (x < 0 || x >= user.bodyWidth || y < 0 || y >= user.rows) return undefined;
        return inheritedMouse?.call(this, { ...event, x, y: y + user.trimTop, width: user.width, height: user.height });
      }
      const geometry = this.__customFrame;
      const inside = geometry && event?.y >= geometry.top && event.y < geometry.top + geometry.rows;
      if (!geometry || !inside || typeof geometry.target.handleMouse !== "function") {
        return inheritedMouse?.call(this, event);
      }
      return geometry.target.handleMouse({
        ...event,
        x: event.x - geometry.inset,
        y: event.y - geometry.top + geometry.trimTop,
        width: geometry.width,
        height: geometry.height,
      });
    };
  };

  if (includeUser) patch(UserMessageComponent, "user");
  if (enabled) patch(CustomMessageComponent, "custom");
}

/**
 * Whether this kind is drawn now. Your message follows its own style
 * (`userMessageStyle`); `frameMessages` decides for everything else.
 */
function framing(live: ResolvedContainerOptions | undefined, user: boolean): live is ResolvedContainerOptions {
  return !!live && (user ? live.includeUser : live.enabled);
}
