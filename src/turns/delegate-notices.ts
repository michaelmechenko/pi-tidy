/**
 * Background notices, hung back on the call that launched them. A delegate
 * names that call directly; a job receipt instead names a launch result.
 *
 * billion-context's `acp_delegate` launches a run in the background and, when
 * it ends, sends `billion-context:delegate-notification`. By then the turn that
 * launched it may be long folded, and a newer prompt may sit in between: in
 * place, the notice reads as something that happened now, with nothing tying it
 * to the work it reports on. Each run in `details.runs` names the tool call
 * that launched it (`originToolCallId`), so the notice is drawn under that call
 * instead, as a row like a background job's, and the turn's summary counts it.
 *
 * Presentation only. The message stays where it is in the session and in the
 * model's context; only where it is drawn moves:
 *
 * - The launching call draws it, and marks it drawn for this frame. pi renders
 *   the transcript top to bottom, and the call always comes before its notice,
 *   so by the time the notice's own component renders it knows whether to draw
 *   nothing. A call that is not drawn at all — compacted away, on another
 *   branch, or folding is off — claims nothing, and the notice stays in place.
 * - A notice whose runs were launched in different turns, or by a call tidy
 *   never saw, stays in place too.
 * - A run launched from inside a program (`codemode`) names the program's nested
 *   call (`<id>/3`). The call that ran the program stands in for it, once that
 *   call's result has said which nested calls it made.
 */

import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clipToWidth } from "../draw/frame-draw.ts";
import { TOOL_ICONS } from "../draw/icons.ts";
import { liveSlot } from "../live.ts";
import { DELEGATE_NOTICE, noticeBodyText, noticeLabel, record as fields, type NoticeLabel, type NoticeView } from "../messages/extension-notice.ts";
import { tmuxReceipt, type Receipt } from "../messages/job-receipts.ts";
import { foldJobReceipts } from "../tools/background-jobs.ts";
import type { ThemeLike } from "../theme-access.ts";
import { turnOptions, turnStore, type Turn } from "./turn-state.ts";

/** One run a notice reports on. */
interface DelegateRun {
  runId: string;
  status: string;
  /** The tool call that launched it, when billion-context knew. */
  origin?: string;
}

export interface DelegateNotice {
  /** Stable across a reload: the message's time and the runs it reports. */
  key: string;
  timestamp: number;
  view: NoticeView;
  runs: DelegateRun[];
  receipt?: Receipt;
}

interface Registry {
  byKey: Map<string, DelegateNotice>;
  /** Bumped whenever a notice is added: the summaries and anchors key on it. */
  revision: number;
}

const registry = liveSlot<Registry>("delegate-notices", { byKey: new Map(), revision: 0 });
/** Notices a launching call drew this frame, so their own components draw nothing. */
const claimed = liveSlot("delegate-notices-claimed", new Set<string>());
/** Which notices the reader opened, by key: a reload builds new message objects. */
const opened = liveSlot("delegate-notices-open", new Map<string, boolean>());

type Fields = Record<string, unknown>;
const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** The notice a custom message is, or undefined when it is not one Tidy can place. */
function readNotice(message: unknown): DelegateNotice | undefined {
  const record = fields(message);
  if (record?.customType !== DELEGATE_NOTICE) return undefined;
  const details = fields(record.details);
  if (details?.version !== 1 || !Array.isArray(details.runs)) return undefined;
  const runs: DelegateRun[] = [];
  for (const entry of details.runs) {
    const run = fields(entry);
    const runId = text(run?.runId);
    const status = text(run?.status);
    if (!runId || !status) return undefined;
    const origin = text(run?.originToolCallId);
    runs.push({ runId, status, ...(origin ? { origin } : {}) });
  }
  if (runs.length === 0) return undefined;
  const timestamp = typeof record.timestamp === "number" ? record.timestamp : 0;
  const label = noticeLabel(record) ?? {};
  const view = { label, body: noticeBodyText(record, label) };
  return { key: `${timestamp}:${runs.map((run) => run.runId).join(",")}`, timestamp, view, runs };
}

// Message framing and job folding are independent switches. A disabled frame
// must not leave a second copy under the launching tool.
export const noticeFrames = liveSlot("notice-frames", true);
export const receiptPlacement = liveSlot<"launch" | "batch">("receipt-placement", "launch");

// On /reload Pi rebuilds the chat *before* session_start. Remember only entries
// Pi actually rendered, not arbitrary UI-only data found on the branch.
const renderedEntries = liveSlot("notice-entries", new WeakMap<object, Receipt[]>());

export function noteReceiptEntry(entry: Fields, items: Receipt[]): void {
  renderedEntries.get().set(entry, items);
  const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : entry.timestamp;
  for (const item of items) noteReceipt(item, typeof at === "number" ? at : 0);
}

function noteReceipt(receipt: Receipt, timestamp: number): DelegateNotice {
  return remember({ key: receipt.key, timestamp, receipt, runs: [], view: receipt });
}

