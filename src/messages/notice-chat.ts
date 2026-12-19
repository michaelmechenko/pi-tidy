/** Pi appends idle custom messages directly to the UI. Index them before the
 * first paint: the launching tool is earlier in the transcript than its receipt. */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { beginNoticeFrame, noteDelegateNotice, noteReceiptEntry, receiptClaimed } from "../turns/delegate-notices.ts";
import { prepareBatches, registerReceipts } from "./receipt-batch.ts";
import { frameEntry } from "./message-frame.ts";
import { prepareNotices, registerNotice } from "./notice-fold.ts";
import { remainingReceipts, subagentReceipts } from "./job-receipts.ts";
import { cleanNotice, inlineNotice, type NoticeView } from "./extension-notice.ts";

const PATCH = Symbol.for("pi-tidy:notice-chat");

function trackFrames(chat: any): void {
  if (typeof chat?.render !== "function" || chat[PATCH]) return;
  const render = chat.render;
  chat.render = function (this: any, width: number) {
    beginNoticeFrame();
    if (Array.isArray(this.children)) {
      prepareBatches(this.children);
      prepareNotices(this.children);
    }
    return render.call(this, width);
  };
  chat[PATCH] = true;
}

function adoptEntry(chat: any, entry: any, before: number): void {
  const children = chat?.children;
  if (!Array.isArray(children) || children.length !== before + 1) return;
  // While streaming Pi splices the entry in front of the reply, not at the tail.
  let i = children.length - 1;
  while (i >= 0 && children[i]?.entry !== entry) i--;
  const child = children[i];
  if (!child?.customComponent || typeof child.render !== "function") return;
  if (entry.customType === "subagent-completion") {
    const items = subagentReceipts(entry.data);
    if (!items) return;
    trackFrames(chat);
    noteReceiptEntry(entry, items);
    frameEntry(child, () => remainingReceipts(items.filter(item => !receiptClaimed(item))));
    registerReceipts(child, items);
  }
  if (entry.customType === "plan-source-closeout" && typeof entry.data?.text === "string" && entry.data.text.trim()) {
    const body = cleanNotice(entry.data.text).replace(/^Plan complete: /, "");
    const view: NoticeView = { label: { name: "Plan complete", tone: "success" }, body, icon: "todo", plain: true, fold: { kind: "plan_complete" } };
    trackFrames(chat);
    frameEntry(child, () => view);
    registerNotice(child, view);
  }
}

export function installNoticeChat(): void {
  const proto = (InteractiveMode as any)?.prototype;
  // Other Tidy features also wrap addMessageToChat. A flag on the outer
  // function alone would install another inner wrapper after every reload.
  if (!proto || proto[PATCH]) return;
  proto[PATCH] = true;
  const insert = proto.addCustomEntryToChat;
  if (typeof insert === "function") {
    const wrapped = function (this: any, entry: any, ...args: unknown[]) {
      const chat = this.chatContainer;
      const before = chat?.children?.length;
      const result = insert.call(this, entry, ...args);
      if (entry?.type === "custom" && (entry.customType === "plan-source-closeout" || entry.customType === "subagent-completion")) {
        adoptEntry(chat, entry, before);
      }
      return result;
    };
    proto.addCustomEntryToChat = wrapped;
  }
  const add = proto.addMessageToChat;
  if (typeof add === "function") {
    const wrapped = function (this: any, message: any, ...args: unknown[]) {
      const result = add.call(this, message, ...args);
      if (message?.role !== "custom" || !message.display) return result;
      const child = this.chatContainer?.children?.at(-1);
      if (message.customType === "tmux-job-completion") {
        trackFrames(this.chatContainer);
        const receipt = noteDelegateNotice(message)?.receipt;
        if (receipt && child?.message === message && typeof child.render === "function") registerReceipts(child, [receipt]);
      } else if (child?.message === message) {
        const view = inlineNotice(message);
        if (view) {
          trackFrames(this.chatContainer);
          registerNotice(child, view);
        }
      }
      return result;
    };
    proto.addMessageToChat = wrapped;
  }
}
