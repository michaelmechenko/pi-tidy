import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme, initTheme, InteractiveMode, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { Container, Text, visibleWidth } from "@earendil-works/pi-tui";
import { cleanTranscriptRows } from "../src/clean-copy.ts";
import { getTheme } from "../src/theme-access.ts";
import { dottedToolBorders } from "../src/live.ts";
import { foldsOn } from "../src/fold-targets.ts";
import { claimNotices, noteDelegateNotice, resetDelegateNotices } from "../src/turns/delegate-notices.ts";
import { visibleText } from "../src/draw/frame-draw.ts";
import tidy from "../src/index.ts";
import { TurnStore, turnStore } from "../src/turns/turn-state.ts";
import { harness, loadTidy } from "./renderer-harness.ts";

initTheme("dark");
const jobId = (i: number) => `1730000000000-1234-job${i}`;
const tmux = (i: number) => ({ name: "tmux", args: { action: "run", command: `echo ${i}` }, details: { job: { id: jobId(i), state: "running" } } });
function receipt(i: number, exit = 0) {
  const status = exit ? "failed" : "completed";
  return { role: "custom", customType: "tmux-job-completion", display: true, timestamp: 3000 + i,
    details: { eventId: `tmux-job:${jobId(i)}:completion` },
    content: `Tmux job ${jobId(i)} ${status} with exit ${exit}.\nCommand: echo ${i}\nRetained log: /tmp/log\n\noutput-${i}` };
}

type Call = { name: string; args: object; details: object; isError?: boolean };
/** Real Pi chat insertion, including idle messages that do not pass through extension hooks. */
function session(calls: Call[], replay: any[] = [], config: object = {}) {
  const { pi, handlers } = harness();
  pi.registerMarkdownTransformer = () => {};
  loadTidy(tidy, pi, { icons: false, style: "frame", groupOpen: true, collapseTurns: "afterRun", ...config });
  const chat = new Container();
  const host: any = Object.setPrototypeOf({
    chatContainer: chat, toolOutputExpanded: false, hideThinkingBlock: true,
    getMarkdownThemeWithSettings: getMarkdownTheme, getMarkdownTransformers: () => [],
    getUserMessageText: (m: any) => m.content,
    session: { extensionRunner: {
      getMessageRenderer: (type: string) => type === "tmux-job-completion" ? (m: any) => new Text(`native ${m.details.eventId}`, 0, 0) : undefined,
      getEntryRenderer: () => () => new Text("native entry", 0, 0),
    } },
  }, InteractiveMode.prototype);
  const user = { role: "user", timestamp: 1000, content: "go" };
  const launch = { role: "assistant", timestamp: 1100, provider: "p", model: "m", stopReason: "toolUse",
    content: calls.map((c, i) => ({ type: "toolCall", name: c.name, id: `call${i}`, arguments: c.args })) };
  const results = calls.map((c, i) => ({ role: "toolResult", toolCallId: `call${i}`, toolName: c.name,
    details: c.details, isError: c.isError ?? false, timestamp: 1200 + i, content: [{ type: "text", text: "started" }] }));
  const reply = { ...launch, timestamp: 1300, stopReason: "stop", content: [{ type: "text", text: "Running." }] };
  const branch = [...[user, launch, ...results, reply].map(message => ({ type: "message", message })),
    ...replay.map(m => m.type === "custom" ? m : { ...m, type: "custom_message", timestamp: new Date(m.timestamp).toISOString() })];
  const restore = (entries: any[]) => {
    for (const h of handlers.get("session_tree") ?? []) h({}, { sessionManager: { getBranch: () => entries } });
  };
  restore(branch);
  host.addMessageToChat(user);
  host.addMessageToChat(launch);
  const tools = results.map((result, i) => {
    const tool = new ToolExecutionComponent(result.toolName, result.toolCallId, calls[i]!.args, {}, undefined, { requestRender() {} } as any, "/tmp");
    tool.setArgsComplete();
    tool.markExecutionStarted();
    tool.updateResult({ ...result, durationMs: 10 } as any, false);
    chat.addChild(tool);
    return tool;
  });
  host.addMessageToChat(reply);
  const add = (m: any) => m.type === "custom" ? host.addCustomEntryToChat(m) : host.addMessageToChat(m);
  replay.forEach(add);
  const draw = (width = 110) => chat.render(width).map(line => {
    assert.ok(visibleWidth(line) <= width, visibleText(line));
    return visibleText(line).trimEnd();
  }).join("\n");
  return { add, chat, draw, host, tools, restore, branch, turn: turnStore.get().byTool.get("call0")! };
}

