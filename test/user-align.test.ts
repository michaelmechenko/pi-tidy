import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { patchContainerBoxes } from "../src/messages/message-frame.ts";
import { cleanTranscriptRows } from "../src/clean-copy.ts";
import { USER_MESSAGE_TIME } from "../src/messages/user-message.ts";
import { visibleText } from "../src/draw/frame-draw.ts";

initTheme("dark");
const colors = { user: "toolTitle", custom: "warning" };
const options = { includeUser: true, icons: true };

test("right-aligned user frame and icon end at the right edge", () => {
  patchContainerBoxes(colors, { ...options, userAlign: "right" });
  const lines = new UserMessageComponent("hello there").render(60);
  const plain = lines.map(visibleText);
  assert.ok(plain.every((line) => visibleWidth(line) === 60));
  assert.match(plain[0], /^ +╭─+ \u{f007} ─╮$/u);
  assert.match(plain[1], /^ +│ hello there │$/);
  assert.ok(lines[0].startsWith("\x1b]133;A\x07"));
  assert.ok(lines.at(-1)!.startsWith("\x1b]133;B\x07\x1b]133;C\x07"));
});

test("changing alignment invalidates an existing message's cache", () => {
  const message = new UserMessageComponent("hello there");
  patchContainerBoxes(colors, options);
  const left = message.render(60);
  assert.ok(visibleText(left[0]).startsWith("╭─ \u{f007} "));
  assert.equal(message.render(60), left);
  patchContainerBoxes(colors, { ...options, userAlign: "right" });
  const right = message.render(60);
  assert.notEqual(right, left);
  assert.equal(message.render(60), right);
  patchContainerBoxes(colors, options);
  assert.deepEqual(message.render(60), left);
});

test("right alignment preserves narrow, wide-character and multiline content", () => {
  for (const width of [12, 30, 90]) {
    const message = new UserMessageComponent("检查中文内容和边界。\n\n" + "word ".repeat(24));
    patchContainerBoxes(colors, { ...options, icons: false });
    const left = message.render(width).map(visibleText);
    patchContainerBoxes(colors, { ...options, icons: false, userAlign: "right" });
    const right = message.render(width).map(visibleText);
    assert.deepEqual(right.map((line) => line.trimStart()), left.map((line) => line.trimStart()));
    assert.ok(right.every((line) => visibleWidth(line) === width));
  }
});

test("center positions the box and split label, not individual text rows", () => {
  const message = new UserMessageComponent("界面\nsecond line of a longer message");
  (message as any)[USER_MESSAGE_TIME] = new Date(2025, 0, 1, 12, 34).getTime();
  for (const width of [16, 59, 80, 121]) for (const userOpen of [false, true]) for (const userFill of [false, true]) {
    const base = { ...options, userOpen, userFill, userMaxWidth: 24, headerStyle: "split" as const, timeFormat: "HH:mm" };
    patchContainerBoxes(colors, base);
    const left = message.render(width).map(visibleText);
    patchContainerBoxes(colors, { ...base, userAlign: "center" });
    const rows = message.render(width);
    const plain = rows.map(visibleText);
    const boxWidth = visibleWidth(left[0]!);
    const indent = " ".repeat(Math.floor((width - boxWidth) / 2));
    assert.deepEqual(plain.slice(1), left.slice(1).map((row) => indent + row));
    const edge = plain[0]!.slice(indent.length);
    assert.equal(visibleWidth(edge), boxWidth);
    if (width >= 59) {
      const label = /^.([─]+) (\u{f007} ── 12:34) ([─]+).$/u.exec(edge);
      assert.ok(label, edge);
      assert.ok([0, 1].includes(label[3]!.length - label[1]!.length));
    }
    assert.ok(rows[0]!.startsWith("\x1b]133;A\x07"));
    const cleaned = cleanTranscriptRows(rows, 1, rows.length - 2).rows[0]!;
    assert.equal(cleaned.text.trimEnd(), "界面");
    assert.equal(cleaned.leftTrim, indent.length + 2);
  }
});

