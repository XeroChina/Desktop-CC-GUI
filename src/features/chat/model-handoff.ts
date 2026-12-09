import type { Message } from "@/lib/ipc";

/**
 * 这些引擎在续接旧会话时以「会话原模型」为准，会忽略本次请求携带的模型
 * （实测 Antigravity `agy`：`--conversation` 存在时 `--model` 不生效）。
 * 因此在这类引擎的已有会话里切换模型时，必须新开会话才能让新模型生效；
 * 为不丢上下文，切换时把旧会话最近若干条原文作为新会话首条消息带过去。
 *
 * 白名单与后端能力表分离（同 fork 白名单的做法）：新增这类引擎时两处一起改。
 */
export const MODEL_FIXED_ON_RESUME: readonly string[] = ["agy"];

/** 迁移上下文时携带的最近消息条数（user/assistant 文本）。 */
export const HANDOFF_MESSAGE_LIMIT = 20;

/**
 * 构造切换模型时注入新会话的首条消息：一句说明 + 旧会话最近若干条原文。
 * 没有可迁移的文本时返回空串（调用方据此跳过自动发送）。
 */
export function buildModelHandoff(
  messages: readonly Message[] | undefined,
  t: (key: string, options?: { count?: number }) => string,
): string {
  const usable = (messages ?? []).filter(
    (message) =>
      (message.role === "user" || message.role === "assistant") &&
      Boolean(message.text?.trim()),
  );
  const recent = usable.slice(-HANDOFF_MESSAGE_LIMIT);
  if (recent.length === 0) return "";
  const body = recent
    .map((message) => {
      const who = message.role === "user" ? t("chat.modelHandoffUser") : t("chat.modelHandoffAssistant");
      return `- ${who}: ${message.text}`;
    })
    .join("\n");
  const prefix = t("chat.modelHandoffPrefix", { count: recent.length });
  return `${prefix}\n\n${body}`;
}
