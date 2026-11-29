/**
 * Record when each user message was sent so its frame or rail can show the time.
 */

import { InteractiveMode, UserMessageComponent } from "@earendil-works/pi-coding-agent";

/** `tidy.userMessageStyle`, resolved: a style, or pi's own look. */
export type UserMessageStyle = "frame" | "rail" | "off";

/**
 * A frame's side. clean-copy.ts recognises a framed row by it and strips it from the
 * clipboard, and older pi-starline versions do the same.
 */
export const USER_RAIL_GLYPH = "│";

/** Where the user message's clock is kept: pi's component only holds the text. */
export const USER_MESSAGE_TIME = Symbol.for("pi-tidy:user-message-time");
const USER_TIME_PATCH = Symbol.for("pi-tidy:user-time-patch");

export function installUserMessageTimes(): void {
  const proto = (InteractiveMode as any)?.prototype;
  const original = proto?.addMessageToChat;
  if (typeof original !== "function" || original[USER_TIME_PATCH]) return;
  const wrapped = function (this: any, message: any, options?: any) {
    const chat = this?.chatContainer;
    const before = Array.isArray(chat?.children) ? chat.children.length : -1;
    const result = original.call(this, message, options);
    if (message?.role === "user" && typeof message.timestamp === "number" && before >= 0) {
      for (let i = before; i < chat.children.length; i++) {
        const child = chat.children[i];
        if (child instanceof UserMessageComponent) (child as any)[USER_MESSAGE_TIME] = message.timestamp;
      }
    }
    return result;
  };
  (wrapped as any)[USER_TIME_PATCH] = true;
  proto.addMessageToChat = wrapped;
}