test("centered Markdown gets its native pointer coordinates; margins don't claim selection", () => {
  for (const style of [{}, { userOpen: true }, { userDashedBorder: true }, { userOpen: true, userDashedBorder: true }]) for (const width of [45, 80]) {
    patchContainerBoxes(colors, { ...options, ...style, userAlign: "center", userMaxWidth: 18 });
    const message = new UserMessageComponent("First\nsecond");
    const child = message.children[0]!;
    const events: TuiMouseEvent[] = [];
    child.handleMouse = (event) => { events.push(event); return { handled: true, capture: true }; };
    const chat = new Container();
    chat.addChild(message);
    const rows = chat.render(width).map(visibleText);
    const y = rows.findIndex((row) => row.includes("second"));
    const x = rows[y]!.indexOf("second");
    const press = { type: "press", button: "left", x, y, screenX: x, screenY: y, width, height: rows.length, shift: false, alt: false, ctrl: false } as const;
    assert.equal(chat.handleMouse({ ...press, x: 0 }), undefined);
    assert.equal(chat.handleMouse(press)?.target.component, child);
    const native = child.render(18).map(visibleText);
    const at = native.findIndex((row) => row.includes("second"));
    assert.deepEqual(events.map((e) => [e.x, e.y, e.width, e.height]), [[native[at]!.indexOf("second"), at, 18, native.length]]);
  }
});

test("a framed user message does not wait on frameMessages", () => {
  // `frameMessages: false` unframes compactions, branches and notices; your messages
  // follow their own style.
  patchContainerBoxes(colors, { ...options, enabled: false });
  const plain = new UserMessageComponent("hello there").render(60).map(visibleText);
  assert.ok(plain[0]!.startsWith("╭─ \u{f007} "), plain.join("\n"));
  assert.match(plain[1]!, /^│ hello there │/);
  patchContainerBoxes(colors, { ...options, includeUser: false, enabled: true });
  assert.ok(!new UserMessageComponent("hello there").render(60).map(visibleText).some((line) => line.includes("╭")), "and not drawn when their style is off");
  patchContainerBoxes(colors, options);
});

/** A frame's rows as a rail draws them: corners into rule, sides into blanks. */
function opened(row: string): string {
  return row.replace(/[╭╮╰╯]/g, "─").replace(/│/g, " ");
}

test("a rail is the frame without its sides and corners: same rows, same cells", () => {
  for (const userAlign of ["left", "center", "right"] as const) {
    for (const icons of [true, false]) {
      const message = new UserMessageComponent("hello there\nsecond line");
      patchContainerBoxes(colors, { ...options, icons, userAlign });
      const frame = message.render(60).map(visibleText);
      patchContainerBoxes(colors, { ...options, icons, userAlign, userOpen: true });
      const rail = message.render(60).map(visibleText);
      assert.deepEqual(rail, frame.map(opened), `${userAlign}, icons ${icons}`);
      assert.ok(!rail.some((row) => /[╭╮╰╯│]/.test(row)), "no side and no corner left");
    }
  }
  patchContainerBoxes(colors, options);
});

test("a rail keeps pi's OSC 133 markers on its first and last rows", () => {
  patchContainerBoxes(colors, { ...options, userOpen: true });
  const lines = new UserMessageComponent("hello there").render(60);
  assert.ok(lines[0]!.startsWith("\x1b]133;A\x07"));
  assert.ok(lines.at(-1)!.startsWith("\x1b]133;B\x07\x1b]133;C\x07"));
  assert.ok(lines.slice(1, -1).every((line) => !line.includes("\x1b]133;")));
  patchContainerBoxes(colors, options);
});

test("the user top rule fills only the right margin and leaves copy and hit geometry intact", () => {
  const message = new UserMessageComponent("界面 ╌╌╌");
  (message as any)[USER_MESSAGE_TIME] = new Date(2025, 0, 1, 12, 34).getTime();
  for (const userAlign of ["left", "center", "right"] as const) {
    for (const width of [14, 57, 100]) {
      const base = { includeUser: true, userLabel: "user", userAlign, timeFormat: "HH:mm" };
      patchContainerBoxes(colors, base);
      const original = message.render(width);
      const geometry = (message as any).__userFrame;
      patchContainerBoxes(colors, { ...base, userTopRule: true });
      const ruled = message.render(width);
      const top = visibleText(original[0]!);
      assert.equal(visibleText(ruled[0]!), top + "╌".repeat(width - visibleWidth(top)));
      assert.deepEqual(ruled.slice(1), original.slice(1));
      assert.deepEqual((message as any).__userFrame, geometry);
      assert.equal(message.render(width), ruled);
      const copied = cleanTranscriptRows(ruled, 0, ruled.length - 1).rows;
      assert.deepEqual(copied.map(r => r?.text.trimEnd()), [undefined, "界面 ╌╌╌", undefined]);
      patchContainerBoxes(colors, base);
      assert.deepEqual(message.render(width), original);
    }
  }
  for (const opts of [{ userOpen: true }, { userFill: true }, { includeUser: false }]) {
    patchContainerBoxes(colors, { ...options, ...opts, userTopRule: true });
    assert.doesNotMatch(visibleText(message.render(80)[0]!), /╌/);
  }
});