for (const replay of [false, true]) test(`four tmux receipts belong to their folded turn on first ${replay ? "replay" : "idle"} paint`, () => {
  const ids = [1, 2, 3, 4];
  const receipts = ids.map(i => receipt(i));
  const { add, draw, turn } = session(ids.map(tmux), replay ? receipts : []);
  if (!replay) {
    draw(); // the settled summary is already cached
    receipts.forEach(add);
  }
  const folded = draw();
  assert.equal(folded.split("Running.").at(-1)!.match(/native tmux-job/g)?.length ?? 0, 0, folded);
  assert.match(folded, /tmux 4 completed/);
  turn.open = true;
  const open = draw();
  for (const i of ids) assert.equal(open.split(`job${i} completed`).length, 2, open);
  assert.doesNotMatch(open.split("Running.").at(-1)!, /job\d/);
});

test("a delayed failure stays prominent on the earlier turn, not under a later prompt", () => {
  const { add, draw, turn } = session([tmux(1)]);
  add({ role: "user", content: "meanwhile", timestamp: 2000 });
  add(receipt(1, 7));
  assert.match(draw(), /1 tmux failed.*LLM/s);
  turn.open = true;
  const open = draw();
  assert.match(open, /job1 failed · exit 7[\s\S]*meanwhile/);
  assert.doesNotMatch(open.split("meanwhile").at(-1)!, /job1/);
});

const closeout = { type: "custom", customType: "plan-source-closeout", data: { planId: "p", text: "Plan complete: shipped\n\nVerification: tests passed\nNext steps: review" } };

