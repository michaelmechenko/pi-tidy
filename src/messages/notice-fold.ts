import { visibleWidth } from "@earendil-works/pi-tui";
import { clipToWidth, DOTTED_FRAME } from "../draw/frame-draw.ts";
import type { ThemeLike } from "../theme-access.ts";
import { compactNotices, tidyEnabled } from "../live.ts";
import { noticeFrames } from "../turns/delegate-notices.ts";
import { hasText, type TurnMessage } from "../turns/turn-state.ts";
import type { NoticeView } from "./extension-notice.ts";

type Notice = NonNullable<NoticeView["fold"]>;
interface Member {
  notice: Notice;
  run?: NoticeRun;
}

interface NoticeRun {
  owner: object;
  notice: Notice;
  count: number;
  requested: boolean;
  // Followers only disappear once their owner has actually drawn the summary.
  drawn: boolean;
  open: boolean;
  toggle?: () => void;
}

const members = new WeakMap<object, Member>();
/** Pi keeps message objects across component rebuilds. Entries use the component itself. */
export const noticeOpen = new WeakMap<object, { global: boolean; open: boolean }>();

export function registerNotice(child: object, view: NoticeView): void {
  if (view.fold) members.set(child, { notice: view.fold });
}

export function noticeRun(child: object): NoticeRun | undefined {
  return compactNotices.get() ? members.get(child)?.run : undefined;
}

export function noticeSummary(run: NoticeRun, theme: ThemeLike, width: number, unverified: boolean): string {
  const title = `${run.open ? "▾" : "▸"} ${run.notice.kind} ×${run.count}`;
  const flags = [unverified && "unverified", run.requested && "reply requested"].filter(Boolean).join(" · ");
  const line = theme.fg("muted", title) + (flags ? theme.fg("warning", " · " + flags) : "");
  const spare = width - visibleWidth(line);
  if (spare < 2) return clipToWidth(line, width);
  return line + theme.fg("muted", " " + DOTTED_FRAME.horizontal.repeat(spare - 1));
}

/** Walk the actual chat backwards: a streaming reply may have an entry spliced
 * before it, and the most recent notice may have arrived while Pi was idle.
 * Intervening children break adjacency but don't count as assistant text. */
export function prepareNotices(children: readonly object[]): void {
  if (!compactNotices.get() || !tidyEnabled.get() || !noticeFrames.get()) return;
  let preview = true;
  let run: NoticeRun | undefined;
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i] as { lastMessage?: TurnMessage; message?: object; _expanded?: boolean };
    const member = members.get(child);
    if (!member) {
      run = undefined;
      if (preview && child.lastMessage?.role === "assistant" && hasText(child.lastMessage)) preview = false;
      continue;
    }
    if (preview) {
      preview = false;
      member.run = undefined;
      continue;
    }
    const { notice } = member;
    if (!run || run.notice.kind !== notice.kind || run.notice.sender !== notice.sender) {
      run = { owner: child, notice, count: 0, requested: false, drawn: false, open: false };
    }
    run.owner = child;
    run.count++;
    run.requested ||= !!notice.replyRequested;
    member.run = run;
    // Leave a manually opened preview or summary at the head of its own run.
    const saved = noticeOpen.get(child.message ?? child);
    if (saved?.open && saved.global === (child._expanded === true)) run = undefined;
  }
}
