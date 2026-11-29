/**
 * What your messages need besides their edges (message-frame.ts draws those, in
 * either style): the time each one was sent, and the gap in front of it.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";

initTheme("dark");

const { patchContainerBoxes } = await import("../src/messages/message-frame.ts");
const { USER_MESSAGE_TIME } = await import("../src/messages/user-message.ts");
const { tidyEnabled } = await import("../src/live.ts");
const { Container, Spacer } = await import("@earendil-works/pi-tui");
const { harness, loadTidy } = await import("./renderer-harness.ts");
const { default: tidy } = await import("../src/index.ts");
const { InteractiveMode, UserMessageComponent } = await import("@earendil-works/pi-coding-agent");

const W = 40;

// First in the file: the patch stays once installed.
test("drawing your messages as a rail records when each was sent", () => {
  const proto: any = InteractiveMode.prototype;
  const original = proto.addMessageToChat;
  proto.addMessageToChat = function (this: any) {
    this.chatContainer.children.push(new UserMessageComponent("hi" as never));
  };
  try {
    patchContainerBoxes({ user: "border", custom: "warning" }, { includeUser: true, userOpen: true, icons: true });
    const chat = { children: [] as any[] };
    proto.addMessageToChat.call({ chatContainer: chat }, { role: "user", timestamp: 1234 });
    assert.equal(chat.children[0][USER_MESSAGE_TIME], 1234);
  } finally {
    proto.addMessageToChat = original;
  }
});

test("a framed follow-up sits flush with the assistant; other boundaries keep native spacing", () => {
  loadTidy(tidy, harness().pi, { userMessageStyle: "frame", userMessageAlign: "center", icons: false, renderLatex: false, hexSwatches: false });
  const chat = new Container();
  const mode = Object.assign(Object.create(InteractiveMode.prototype), {
    chatContainer: chat, getMarkdownThemeWithSettings: () => undefined, getMarkdownTransformers: () => [],
  });
  mode.addMessageToChat({ role: "user", content: "First", timestamp: 1 });
  assert.ok(chat.children[0] instanceof UserMessageComponent);
  mode.addMessageToChat({ role: "assistant", content: [{ type: "text", text: "Done" }], timestamp: 2 });
  const before = chat.children.length;
  mode.addMessageToChat({ role: "user", content: "Next", timestamp: 3 });
  const [gap, next] = chat.children.slice(before);
  assert.ok(next instanceof UserMessageComponent);
  assert.ok(gap instanceof Spacer);
  assert.equal(gap.render(W).length, 0);
  try {
    tidyEnabled.set(false);
    assert.equal(gap.render(W).length, 1, "disabling Tidy restores the native spacer");
  } finally {
    tidyEnabled.set(true);
  }
  patchContainerBoxes({ user: "border", custom: "warning" }, { includeUser: false });
  assert.equal(gap.render(W).length, 1, "native user messages keep their spacer");
  patchContainerBoxes({ user: "border", custom: "warning" }, { includeUser: true, userOpen: true });
  assert.equal(gap.render(W).length, 0, "switching to rails also removes the gap");
  mode.addMessageToChat({ role: "user", content: "Another", timestamp: 4 });
  assert.equal(chat.children.at(-2)!.render(W).length, 1, "consecutive user prompts aren't a reply boundary");
});