test("Pi inserts a source closeout before a streaming reply; other entries stay native", () => {
  const { chat, host, add, draw } = session([]);
  host.streamingComponent = new Text("streaming reply", 0, 0);
  chat.addChild(host.streamingComponent);
  add(closeout);
  assert.match(draw(), /Plan complete[\s\S]*shipped[\s\S]*streaming reply/);
  const entry = chat.children.at(-2) as any;
  assert.equal(entry.entry, closeout);
  assert.ok(entry.handleMouse({ type: "click", button: "left", y: 1 })?.handled);
  assert.match(draw(), /Next steps: review/);
  add({ type: "custom", customType: "unrelated", data: closeout.data });
  assert.match(draw(), /native entry/);
  host.session.extensionRunner.getEntryRenderer = () => undefined;
  const before = draw();
  add(closeout);
  assert.equal(draw(), before, "no renderer means no new card");
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const worker = (...jobs: number[]) => ({ name: "subagent", args: { background: true }, details: { jobs: jobs.map(n => ({ jobId: uuid(n) })) } });
function item(n: number, state = "completed", run = n) {
  const jobId = uuid(n), runToken = uuid(100 + run);
  return { jobId, runToken, eventId: `subagent:${jobId}:${runToken}:${state}`, agent: `worker-${run}`, model: "test-model", state,
    result: `result-${run}`, artifactPath: `/tmp/output-${run}` };
}
function batch(...jobs: object[]) {
  return { type: "custom", customType: "subagent-completion", timestamp: new Date(3000).toISOString(), data: { version: 1, jobs } };
}

test("a mixed subagent entry splits by job and leaves the orphan at arrival", () => {
  const { add, draw, turn, tools, chat } = session([worker(1, 2), worker(3)]);
  const receipt = batch(item(1), item(2, "failed"), item(3), item(4));
  const original = structuredClone(receipt);
  add(receipt);
  assert.match(draw(), /1 sub-agent failed.*sub-agents 2 completed/);
  turn.open = true;
  const [before, after] = draw().split("Running.");
  assert.match(before!, /worker-1 completed[\s\S]*worker-2 failed[\s\S]*worker-3 completed/);
  assert.doesNotMatch(after!, /worker-[123]/);
  assert.match(after!, /worker-4 completed/);
  chat.removeChild(tools[0]!);
  const orphan = chat.children.at(-1) as any;
  orphan.setExpanded(true);
  const tail = draw().split("Running.").at(-1)!;
  assert.match(tail, /result-1[\s\S]*result-2[\s\S]*result-4/);
  assert.doesNotMatch(tail, /result-3/);
  assert.deepEqual(receipt, original);
});

test("a resumed job matches its run token, never wait or peek; duplicates leave no spacer", () => {
  const jobId = uuid(1);
  const send = { name: "subagent", args: { action: "send", jobId }, details: { jobId, runToken: item(1, "completed", 2).runToken } };
  const wait = { name: "subagent", args: { action: "wait", jobId }, details: { jobs: [item(1)] } };
  const first = { ...batch(item(1)), timestamp: new Date(1200).toISOString() };
  const resumed = batch(item(1, "completed", 2));
  const { add, chat, turn, draw, tools } = session([worker(1), send, wait], [first, resumed]);
  const folded = draw();
  assert.match(folded, /sub-agents 2 completed/);
  add(resumed);
  assert.equal(draw(), folded);
  turn.open = true;
  draw();
  assert.match(tools[0]!.render(100).join(" "), /worker-1/);
  assert.match(tools[1]!.render(100).join(" "), /worker-2/);
  assert.doesNotMatch(tools[2]!.render(100).join(" "), /worker-/);
  assert.deepEqual(chat.children.at(-1)!.render(100), []);
  add(batch(item(1, "failed", 3)));
  assert.match(draw().split("Running.").at(-1)!, /worker-3 failed/);
});

test("ambiguous runs and unknown receipt formats never disappear", () => {
  const { add, draw } = session([worker(1)]);
  add(batch(item(1), item(1, "completed", 2)));
  assert.match(draw(), /2 background runs/);
  assert.doesNotMatch(draw(), /sub-agents 2 completed/);
  add(batch({ ...item(1), eventId: "wrong" }));
  assert.match(draw(), /native entry/);
});

function intercom(remote = false) {
  return { role: "custom", customType: "intercom_message", display: true, content: "fallback",
    details: {
      from: { id: "session", name: "peer", cwd: "/work" },
      message: {
        id: "message-id", replyTo: "request-id", expectsReply: true,
        ...(remote ? { crossMachine: { origin: { name: "sender", machine: "laptop" } } } : {}),
        provenance: { type: "extension_outbox", extensionName: "review" },
        content: { text: "Please review.", attachments: [{ name: "a.txt", content: "contents" }] },
      },
      bodyText: "Please review.\n\n---\nAttachment: a.txt\ncontents",
      replyCommand: "intercom({ ... })",
    } };
}

const compact = { compactNotices: true, dottedToolBorders: true, receiptPlacement: "batch" };
function chatMessage(n: number, id = "one") {
  return { ...intercom(), timestamp: 3000 + n, details: {
    from: { id, name: "subagent-chat-" + id, cwd: "/work" },
    message: { id: "note-" + n, content: { text: "progress-" + n } },
  } };
}
const followUp = { role: "assistant", provider: "p", model: "m", timestamp: 5000, stopReason: "stop",
  content: [{ type: "text", text: "Done." }] };

for (const replay of [false, true]) test(`compact chat keeps the latest preview until text (${replay ? "replay" : "idle"})`, () => {
  const messages = Array.from({ length: 5 }, (_, i) => chatMessage(i + 1));
  const { add, chat, draw } = session([], replay ? messages : [], { ...compact, style: "rail" });
  if (!replay) {
    for (const message of messages) {
      add(message);
      draw();
    }
  }
  const first = chat.children.at(-5)!;
  const preview = draw().split("Running.").at(-1)!;
  assert.match(preview, /▸ subagent_chat ×4\n·· From subagent-chat-one.*·\n +progress-5\n·+/);
  assert.doesNotMatch(preview, /progress-[1-4]/);
  const summary = first.render(48);
  assert.equal(summary.length, 1);
  assert.equal(visibleText(summary[0]!), "▸ subagent_chat ×4");
  assert.equal(cleanTranscriptRows(summary, 0, 0).rows[0]?.text, "▸ subagent_chat ×4");
  assert.ok(visibleWidth(first.render(9)[0]!) <= 9);
  assert.equal(cleanTranscriptRows(["▸ subagent_chat ×4 ···"], 0, 0).changed, false);
  add({ ...followUp, timestamp: 4000, content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "  " }] });
  assert.match(draw(), /×4[\s\S]*progress-5/);
  add(followUp);
  const closed = draw();
  assert.match(closed, /▸ subagent_chat ×5$/m);
  assert.doesNotMatch(closed, /progress-|From subagent/);
  assert.equal(foldsOn(first.render(80)).length, 1);
  foldsOn(first.render(80))[0]!.toggle();
  const opened = draw();
  assert.match(opened, /▾ subagent_chat ×5$/m);
  assert.deepEqual(opened.match(/progress-\d/g), messages.map((_, i) => "progress-" + (i + 1)));
  assert.ok((first as any).handleMouse({ type: "click", button: "left", y: 0 }).handled);
  assert.equal(draw(), closed);
  for (const child of chat.children as any[]) child.setExpanded?.(true);
  assert.match(draw(), /progress-1[\s\S]*progress-5/);
  for (const child of chat.children as any[]) child.setExpanded?.(false);
  assert.equal(draw(), closed);
});

