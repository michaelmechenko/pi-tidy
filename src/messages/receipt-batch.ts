/** Group the actual transcript children, not session records: Pi can insert an
 * entry before a streaming reply, and some custom entries never render at all. */
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { clipToWidth } from "../draw/frame-draw.ts";
import { foldKey, recordFoldOutput, withFolds, type FoldTarget } from "../fold-targets.ts";
import { getTheme, type ThemeLike } from "../theme-access.ts";
import { tidyEnabled } from "../live.ts";
import { foldJobReceipts } from "../tools/background-jobs.ts";
import { noticeFrames, noticeRows, receiptPlacement } from "../turns/delegate-notices.ts";
import type { Receipt } from "./job-receipts.ts";

interface Member {
  items: Receipt[];
  owner?: Member;
  batch: Map<string, Receipt>;
  drawn: boolean;
}

const members = new WeakMap<Component, Member>();

function batching(): boolean {
  return tidyEnabled.get() && noticeFrames.get() && receiptPlacement.get() === "batch" && foldJobReceipts();
}

/** Called before Pi renders the chat top to bottom. A non-receipt breaks the
 * batch. No chat child, spacer or session entry is ever moved or removed. */
export function prepareBatches(children: readonly Component[]): void {
  if (!batching()) return;
  let owner: Member | undefined;
  for (const child of children) {
    const member = members.get(child);
    if (!member) {
      owner = undefined;
      continue;
    }
    if (!owner) {
      owner = member;
      owner.batch.clear();
      owner.drawn = false;
    }
    member.owner = owner;
    for (const item of member.items) owner.batch.set(item.key, item);
  }
}

export function registerReceipts(child: Component & { _expanded?: boolean }, items: Receipt[]): void {
  // The compact tmux label only has the short id. Keep the full id available
  // when expanded even if the original launch isn't in this transcript.
  const member: Member = {
    items: items.map(item => item.source === "tmux" ? { ...item, body: `Job: ${item.jobId}\n${item.body}` } : item),
    batch: new Map(), drawn: false,
  };
  members.set(child, member);
  const render = child.render.bind(child);
  const mouse = child.handleMouse?.bind(child);
  const expanded = new Set<string>();
  let global = child._expanded === true;
  let open = global;
  let targets: FoldTarget[] = [];
  const toggle = () => { open = !open; };

  child.render = (width) => {
    targets = [];
    const { owner } = member;
    if (!owner || !batching()) return render(width);
    if (owner !== member) return owner.drawn ? recordFoldOutput(child, []) : render(width);

    owner.drawn = false;
    const theme = getTheme();
    if (!theme || width <= 0) return render(width);
    if (global !== (child._expanded === true)) {
      global = child._expanded === true;
      open = global;
    }
    try {
      const root = foldKey(child, "batch");
      const lines = [summary(owner.batch, open, theme, width)];
      targets.push({ key: root, row: 0, toggle });
      if (open) {
        const notices = [...owner.batch.values()]
          .sort((a, b) => Number(b.outcome === "failed") - Number(a.outcome === "failed"))
          .map(view => ({ key: view.key, view }));
        const { rows, spans } = noticeRows(notices, theme, { width, pad: "  ", icons: false, onlyFailures: false, expanded });
        for (const row of rows) lines.push(row);
        for (const { from, key } of spans) {
          targets.push({
            key: foldKey(child, key), parent: root, row: 1 + from,
            toggle: () => { if (expanded.has(key)) expanded.delete(key); else expanded.add(key); },
          });
        }
      }
      const output = withFolds(lines, targets, child);
      owner.drawn = true;
      return output;
    } catch {
      // Let every member render normally if the summary cannot represent it.
      targets = [];
      return render(width);
    }
  };
  child.handleMouse = event => {
    if (!targets.length || !batching()) return mouse?.(event);
    if (event.type !== "click" || event.button !== "left" || event.ctrl || event.alt || event.shift || (event.clickCount ?? 1) !== 1) return;
    // The content rows following an item also toggle that item.
    for (let i = targets.length - 1; i >= 0; i--) {
      if (targets[i]!.row > event.y) continue;
      targets[i]!.toggle();
      return { handled: true, render: true };
    }
  };
}

function summary(batch: Map<string, Receipt>, open: boolean, theme: ThemeLike, width: number): string {
  let agents = 0, failed = 0, cancelled = 0;
  for (const item of batch.values()) {
    if (item.source === "subagent") agents++;
    if (item.outcome === "failed") failed++;
    if (item.outcome === "cancelled") cancelled++;
  }
  const jobs = batch.size - agents;
  const counts = [
    agents && `${agents} subagent${agents === 1 ? "" : "s"}`,
    jobs && `${jobs} tmux job${jobs === 1 ? "" : "s"}`,
  ].filter(Boolean).join(" · ");
  const marker = theme.fg("accent", open ? "▾ " : "▸ ");
  const total = theme.fg("muted", `${counts} finished`);
  const issues = [
    failed && theme.fg("error", `${failed} failed`),
    cancelled && theme.fg("warning", `${cancelled} cancelled`),
  ].filter(Boolean).join(" · ");
  const line = marker + total + (issues ? ` · ${issues}` : "");
  if (issues && visibleWidth(line) > width) return clipToWidth(`${marker}${issues} · ${total}`, width);
  return clipToWidth(line, width);
}