test("dashed user frames change only the edges, with no right extension or copy artifacts", () => {
  const message = new UserMessageComponent("界面 ╌ ╎ │ ─\nsecond line");
  (message as any)[USER_MESSAGE_TIME] = new Date(2025, 0, 1, 12, 34).getTime();
  const palette = { ...colors, user: "dim" };
  for (const userAlign of ["left", "center", "right"] as const) {
    for (const width of [14, 57, 100, 23]) for (const userFill of [false, true]) {
      const headerStyle: "split" | "inline" = userFill ? "split" : "inline";
      const base = { includeUser: true, userLabel: "user", userAlign, userFill, headerStyle, timeFormat: "HH:mm" };
      patchContainerBoxes(palette, base);
      const solid = message.render(width);
      const geometry = (message as any).__userFrame;
      patchContainerBoxes(palette, { ...base, userDashedBorder: true, userTopRule: true });
      const dashed = message.render(width);
      assert.equal(message.render(width), dashed);
      assert.deepEqual((message as any).__userFrame, geometry);
      assert.equal(dashed[0], solid[0]!.replaceAll("─", "╌"));
      assert.equal(dashed.at(-1), solid.at(-1)!.replaceAll("─", "╌"));
      assert.match(visibleText(dashed[0]!), /^ *╭╌.*╌╮$/);
      for (const row of dashed.slice(1, -1)) {
        assert.match(visibleText(row), /^ *╎.*╎$/);
        assert.equal(visibleWidth(row), visibleWidth(dashed[0]!));
      }
      assert.deepEqual(cleanTranscriptRows(dashed, 0, dashed.length - 1), cleanTranscriptRows(solid, 0, solid.length - 1));
      patchContainerBoxes(palette, base);
      assert.deepEqual(message.render(width), solid);
    }
  }
});

test("dashed user rails keep the label, time and text without corners or sides", () => {
  const message = new UserMessageComponent("hello 界面 ╌ ╎\n╌╌╌╌╌╌");
  (message as any)[USER_MESSAGE_TIME] = new Date(2025, 0, 1, 12, 34).getTime();
  for (const userAlign of ["left", "center", "right"] as const) {
    const base = { includeUser: true, userOpen: true, userLabel: "user", userAlign, timeFormat: "HH:mm" };
    patchContainerBoxes(colors, base);
    const solid = message.render(60);
    patchContainerBoxes(colors, { ...base, userDashedBorder: true });
    const dashed = message.render(60);
    assert.match(visibleText(dashed[0]!), /^ *╌+ user 12:34 ╌+$/);
    assert.match(visibleText(dashed.at(-1)!), /^ *╌+$/);
    assert.deepEqual(dashed.slice(1, -1), solid.slice(1, -1));
    assert.deepEqual(cleanTranscriptRows(dashed, 0, dashed.length - 1), cleanTranscriptRows(solid, 0, solid.length - 1));
    assert.equal(cleanTranscriptRows(dashed.map(visibleText), 0, dashed.length - 1).changed, false);
  }
  patchContainerBoxes(colors, { includeUser: true, userOpen: true, userDashedBorder: true });
  const rows = new UserMessageComponent("hello").render(60);
  assert.deepEqual(rows.map(visibleText), ["╌╌╌╌╌╌╌╌╌", "  hello  ", "╌╌╌╌╌╌╌╌╌"]);
  assert.equal(cleanTranscriptRows(rows, 1, 1).rows[0]?.text.trimEnd(), "hello");
});

test("dashes are user decoration, not label text or literal boxes", () => {
  const message = new UserMessageComponent("hello");
  patchContainerBoxes(colors, { ...options, includeUser: false });
  const normal = message.render(60);
  patchContainerBoxes(colors, { ...options, includeUser: false, userDashedBorder: true });
  assert.deepEqual(message.render(60), normal);
  patchContainerBoxes(colors, { includeUser: true, userDashedBorder: true, userLabel: "a─b" });
  assert.match(visibleText(message.render(60)[0]!), /^╭╌ a─b ╌+╮$/);
  patchContainerBoxes(colors, { includeUser: true, userDashedBorder: true });
  const rows = message.render(60);
  assert.deepEqual(rows.map(visibleText), ["╭╌╌╌╌╌╌╌╮", "╎ hello ╎", "╰╌╌╌╌╌╌╌╯"]);
  assert.equal(cleanTranscriptRows(rows, 1, 1).rows[0]?.text.trimEnd(), "hello");
  assert.equal(cleanTranscriptRows(rows.map(visibleText), 0, 2).changed, false);
  patchContainerBoxes(colors, options);
});