test("compact notices separate senders, kinds, unknown messages and receipt batches", () => {
  const { add, draw } = session([], [], compact);
  add(chatMessage(1));
  add(chatMessage(2, "two"));
  add({ ...intercom(), details: { unknown: true } });
  add(chatMessage(3, "two"));
  add(intercom(true));
  add(receipt(1));
  add(receipt(2));
  add({ role: "custom", display: true, customType: "plan-todo-list", content: "TODO" });
  add({ role: "custom", display: true, customType: "plan-complete", content: "Shipped" });
  const preview = draw();
  assert.equal(preview.match(/subagent_chat ×1/g)?.length, 3, preview);
  assert.match(preview, /fallback/);
  assert.match(preview, /intercom_message ×1 · unverified · reply requested$/m);
  assert.match(preview, /plan_todo_list ×1[\s\S]*╭· Plan complete ·+╮[\s\S]*Shipped/);
  assert.match(preview, /2 tmux/);
  add(followUp);
  assert.match(draw(), /plan_complete ×1$/m);
  assert.doesNotMatch(draw(), /Shipped/);
});

test("a UI closeout folds before streaming text and opens even with a single body line", () => {
  const { add, chat, draw, host } = session([], [], compact);
  host.streamingComponent = Object.assign(new Text("streaming", 0, 0), { lastMessage: { ...followUp, content: [] } });
  chat.addChild(host.streamingComponent);
  add({ ...closeout, data: { text: "Plan complete: ready" } });
  assert.match(draw(), /╭· Plan complete ·+╮[\s\S]*ready/);
  host.streamingComponent.lastMessage = followUp;
  assert.match(draw(), /▸ plan_complete ×1\nstreaming/);
  const card = chat.children.at(-2) as any;
  assert.ok(card.handleMouse({ type: "click", button: "left", y: 0 }).handled);
  assert.match(draw(), /▾ plan_complete ×1\n[\s\S]*ready/);
  foldsOn(card.render(80))[0]!.toggle();
  assert.doesNotMatch(draw(), /ready/);
});

