/** Passive completion receipts. Unlike live process jobs, these have no lookup or log service. */
import { cleanNotice, record, type NoticeView } from "./extension-notice.ts";

export interface Receipt extends NoticeView {
  source: "tmux" | "subagent";
  key: string;
  jobId: string;
  runToken?: string;
  outcome: "completed" | "failed" | "cancelled";
}

/** A duplicate launch identity is ambiguous, not permission to move a later message. */
export class ReceiptLaunches {
  private owners = new Map<string, string | null>();
  private firstSend = new Map<string, number>();
  revision = 0;

  private add(key: string, call: string): void {
    const previous = this.owners.get(key);
    if (previous === call || previous === null) return;
    this.owners.set(key, previous === undefined ? call : null);
    this.revision++;
  }

  private launch(call: string, name: unknown, input: unknown, result: unknown, at: number): void {
    const args = record(input);
    const details = record(result);
    if (!args || !details) return;
    if (name === "tmux" && args.action === "run") {
      const id = record(details.job)?.id;
      if (typeof id === "string" && id) this.add(`tmux:${id}`, call);
    }
    if (name !== "subagent") return;
    if (args.background === true && (args.action === undefined || args.action === "run") && Array.isArray(details.jobs)) {
      for (const item of details.jobs) {
        const job = record(item);
        if (!job || !uuid(job.jobId)) continue;
        if (job.runToken === undefined) this.add(`subagent:${job.jobId}`, call);
        else if (uuid(job.runToken)) this.add(`subagent:${job.jobId}:${job.runToken}`, call);
      }
    }
    if (args.action === "send" && uuid(details.jobId) && args.jobId === details.jobId) {
      // A send can resume an old job. Never assign an unknown run after a
      // possible resume to its original launch merely because the job id fits.
      if (at < (this.firstSend.get(details.jobId) ?? Infinity)) {
        this.firstSend.set(details.jobId, at);
        this.revision++;
      }
      if (uuid(details.runToken)) this.add(`subagent:${details.jobId}:${details.runToken}`, call);
    }
  }

  note(call: string, name: unknown, args: unknown, details: unknown, at = 0): void {
    this.launch(call, name, args, details, at);
    // Pi's nestedCalls alone records arguments, not results. Only a wrapper that
    // retains the structured child result provides enough evidence on replay.
    const calls = record(details)?.calls;
    if (!Array.isArray(calls)) return;
    for (const item of calls) {
      const child = record(item);
      const result = record(child?.result);
      if (child?.status === "ok" && result && !result.isError) {
        this.launch(call, child.name, child.arguments ?? child.args, result.details, at);
      }
    }
  }

  /** Resolve each launch at most once. Two different receipts for a tokenless
   * launch are ambiguous, even if both report the same outcome. */
  ownersFor(notices: Iterable<{ receipt?: Receipt; timestamp: number }>): Map<string, string> {
    const unique = new Map<string, string | null>();
    for (const { receipt, timestamp } of notices) {
      if (!receipt) continue;
      let key = `${receipt.source}:${receipt.jobId}`;
      if (receipt.runToken) {
        const exact = `${key}:${receipt.runToken}`;
        if (this.owners.has(exact)) key = exact;
        else {
          const send = this.firstSend.get(receipt.jobId);
          if (send !== undefined && (!timestamp || timestamp >= send)) continue;
        }
      }
      unique.set(key, unique.has(key) ? null : receipt.key);
    }
    const result = new Map<string, string>();
    for (const [key, event] of unique) {
      const call = this.owners.get(key);
      if (call && event) result.set(event, call);
    }
    return result;
  }
}

// A receipt may contain 50 KB of output. Parse and sanitize it once, not on
// every repaint of the transcript.
const tmuxViews = new WeakMap<object, Receipt>();

/** The producer currently puts only eventId in details. Never search the log for status. */
export function tmuxReceipt(message: unknown): Receipt | undefined {
  const m = record(message);
  if (m?.customType !== "tmux-job-completion" || m.display !== true || typeof m.content !== "string") return;
  const cached = tmuxViews.get(m);
  if (cached) return cached;
  const key = record(m.details)?.eventId;
  const header = /^Tmux job (\d+-\d+-([a-z0-9]+)) (completed|failed)(?: with exit (-?\d+))?\.(?:\n|$)/.exec(m.content);
  if (!header || key !== `tmux-job:${header[1]}:completion`) return;
  const outcome = header[3] === "completed" ? "completed" : "failed";
  if (header[4] !== undefined && (Number(header[4]) === 0) !== (outcome === "completed")) return;
  const status = outcome + (header[4] === undefined ? "" : ` · exit ${header[4]}`);
  const view: Receipt = {
    key, source: "tmux", jobId: header[1]!, outcome, icon: "bash", plain: true,
    label: { name: `tmux · ${header[2]}`, status, tone: outcome === "failed" ? "error" : "success" },
    body: cleanNotice(m.content.slice(header[0].length)) || header[0].trim(),
  };
  tmuxViews.set(m, view);
  return view;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

/** Reject the whole entry on schema drift: the original renderer is the only
 * way to keep the unreadable part of a batch intact. */
export function subagentReceipts(data: unknown): Receipt[] | undefined {
  const batch = record(data);
  if (batch?.version !== 1 || !Array.isArray(batch.jobs) || !batch.jobs.length) return;
  const items = new Map<string, Receipt>();
  for (const value of batch.jobs) {
    const job = record(value);
    if (!job || !uuid(job.jobId) || !uuid(job.runToken)) return;
    const { jobId, runToken, state, eventId, agent, model, result, artifactPath } = job;
    if (state !== "completed" && state !== "failed" && state !== "cancelled") return;
    if (eventId !== `subagent:${jobId}:${runToken}:${state}` || typeof agent !== "string" || typeof model !== "string") return;
    if ((result !== undefined && typeof result !== "string") || (artifactPath !== undefined && typeof artifactPath !== "string")) return;
    items.set(eventId, {
      source: "subagent", key: eventId, jobId, runToken, outcome: state, plain: true,
      label: { name: cleanNotice(agent).replace(/\s+/g, " ") || jobId, status: state,
        tone: state === "failed" ? "error" : state === "cancelled" ? "warning" : "success" },
      body: cleanNotice([`${jobId} · ${model}`, result, artifactPath && `Full output: ${artifactPath}`].filter(Boolean).join("\n")),
    });
  }
  return [...items.values()];
}

export function remainingReceipts(items: Receipt[]): NoticeView | undefined {
  if (items.length <= 1) return items[0];
  const tone = items.some(r => r.outcome === "failed") ? "error" : items.some(r => r.outcome === "cancelled") ? "warning" : "success";
  return {
    label: { name: `${items.length} background runs`, tone }, plain: true,
    body: items.map(r => `${r.label.name} ${r.outcome}\n${r.body}`).join("\n\n"),
  };
}