function remember(notice: DelegateNotice): DelegateNotice {
  const state = registry.get();
  if (!state.byKey.has(notice.key)) {
    state.byKey.set(notice.key, notice);
    state.revision++;
  }
  return state.byKey.get(notice.key)!;
}

/** Index a notice: from the session on load, from pi's events, and from its own render. */
export function noteDelegateNotice(message: unknown): DelegateNotice | undefined {
  const receipt = tmuxReceipt(message);
  if (receipt) {
    const timestamp = fields(message)?.timestamp;
    return noteReceipt(receipt, typeof timestamp === "number" ? timestamp : 0);
  }
  const notice = readNotice(message);
  return notice && remember(notice);
}

/** Start over from a branch's entries: a new session, a reload, or another branch. */
export function resetDelegateNotices(entries: readonly unknown[] = []): void {
  registry.set({ byKey: new Map(), revision: 0 });
  claimed.set(new Set());
  anchors.set(undefined);
  for (const entry of entries) {
    const record = fields(entry);
    // A stored custom message is an entry of its own, its fields on the entry.
    if (record?.type === "custom") {
      const items = renderedEntries.get().get(record);
      if (items) noteReceiptEntry(record, items);
    } else if (record?.type === "custom_message") {
      noteDelegateNotice({ ...record, timestamp: typeof record.timestamp === "string" ? Date.parse(record.timestamp) : record.timestamp });
    }
  }
}

/** Every change to the notices, as one number. */
export function delegateRevision(): number {
  const store = turnStore.get();
  return registry.get().revision + store.launches.revision + store.parentOf.size;
}

/** The call on screen that launched a run: its own, or the one that ran its program. */
function launcher(origin: string): string {
  return turnStore.get().parentOf.get(origin) ?? origin;
}

const anchors = liveSlot<{ revision: number; store: object; on: boolean; jobs: boolean; byCall: Map<string, DelegateNotice[]> } | undefined>(
  "delegate-notice-anchors",
  undefined,
);

/**
 * Which call each notice hangs under. All of a notice's runs have to have been
 * launched in one turn; it then hangs under the last of their calls, which is
 * where that turn's work on them ended. Anything else stays where it arrived.
 */
function anchorMap(): Map<string, DelegateNotice[]> {
  const state = registry.get();
  const store = turnStore.get();
  const on = turnOptions.get().collapseTurns !== "off" && noticeFrames.get();
  const jobs = receiptPlacement.get() === "launch" && foldJobReceipts();
  const revision = delegateRevision();
  const cached = anchors.get();
  if (cached && cached.revision === revision && cached.store === store && cached.on === on && cached.jobs === jobs) return cached.byCall;
  const byCall = new Map<string, DelegateNotice[]>();
  if (on) {
    const owners = jobs ? store.launches.ownersFor(state.byKey.values()) : undefined;
    for (const notice of [...state.byKey.values()].sort((a, b) => a.timestamp - b.timestamp)) {
      const origins = notice.receipt
        ? [owners?.get(notice.key)]
        : notice.runs.map((run) => run.origin && launcher(run.origin));
      if (origins.some((origin) => origin === undefined)) continue;
      const turns = new Set(origins.map((origin) => store.byTool.get(origin!)));
      const [turn] = turns;
      if (turns.size !== 1 || !turn) continue;
      const ids = [...turn.tools.keys()];
      const last = origins.reduce((best, origin) => (ids.indexOf(origin!) > ids.indexOf(best!) ? origin : best), origins[0]);
      const list = byCall.get(last!) ?? [];
      list.push(notice);
      byCall.set(last!, list);
    }
  }
  // A notice that only just arrived may belong to a call already indexed: the
  // store keeps the same object, so the revision is what says it moved.
  anchors.set({ revision, store, on, jobs, byCall });
  return byCall;
}

/** Only claim once the tool successfully drew its rows (or its folded summary). */
export function noticesForCall(toolCallId: string | undefined): DelegateNotice[] {
  return toolCallId ? anchorMap().get(toolCallId) ?? [] : [];
}

export function claimNotices(toolCallId: string | undefined): DelegateNotice[] {
  const list = noticesForCall(toolCallId);
  for (const notice of list) claimed.get().add(notice.key);
  return list;
}

/** A duplicate receipt can occur twice on a branch. Both copies must check the
 * same claim, which expires before the next top-to-bottom chat render. */
let summaries = new WeakSet<Turn>();

export function beginNoticeFrame(): void {
  claimed.get().clear();
  summaries = new WeakSet();
}

export function noteSummary(turn: Turn): void {
  summaries.add(turn);
}

export function claimFoldedNotices(id: string | undefined): void {
  const turn = id && turnStore.get().byTool.get(id);
  if (turn && summaries.has(turn)) claimNotices(id);
}

export function receiptClaimed(receipt: Receipt): boolean {
  return claimed.get().has(receipt.key);
}