test("manual expansion survives new chat and assistant text; disabling compaction restores separate cards", () => {
  const { add, chat, draw } = session([], [], compact);
  add(chatMessage(1));
  add(chatMessage(2));
  draw();
  const preview = chat.children.at(-1)!;
  foldsOn(preview.render(80))[0]!.toggle();
  add(chatMessage(3));
  add(followUp);
  assert.match(draw(), /progress-2[\s\S]*Message: note-2/);
  for (const settings of [{ compactNotices: false }, { frameMessages: false }, { enabled: false }]) {
    const native = session([], [chatMessage(1), chatMessage(2)], { ...compact, ...settings });
    assert.doesNotMatch(native.draw(), /subagent_chat ×/);
  }
});

test("Intercom uses one frame at arrival, with trust and reply metadata and local/global expansion", () => {
  const { host, chat, add, draw } = session([]);
  host.session.extensionRunner.getMessageRenderer = () => () => new Text("native frame", 0, 0);
  add(intercom(true));
  const preview = draw().split("Running.").at(-1)!;
  assert.match(preview, /unverified cross-machine · From sender@laptop \(\/work\)/);
  assert.match(preview, /reply requested · 1 attachment/);
  assert.match(preview, /Please review/);
  assert.equal(preview.split("╭").length, 2, preview);
  assert.doesNotMatch(preview, /native frame|contents/);
  const card = chat.children.at(-1) as any;
  assert.ok(card.handleMouse({ type: "click", button: "left", y: 1 })?.handled);
  const full = draw();
  assert.equal(full.split("Attachment: a.txt").length, 2);
  for (const text of ["contents", "message-id", "request-id", "Via extension: review", "To send a new message: intercom"]) assert.ok(full.includes(text), full);
  card.setExpanded(true);
  assert.equal(draw(), full);
  card.setExpanded(false);
  assert.doesNotMatch(draw(), /contents/);
  add(intercom());
  assert.match(draw(), /From peer \(\/work\)/);
  (chat.children.at(-1) as any).setExpanded(true);
  assert.match(draw(), /To reply: intercom/);
  add({ ...intercom(), details: { unknown: true } });
  assert.match(draw(), /native frame/);
});

test("plan messages stay chronological, with verification on expansion and no hidden kickoff", () => {
  const { add, draw, chat } = session([tmux(1)]);
  const message = { role: "custom", display: true };
  add({ ...message, customType: "plan-todo-list", content: "## Current plan\n\nReview code" });
  add({ ...message, customType: "plan-execution-kickoff", content: "hidden kickoff", display: false });
  add({ ...message, customType: "plan-complete", content: "## Plan complete\n\nShipped\n\nVerification:\n- Test passed" });
  const preview = draw();
  assert.match(preview, /Running\.[\s\S]*Current plan[\s\S]*Review code[\s\S]*Plan complete[\s\S]*Shipped/);
  assert.doesNotMatch(preview, /Test passed|hidden kickoff|plan-complete|plan-todo-list/);
  (chat.children.at(-1) as any).setExpanded(true);
  assert.match(draw(), /Test passed/);
});

test("disabled features keep receipts in place, and Tidy off restores native renderers", () => {
  for (const options of [{ collapseTurns: "off" }, { backgroundJobs: false }, { hideJobNotifications: false },
    { frameMessages: false }, { enabled: false }]) {
    const { draw } = session([tmux(1), worker(1)], [receipt(1), batch(item(1))], options);
    const [head, tail] = draw().split("Running.");
    assert.doesNotMatch(head!, /tmux 1 completed|sub-agents 1 completed/);
    if ("enabled" in options || "frameMessages" in options) {
      assert.match(tail!, /native tmux-job/);
      assert.match(tail!, /native entry/);
    } else {
      assert.match(tail!, /job1 completed/);
      assert.match(tail!, /worker-1 completed/);
    }
  }
});

