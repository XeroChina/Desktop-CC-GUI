import { describe, expect, it } from "vitest";
import type { Message } from "@/lib/ipc";
import { buildModelHandoff, HANDOFF_MESSAGE_LIMIT } from "./model-handoff";

const t = (key: string, options?: { count?: number }) => {
  if (key === "chat.modelHandoffPrefix")
    return `最近 ${options?.count} 条原文，请继续：`;
  if (key === "chat.modelHandoffUser") return "用户";
  if (key === "chat.modelHandoffAssistant") return "助手";
  return key;
};

const msg = (seq: number, role: string, text: string): Message => ({
  seq,
  role,
  text,
  ts: null,
});

describe("buildModelHandoff", () => {
  it("拼接最近若干条 user/assistant 原文并加说明", () => {
    const handoff = buildModelHandoff(
      [msg(1, "user", "旧问题"), msg(2, "assistant", "旧回答")],
      t,
    );
    expect(handoff).toContain("最近 2 条原文，请继续：");
    expect(handoff).toContain("- 用户: 旧问题");
    expect(handoff).toContain("- 助手: 旧回答");
  });

  it("超过上限只取最近 N 条", () => {
    const messages = Array.from({ length: HANDOFF_MESSAGE_LIMIT + 5 }, (_, i) =>
      msg(i + 1, "user", `第 ${i + 1} 条`),
    );
    const handoff = buildModelHandoff(messages, t);
    expect(handoff).toContain(`最近 ${HANDOFF_MESSAGE_LIMIT} 条原文`);
    expect(handoff).toContain(`第 ${messages.length} 条`);
    expect(handoff).not.toContain("第 1 条");
  });

  it("零模型调用地提取文件、工具错误与未完成任务", () => {
    const messages: Message[] = [
      msg(1, "user", "旧问题"),
      {
        seq: 2,
        role: "tool",
        text: "",
        path: "src/a.ts",
        result: "Error: command failed with exit code 1",
        ts: null,
      },
      {
        seq: 3,
        role: "tool",
        text: "",
        path: "docs/b.md",
        result: "ok",
        ts: null,
      },
      {
        seq: 4,
        role: "assistant",
        text: "已修改",
        todos: {
          replace: true,
          items: [{ content: "补测试", status: "pending" }],
        },
        ts: null,
      },
    ];
    const handoff = buildModelHandoff(messages, t);
    expect(handoff).toContain("chat.handoffFiles");
    expect(handoff).toContain("src/a.ts");
    expect(handoff).toContain("docs/b.md");
    expect(handoff).toContain("chat.handoffErrors");
    expect(handoff).toContain("Error: command failed with exit code 1");
    expect(handoff).toContain("chat.handoffTodos");
    expect(handoff).toContain("补测试");
    expect(handoff).toContain("chat.handoffStateHint");
  });

  it("无可迁移内容时返回空串", () => {
    expect(buildModelHandoff([], t)).toBe("");
    expect(buildModelHandoff(undefined, t)).toBe("");
  });
});