export function takeClaim(message: unknown): boolean {
  const receipt = tmuxReceipt(message);
  if (receipt) return receiptClaimed(receipt);
  const notice = noteDelegateNotice(message);
  return notice ? claimed.get().delete(notice.key) : false;
}

// ═══════════════════════════════════════════════════════════════════════════
// The turn's count
// ═══════════════════════════════════════════════════════════════════════════

export interface DelegateCounts {
  completed: number;
  failed: number;
  /** Cancelled, or any status the summary has no word of its own for. */
  other: number;
}

/**
 * How the runs this turn launched ended, one count per run however many notices
 * reported it: the latest notice of a run says how it ended.
 */
export function delegateCounts(turn: Turn): DelegateCounts {
  const latest = new Map<string, string>();
  for (const notice of [...registry.get().byKey.values()].filter(n => n.runs.length).sort((a, b) => a.timestamp - b.timestamp)) {
    for (const run of notice.runs) if (run.origin && turn.tools.has(launcher(run.origin))) latest.set(run.runId, run.status);
  }
  for (const receipt of turnReceipts(turn, "subagent")) latest.set(receipt.key, receipt.outcome);
  const counts = { completed: 0, failed: 0, other: 0 };
  for (const status of latest.values()) {
    if (status === "completed") counts.completed++;
    else if (status === "failed") counts.failed++;
    else counts.other++;
  }
  return counts;
}

export function turnReceipts(turn: Turn, source: Receipt["source"]): Receipt[] {
  const receipts: Receipt[] = [];
  const anchors = anchorMap();
  for (const id of turn.tools.keys()) {
    for (const notice of anchors.get(id) ?? []) {
      if (notice.receipt?.source === source) receipts.push(notice.receipt);
    }
  }
  return receipts;
}

// ═══════════════════════════════════════════════════════════════════════════
// The rows under the call
// ═══════════════════════════════════════════════════════════════════════════

export interface NoticeRows {
  rows: string[];
  /** Each notice's rows, so a click finds the notice it landed on. */
  spans: Array<{ from: number; to: number; key: string }>;
}

const wrapped = new WeakMap<NoticeView, { width: number; lines: string[] }>();
function receiptLines(view: NoticeView, width: number): string[] {
  const cached = wrapped.get(view);
  if (cached?.width === width) return cached.lines;
  const lines = wrapTextWithAnsi(view.body.trim(), width);
  wrapped.set(view, { width, lines });
  return lines;
}

function glyph(label: NoticeLabel, theme: ThemeLike): string {
  if (label.tone === "error") return theme.fg("error", "✗");
  if (label.tone === "warning") return theme.fg("warning", "⊘");
  if (label.tone === "success") return theme.fg("success", "✓");
  return theme.fg("muted", "·");
}

/**
 * The notices as rows under their call: `▸ ✓ 󰡉 researcher completed`, and a
 * click opens the text billion-context sent, in full. `onlyFailures` is a
 * folded group: like a job's row, a failure keeps its row under the header, and
 * the rest wait for the group to open.
 */
export function noticeRows(
  notices: readonly Pick<DelegateNotice, "key" | "view">[],
  theme: ThemeLike,
  options: { width: number; pad: string; icons: boolean; onlyFailures: boolean; expanded?: ReadonlySet<string> },
): NoticeRows {
  const rows: string[] = [];
  const spans: NoticeRows["spans"] = [];
  // On narrow screens prefer the status and output to a wide arguments column.
  const pad = visibleWidth(options.pad) + 12 <= options.width ? options.pad : "";
  const room = Math.max(1, options.width - visibleWidth(pad) - 4);
  for (const notice of notices) {
    const { view } = notice;
    const { label } = view;
    if (options.onlyFailures && label.tone !== "error") continue;
    const open = options.expanded?.has(notice.key) ?? opened.get().get(notice.key) === true;
    const from = rows.length;
    const icon = options.icons ? `${theme.fg(label.tone ?? "muted", TOOL_ICONS[view.icon ?? "subagent"]!)} ` : "";
    const words = [label.name ?? "", label.status ? theme.fg(label.tone ?? "muted", label.status) : ""].filter(Boolean).join(" ");
    const head = `${theme.fg("accent", open ? "▾" : "▸")} ${glyph(label, theme)} ${icon}${words || theme.fg("muted", "sub-agent")}`;
    rows.push(clipToWidth(`${pad}${head}`, options.width, "…"));
    if (open) {
      const lines = view.plain
        ? receiptLines(view, room)
        : new Markdown(view.body.trim(), 0, 0, getMarkdownTheme(), { color: (line: string) => theme.fg("customMessageText", line) }).render(room);
      for (const line of lines) rows.push(clipToWidth(`${pad}    ${line}`, options.width, "…"));
    }
    spans.push({ from, to: rows.length - 1, key: notice.key });
  }
  return { rows, spans };
}

/** Open or shut one notice's text. */
export function toggleNotice(key: string): void {
  const state = opened.get();
  state.set(key, !(state.get(key) === true));
}