test("failed starts, non-launches, ambiguous jobs and mismatched event IDs stay visible", () => {
  for (const calls of [[{ ...tmux(1), isError: true }], [{ ...tmux(1), args: { action: "peek" } }], [tmux(1), tmux(1)]]) {
    const { draw } = session(calls, [receipt(1)]);
    assert.match(draw().split("Running.").at(-1)!, /job1 completed/);
  }
  const stale = { ...receipt(2), details: receipt(1).details };
  const { draw } = session([tmux(1)], [stale, { ...receipt(1), display: false }]);
  assert.match(draw(), /native tmux-job/);
  assert.doesNotMatch(draw(), /tmux 1 completed/);
});

test("a duplicate receipt is drawn once, compaction releases its claim, switching branches resets owners", () => {
  const { chat, draw, tools, add, restore, branch } = session([tmux(1)]);
  add(receipt(1));
  add(receipt(1));
  const folded = draw();
  assert.match(folded, /tmux 1 completed/);
  assert.doesNotMatch(folded, /job1 completed/);
  chat.removeChild(tools[0]!);
  assert.match(draw(), /job1 completed/);
  restore([]);
  assert.equal(turnStore.get().byTool.size, 0);
  restore(branch);
  assert.equal(claimNotices("call0").length, 0);
});

test("a failure stays under a closed group; mouse and keyboard folds reveal sanitized output", () => {
  const { chat, tools, turn, draw, add } = session([tmux(5), tmux(6)], [], { groupOpen: false });
  const failed = receipt(5, 1);
  failed.content += "\n\x1b[2J\x1b]0;title\x07\u202eend";
  add(failed);
  add(receipt(6));
  turn.open = true;
  const lines = draw().split("\n");
  const y = lines.findIndex(line => line.includes("job5 failed"));
  assert.ok(y >= 0, lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), /job6 completed/);
  assert.ok(chat.handleMouse({ type: "click", button: "left", x: 6, y, width: 110, height: lines.length } as any)?.handled);
  const opened = draw();
  assert.match(opened, /Command: echo 5/);
  assert.match(opened, /Retained log: \/tmp\/log/);
  assert.match(opened, /output-5/);
  assert.doesNotMatch(chat.render(110).join(""), /\x1b\[2J|\x1b\]0;title|\u202e/);
  const tool = tools[0]!;
  const rows = tool.render(110);
  const fold = foldsOn(rows, tool).find(f => visibleText(rows[f.row]!).includes("job5 failed"));
  assert.ok(fold);
  fold.toggle();
  assert.doesNotMatch(draw(), /output-5/);
});

test("late nested results need structured launch evidence, not output text", () => {
  session([]);
  const store = new TurnStore();
  turnStore.set(store);
  store.begin();
  store.note({ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "outer", name: "codemode", arguments: {} }] });
  resetDelegateNotices();
  noteDelegateNotice(receipt(1));
  const inner = { id: "inner", name: "tmux", args: tmux(1).args, status: "ok", output: jobId(1) };
  const result = { role: "toolResult", toolName: "codemode", toolCallId: "outer", timestamp: 2 };
  store.note({ ...result, details: { calls: [inner] } });
  assert.equal(claimNotices("outer").length, 0);
  store.note({ ...result, details: { calls: [{ ...inner, result: { details: tmux(1).details } }] } });
  assert.equal(claimNotices("outer").length, 1);
});

test("narrow frames and rails keep the full report reachable without overrunning", () => {
  for (const icons of [true, false]) {
    const { add, draw, chat } = session([], [], { icons, style: icons ? "rail" : "frame" });
    add(intercom(true));
    add(receipt(1));
    add(batch(item(1, "cancelled")));
    add(closeout);
    for (const row of chat.children.slice(-4)) (row as any).setExpanded(true);
    for (const width of [20, 33, 52]) draw(width);
    assert.match(draw(52), /unverified cross-machine/);
    const plan = chat.children.at(-1)!;
    foldsOn(plan.render(52), plan)[0]!.toggle();
    assert.doesNotMatch(draw(52), /Next steps/);
  }
});

