import type { Message, TodoPayloadItem } from "@/lib/ipc";

/**
 * 这些引擎在续接旧会话时以「会话原模型」为准，会忽略本次请求携带的模型
 * （实测 Antigravity agy：--conversation 存在时 --model 不生效）。
 * 因此在这类引擎的已有会话里切换模型时，必须新开会话才能让新模型生效；
 * 为不丢上下文，切换时把旧会话的关键事实作为新会话首条消息带过去。
 *
 * 白名单与后端能力表分离（同 fork 白名单的做法）：新增这类引擎时两处一起改。
 */
export const MODEL_FIXED_ON_RESUME: readonly string[] = ["agy"];

/** 迁移时携带的最近对话条数（user/assistant 文本）。 */
export const HANDOFF_MESSAGE_LIMIT = 20;

const MAX_FILES = 30;
const MAX_ERRORS = 6;
const MAX_ERROR_LEN = 240;
const MAX_TODOS = 10;

const ERROR_PATTERN = /error|denied|failed|refused|not found|exit code [1-9]|拒绝|失败/i;

function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result === null || result === undefined) return "";
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

/**
 * 程序化交接卡：从会话消息里零 LLM 调用地提取
 *   - 最近若干条对话原文
 *   - 改动过的文件（tool 行的 path）
 *   - 工具失败 / 权限拒绝（摘要）
 *   - 未完成任务（todos）
 * 不做语义摘要、不调用任何模型，切换时同步生成。
 */
export function buildModelHandoff(
  messages: readonly Message[] | undefined,
  t: (key: string, options?: { count?: number }) => string,
): string {
  const all = messages ?? [];

  const usable = all.filter(
    (message) =>
      (message.role === "user" || message.role === "assistant") &&
      Boolean(message.text?.trim()),
  );
  const recent = usable.slice(-HANDOFF_MESSAGE_LIMIT);

  const fileSet = new Set<string>();
  const errors: string[] = [];
  let todos: TodoPayloadItem[] = [];
  for (const message of all) {
    if (message.role === "tool") {
      const path = message.path?.trim();
      if (path) fileSet.add(path);
      const text = resultText(message.result);
      if (text && ERROR_PATTERN.test(text)) {
        errors.push(text.slice(0, MAX_ERROR_LEN));
      }
    }
    if (message.todos) {
      todos = message.todos.replace
        ? message.todos.items
        : [...todos, ...message.todos.items];
    }
  }
  const files = [...fileSet].slice(-MAX_FILES);
  const pendingTodos = todos
    .filter((item) => item.status !== "complete" && item.status !== "dropped")
    .slice(-MAX_TODOS);

  const parts: string[] = [];
  if (recent.length) {
    const body = recent
      .map((message) => {
        const who =
          message.role === "user"
            ? t("chat.modelHandoffUser")
            : t("chat.modelHandoffAssistant");
        return `- ${who}: ${message.text}`;
      })
      .join("\n");
    parts.push(`${t("chat.modelHandoffPrefix", { count: recent.length })}\n\n${body}`);
  }
  if (files.length) {
    parts.push(`${t("chat.handoffFiles")}\n${files.map((file) => `- ${file}`).join("\n")}`);
  }
  if (errors.length) {
    parts.push(
      `${t("chat.handoffErrors")}\n${errors.slice(-MAX_ERRORS).map((error) => `- ${error}`).join("\n")}`,
    );
  }
  if (pendingTodos.length) {
    parts.push(
      `${t("chat.handoffTodos")}\n${pendingTodos.map((item) => `- ${item.content}`).join("\n")}`,
    );
  }
  if (parts.length === 0) return "";
  parts.push(t("chat.handoffStateHint"));
  return parts.join("\n\n");
}
