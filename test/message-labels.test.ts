import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme, initTheme, InteractiveMode, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, visibleWidth } from "@earendil-works/pi-tui";
import { cleanTranscriptRows } from "../src/clean-copy.ts";
import { italicDim, visibleText } from "../src/draw/frame-draw.ts";
import tidy from "../src/index.ts";
import { getTheme } from "../src/theme-access.ts";
import { harness, loadTidy } from "./renderer-harness.ts";

initTheme("dark");
const settings = {
  renderLatex: false, hexSwatches: false,
  icons: false, userMessageStyle: "frame", userMessageAlign: "center", userMessageLabel: "user",
  messageBorderColors: { user: "syntaxType" }, messageTimeFormat: "HH:mm",
};

test("a centered user label has the model header's accent and dim send time without icons", () => {
  loadTidy(tidy, harness().pi, settings);
  const chat = new Container();
  const mode = Object.assign(Object.create(InteractiveMode.prototype), {
    chatContainer: chat, getMarkdownThemeWithSettings: () => undefined, getMarkdownTransformers: () => [],
  });
  mode.addMessageToChat({ role: "user", content: "hi", timestamp: new Date(2025, 1, 1, 4, 54).getTime() });
  const message = chat.children[0]!;
  const theme = getTheme()!;
  const rows = message.render(40);
  assert.equal(visibleText(rows[0]!), "          ╭─── user 04:54 ───╮");
  assert.ok(rows[0]!.includes(theme.fg("accent", "user")));
  assert.ok(rows[0]!.includes(italicDim(theme, "04:54")));
  assert.ok(rows[2]!.includes(theme.fg("syntaxType", "╰──────────────────╯")));
  assert.deepEqual(cleanTranscriptRows(rows, 0, 2).rows.map(row => row?.text.trimEnd()), [undefined, "hi", undefined]);
  assert.equal(message.render(40), rows);
  assert.ok(message.render(10).every(line => visibleWidth(line) <= 10));
  assert.match(visibleText(message.render(10)[0]!), /^╭─+╮$/);

  loadTidy(tidy, harness().pi, { ...settings, messageHeaderStyle: "split" });
  assert.match(visibleText(message.render(40)[0]!), / user ── 04:54 /);
  loadTidy(tidy, harness().pi, { ...settings, userMessageTime: false });
  assert.match(visibleText(message.render(40)[0]!), / user ─+╮$/);
  loadTidy(tidy, harness().pi, { ...settings, userMessageLabel: "" });
  assert.match(visibleText(message.render(40)[0]!), /^ +╭────╮$/);
});

test("only message rules change, not literal glyphs or other Markdown using the same theme", () => {
  loadTidy(tidy, harness().pi, settings);
  const theme = getMarkdownTheme();
  const message = new UserMessageComponent("first\n\n---\n\n`────`", theme);
  const rows = message.render(40);
  assert.ok(rows.some(row => row.includes(theme.hr("-".repeat(36)))));
  assert.ok(rows.some(row => visibleText(row).includes(" ──── ")));
  assert.ok(new Markdown("---", 0, 0, theme).render(36)[0]!.includes("─".repeat(36)));
  loadTidy(tidy, harness().pi, { enabled: false });
  assert.ok(message.render(38).some(row => row.includes("─".repeat(36))));
});