test("reload can rebuild chat before session_start resets branch state", () => {
  const entry = batch(item(8));
  const { restore, branch, draw } = session([worker(8)], [entry]);
  restore(branch);
  assert.match(draw(), /sub-agents 1 completed/);
  assert.doesNotMatch(draw(), /worker-8/);
});

test("a folded call without its summary cannot absorb a failure", () => {
  const { chat, draw } = session([tmux(1)], [receipt(1, 2)]);
  chat.removeChild(chat.children[1]!);
  assert.match(draw(), /job1 failed/);
});

const batches = { receiptPlacement: "batch" };
const burst = [
  receipt(1), batch(...Array.from({ length: 30 }, (_, i) => item(i + 1, i === 2 ? "cancelled" : "completed"))),
  receipt(2), batch(item(1)), receipt(3, 7), receipt(4), receipt(4),
];

for (const replay of [false, true]) test(`mixed arrivals share one row, including orphans and duplicates (${replay ? "replay" : "live"})`, () => {
  const { add, draw, restore, branch } = session([tmux(1), worker(1)], replay ? burst : [], batches);
  if (!replay) burst.forEach(add);
  const expected = "▸ 30 subagents · 4 tmux jobs finished · 1 failed · 1 cancelled";
  const folded = draw();
  assert.equal(folded.split("\n").at(-1), expected);
  assert.doesNotMatch(folded, /tmux 1 completed|sub-agents 1 completed|worker-|job1/);
  if (replay) {
    restore(branch);
    assert.equal(draw(), folded);
  }
  turnStore.get().byTool.get("call0")!.open = true;
  const open = draw();
  assert.doesNotMatch(open, /job1|worker-/);
  assert.equal(open.split("\n").filter(l => l.includes("finished")).length, 1);
  assert.match(draw(26).split("\n").at(-1)!, /1 failed/);
});

test("compact notices leave tool groups, turn summaries and receipt batches alone", () => {
  const render = (compactNotices: boolean) => {
    const { turn, draw } = session([tmux(1), worker(1)], burst, { ...compact, compactNotices });
    const closed = draw();
    turn.open = true;
    return [closed, draw()];
  };
  assert.deepEqual(render(true), render(false));
});

test("a batch grows while open; nested mouse and fold targets reveal individual output", () => {
  const { chat, draw, add } = session([], [], { ...batches, groupTools: false, collapseTurns: "off" });
  const before = draw().split("\n").length;
  burst.forEach(add);
  const rows = draw().split("\n");
  assert.equal(rows.length, before + 1);
  const click = (y: number) => assert.ok(chat.handleMouse({ type: "click", button: "left", x: 4, y, width: 110,
    height: draw().split("\n").length } as any)?.handled);
  click(before);
  add(receipt(5));
  const list = draw().split("\n").slice(before);
  assert.equal(list.length, 36);
  assert.match(list[0]!, /▾ 30 subagents · 5 tmux jobs/);
  assert.match(list[1]!, /job3 failed · exit 7/);
  click(before + 1);
  assert.match(draw(), /output-3/);
  assert.ok(draw().includes(jobId(3)));
  const owner = chat.children.at(-burst.length - 1)!;
  const lines = owner.render(110);
  const folds = foldsOn(lines, owner);
  assert.equal(folds.length, 36);
  const sub = folds.find(f => visibleText(lines[f.row]!).includes("worker-2 completed"))!;
  assert.equal(sub.parent, folds[0]!.key);
  sub.toggle();
  assert.match(draw(), /result-2[\s\S]*Full output: \/tmp\/output-2/);
  folds[0]!.toggle();
  assert.equal(draw().split("\n").length, before + 1);
});

