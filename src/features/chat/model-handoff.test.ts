import { describe, expect, it } from "vitest";
import type { Message } from "@/lib/ipc";
import { buildModelHandoff, HANDOFF_MESSAGE_LIMIT } from "./model-handoff";

const t = (key: string, options?: { count?: number }) =>
  key === "chat.modelHandoffPrefix"
    ? `最近 ${options?.count} 条原文，请继续：`
    : key === "chat.modelHandoffUser"
      ? "用户"
      : "助手";

const msg = (seq: number, role: "user" | "assistant", text: string): Message => ({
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

  it("无可迁移文本时返回空串", () => {
    expect(buildModelHandoff([], t)).toBe("");
    expect(buildModelHandoff(undefined, t)).toBe("");
  });
});