test("batch boundaries follow chat order including streaming splices, prompts and unsupported entries", () => {
  const { add, draw, chat, host, restore } = session([], [], batches);
  add(receipt(1));
  host.streamingComponent = new Text("streaming reply", 0, 0);
  chat.addChild(host.streamingComponent);
  add(batch(item(1)));
  add(receipt(2));
  host.streamingComponent = undefined;
  add({ role: "user", content: "separator", timestamp: 5000 });
  add(receipt(3));
  add(batch({ ...item(3), eventId: "drift" }));
  add(receipt(4));
  assert.match(draw(), /1 subagent · 1 tmux job finished\nstreaming reply\n▸ 1 tmux job finished[\s\S]*separator[\s\S]*1 tmux job finished\n\nnative entry\n▸ 1 tmux job finished/);
  restore([]);
  chat.clear();
  add(batch(item(8)));
  assert.equal(draw(), "▸ 1 subagent finished");
});

test("disabled receipt switches bypass batch rendering", () => {
  for (const key of ["enabled", "frameMessages", "backgroundJobs", "hideJobNotifications"]) {
    const { draw } = session([], [receipt(1), batch(item(1))], { ...batches, [key]: false });
    const output = draw();
    assert.doesNotMatch(output, /finished/);
    assert.match(output, /native tmux-job|job1 completed/);
    assert.match(output, /native entry|worker-1 completed/);
  }
});

test("batch placement switches live without stale claims, and Ctrl+O follows the host", () => {
  const { draw, chat } = session([tmux(1)], [receipt(1)]);
  const original = draw();
  assert.match(original, /tmux 1 completed/);
  const { pi } = harness();
  pi.registerMarkdownTransformer = () => {};
  loadTidy(tidy, pi, { icons: false, style: "frame", groupOpen: true, ...batches });
  assert.match(draw(), /▸ 1 tmux job finished/);
  const owner = chat.children.at(-1) as any;
  owner.setExpanded(true);
  assert.match(draw(), /job1 completed/);
  owner.setExpanded(false);
  assert.doesNotMatch(draw(), /job1 completed/);
  loadTidy(tidy, pi, { icons: false, style: "frame", groupOpen: true });
  assert.equal(draw(), original);
});

test("only recognized chat and plan notices get dotted notice edges; status keeps its tone", () => {
  const failure = { role: "custom", customType: "subagent-notify", display: true, content: "Background run\n\n··· detail ···",
    details: { runs: [{ agent: "helper", status: "failed", runId: "run-2" }] } };
  for (const style of ["frame", "rail"]) {
    const { chat, add, host } = session([], [], { style });
    host.session.extensionRunner.getMessageRenderer = () => () => new Text("native frame", 0, 0);
    const peer = intercom();
    for (const msg of [peer, failure, closeout, { ...peer, details: {} }]) {
      add(msg);
      const card = chat.children.at(-1)!;
      const before = card.render(100);
      dottedToolBorders.set(true);
      try {
        const rows = card.render(100);
        if (msg !== peer && msg !== failure && msg !== closeout) {
          assert.deepEqual(rows, before);
          continue;
        }
        assert.ok(rows[0]!.includes("··"));
        assert.equal(visibleWidth(rows[0]!), 100);
        assert.ok(rows.at(-1)!.includes(getTheme()!.fg("muted", style === "rail" ? "·".repeat(100) : "╰" + "·".repeat(98) + "╯")));
        if (msg === failure) assert.ok(rows[0]!.includes(getTheme()!.fg("error", "failed")));
        // A painted dotted footer directly above a streaming answer is not its header.
        const copied = cleanTranscriptRows([...rows, "\x1b]133;A\x07next answer"], 0, rows.length - 1).rows;
        assert.deepEqual(copied.map(row => row?.text.trimEnd()), [undefined, msg === failure ? "··· detail ···" : msg === closeout ? "shipped" : "Please review.", undefined]);
      } finally {
        dottedToolBorders.set(false);
      }
    }
  }
});
