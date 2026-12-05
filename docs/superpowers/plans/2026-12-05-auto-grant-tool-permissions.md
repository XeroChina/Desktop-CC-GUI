# 自动授权工具权限 实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 subagent-driven-development（推荐）或 executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 新增应用级设置开关，开启后后端对所有引擎的 `can_use_tool` 工具权限请求自动回复 `allow`（AskUserQuestion 不受影响），用户无需逐次批准工具调用。

**架构：** 在 `AppSettings` 加 `auto_grant_tool_permissions: bool` 持久化开关；`TurnCore`（事件分发核心，`ControlPermissionDeny` 在此处理）加同名字段，`prepare_launch` 从 settings 注入；`ControlPermissionDeny` 分支按开关选择构造 `behavior: "allow"` 或 `behavior: "deny"` 的 `control_response`，回复逻辑提取为纯函数以便单测。前端通用设置页加开关行 + 三语 i18n。

**技术栈：** Rust（Tauri 2，`src-tauri/src/engine/`）、React/TypeScript（`src/features/settings/`）、Vitest。

**规格：** `docs/superpowers/specs/2026-12-05-auto-grant-tool-permissions-design.md`

> **设计偏差说明：** 设计文档说开关加在 `RunContext`。实际 `ControlPermissionDeny` 在 `TurnCore::dispatch_event`（`reader.rs:405`）内处理，用 `self.registry`/`self.run_id` 写回，不经过 `RunContext`。因此开关加在 `TurnCore`（`RunContext` 的 `dispatch_event` 委托给 `self.core.dispatch_event`，字段在 `TurnCore` 上即可被分发逻辑访问）。本计划以此为准。

## 全局约束

- 开关默认 `false`，不影响现有行为。
- 不自动放行 AskUserQuestion：它走 `EngineEvent::Question` 路由，不经过 `ControlPermissionDeny`，天然不受影响，无需额外隔离代码。
- 不改动引擎 `parse_line`、`resolve_permission`、`supported_permissions`、`build_command`、`plan_approval`。
- 不新增引擎事件，前端无需改动事件处理。
- 设置文案需说明：开启后所有工具调用自动批准，AskUserQuestion（模型提问）仍需手动回答。
- 用户可见文本沿用 `src/i18n` 的三语（zh/ko/en）方式。
- 提交由人类明确决策；AI 不自行 commit/push。

## 审查重点（Review Focus）

1. **开关关闭时，工具权限仍被拒绝（deny），行为完全不变**——由任务 2 的单测覆盖（验证 `permission_control_response(allow=false)` 产出 `behavior: "deny"`）。
2. **开关开启时，工具权限被放行（allow）**——由任务 2 的单测覆盖（验证 `permission_control_response(allow=true)` 产出 `behavior: "allow"`）。
3. **回复的 request_id 与请求一致，不串号**——由任务 2 的单测覆盖（传入特定 `request_id`，验证回复 JSON 中回显同一值）。
4. **AskUserQuestion 不受开关影响，仍走 UI 问答**——现有 `claude.rs`/`codebuddy.rs` 的 `parse_line` 测试已覆盖（AskUserQuestion 产生 `Question` 事件而非 `ControlPermissionDeny`）；任务 2 验证时运行这些既有测试确认未回归。
5. **host-transport 引擎（grok/qoder/dsh/codex/omp）的 `TurnCore` 构造点补 `false` 后编译通过、现有测试不回归**——由任务 1 编译 + 任务 4 的 cargo 测试覆盖。若未来某 host-transport 引擎开始发 `can_use_tool`，需在对应构造点也注入开关（当前无引擎走此路径）。

---

## 文件结构

- **修改** `src-tauri/src/settings.rs` — `AppSettings` 新增 `auto_grant_tool_permissions: bool` 字段
- **修改** `src-tauri/src/engine/reader.rs` — `TurnCore` 新增同名字段；`ControlPermissionDeny` 分支按开关构造 allow/deny 回复；提取纯函数 `permission_control_response`；所有 `TurnCore` 构造点（含测试区）补字段值
- **修改** `src-tauri/src/engine/mod.rs` — `prepare_launch` 构造 `TurnCore` 时从 `settings.auto_grant_tool_permissions` 注入开关
- **修改** `src-tauri/src/engine/dsh_session.rs`、`grok_acp.rs`、`codex_app.rs`、`omp_acp.rs`、`opencode_session.rs`、`minimax_acp.rs` — 各 `TurnCore` 构造点补 `auto_grant_tool_permissions: false`（host-transport，当前不产生 `ControlPermissionDeny`）
- **修改** `src/features/settings/GeneralSection.tsx` — 通用设置页新增开关行
- **修改** `src/i18n/zh.ts`、`ko.ts`、`en.ts` — 新增开关标题与说明文案
- **测试** `src-tauri/src/engine/reader.rs` 测试区 — 单测 `permission_control_response` 函数

---

### 任务 1：后端设置字段 + TurnCore 字段 + 所有构造点补值

**文件：**
- 修改：`src-tauri/src/settings.rs`
- 修改：`src-tauri/src/engine/reader.rs`（`TurnCore` 结构体 + 所有 `TurnCore {` 构造点，含测试区）
- 修改：`src-tauri/src/engine/mod.rs`（`prepare_launch` 中的 `TurnCore` 构造点）
- 修改：`src-tauri/src/engine/dsh_session.rs`、`grok_acp.rs`、`codex_app.rs`、`omp_acp.rs`、`opencode_session.rs`、`minimax_acp.rs`（各 `TurnCore` 构造点）

**交付物：** `TurnCore` 携带 `auto_grant_tool_permissions: bool` 字段，所有构造点编译通过；`prepare_launch` 从设置注入开关。此任务不改变行为（字段存在但分发逻辑未用）。

- [ ] **步骤 1：在 `AppSettings` 加字段**

打开 `src-tauri/src/settings.rs`，在 `AppSettings` 结构体中（参考 `web_auth_enabled` 附近的开关字段模式）新增：

```rust
/// 自动授权工具权限（设置 → 通用）。开启后，后端对所有引擎的
/// can_use_tool 请求自动回复 allow，不再拒绝或弹权限卡。
/// 不影响 AskUserQuestion（仍走 UI 问答）。默认关闭。
#[serde(default)]
pub auto_grant_tool_permissions: bool,
```

- [ ] **步骤 2：在 `TurnCore` 加字段**

打开 `src-tauri/src/engine/reader.rs`，在 `TurnCore` 结构体（约 341 行）中新增字段，放在 `followup` 字段之后：

```rust
/// 自动授权工具权限开关（取自发送时的设置）。为 true 时，
/// ControlPermissionDeny 处理改发 allow 而非 deny。
pub(crate) auto_grant_tool_permissions: bool,
```

- [ ] **步骤 3：补 `prepare_launch` 构造点（生产主路径）**

在 `src-tauri/src/engine/mod.rs` 的 `prepare_launch` 中，`TurnCore` 构造（约 1465 行，`core: TurnCore { ... }`）补：

```rust
auto_grant_tool_permissions: settings.auto_grant_tool_permissions,
```

放在 `followup` 字段之后。`settings` 在 `prepare_launch` 第 626 行已通过 `crate::settings::read_settings().unwrap_or_default()` 取得，可直接引用。

- [ ] **步骤 4：补 host-transport 引擎构造点**

在以下文件的每个 `TurnCore {` 构造点，在 `followup` 字段之后补 `auto_grant_tool_permissions: false,`（这些引擎走 host-transport，当前不产生 `ControlPermissionDeny`，默认关闭行为不变）：

- `src-tauri/src/engine/dsh_session.rs`（约 1434、1730、1821、1918 行）
- `src-tauri/src/engine/grok_acp.rs`（约 579 行）
- `src-tauri/src/engine/codex_app.rs`（约 2034、2263 行）
- `src-tauri/src/engine/omp_acp.rs`（约 998 行）
- `src-tauri/src/engine/opencode_session.rs`（约 907 行）
- `src-tauri/src/engine/minimax_acp.rs`（约 1107 行）

- [ ] **步骤 5：补 `mod.rs` 其余 `TurnCore` 构造点**

在 `src-tauri/src/engine/mod.rs` 的其余 `TurnCore {` 构造点（约 1547、3063、3106、3169、3221、3735 行，均为测试区），在 `followup` 字段之后补 `auto_grant_tool_permissions: false,`。

- [ ] **步骤 6：补 `reader.rs` 测试区 `TurnCore` 构造点**

在 `src-tauri/src/engine/reader.rs` 测试区（`#[cfg(test)] mod tests`）的所有 `TurnCore {` 构造点（约 1646、1704、1773、1878、1916、1975、2073、2170 行），在 `followup` 字段之后补 `auto_grant_tool_permissions: false,`。

- [ ] **步骤 7：编译验证**

运行：`cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | Select-String "error|warning: unused"`
预期：无 `error`。可能有 `unused` 警告（字段尚未使用），属预期，任务 2 会使用它。

- [ ] **步骤 8：Commit**

```bash
git add src-tauri/src/settings.rs src-tauri/src/engine/reader.rs src-tauri/src/engine/mod.rs src-tauri/src/engine/dsh_session.rs src-tauri/src/engine/grok_acp.rs src-tauri/src/engine/codex_app.rs src-tauri/src/engine/omp_acp.rs src-tauri/src/engine/opencode_session.rs src-tauri/src/engine/minimax_acp.rs
git commit -m "feat(permissions): 新增自动授权工具权限设置与 TurnCore 字段"
```

---

### 任务 2：ControlPermissionDeny 的 allow/deny 回复逻辑 + 单测

**文件：**
- 修改：`src-tauri/src/engine/reader.rs`（`TurnCore::dispatch` 中 `ControlPermissionDeny` 分支 + 新增纯函数 + 测试区）

**交付物：** 开关开启时 `ControlPermissionDeny` 回复 `behavior: "allow"`，关闭时维持 `deny`；逻辑提取为可单测的纯函数。

- [ ] **步骤 1：编写失败的测试**

在 `src-tauri/src/engine/reader.rs` 测试区（`mod tests` 内）新增两个测试，直接验证 `permission_control_response` 纯函数（函数在步骤 3 实现，此处先写测试）：

```rust
#[test]
fn permission_control_response_denies_when_auto_grant_off() {
    let line = permission_control_response("req-1", "Bash", false);
    let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(parsed["response"]["response"]["behavior"], "deny");
    assert_eq!(parsed["response"]["request_id"], "req-1");
    // deny 附带说明文字
    assert!(parsed["response"]["response"]["message"]
        .as_str()
        .unwrap()
        .contains("denied"));
}

#[test]
fn permission_control_response_allows_when_auto_grant_on() {
    let line = permission_control_response("req-2", "Edit", true);
    let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(parsed["response"]["response"]["behavior"], "allow");
    assert_eq!(parsed["response"]["request_id"], "req-2");
    // allow 不附带 deny 说明文字
    assert!(parsed["response"]["response"].get("message").is_none());
}
```

- [ ] **步骤 2：运行测试验证失败**

运行：`cargo test --manifest-path src-tauri/Cargo.toml permission_control_response 2>&1`
预期：FAIL，报错 "cannot find function `permission_control_response`"。

- [ ] **步骤 3：实现 `permission_control_response` 纯函数 + 改造 dispatch 分支**

在 `src-tauri/src/engine/reader.rs` 中（`TurnCore` 结构体附近、`dispatch` 方法之前的模块级区域）新增纯函数。该函数根据开关返回 `control_response` 的 JSON 字符串：

```rust
/// 构造 can_use_tool 的 control_response 回复。`allow` 为 true 时放行
/// 工具权限，否则拒绝并附说明文字。回复经 registry.write_line 写回 CLI
/// stdin。
fn permission_control_response(request_id: &str, tool_name: &str, allow: bool) -> String {
    if allow {
        serde_json::json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": { "behavior": "allow" },
            },
        })
        .to_string()
    } else {
        serde_json::json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": {
                    "behavior": "deny",
                    "message": format!(
                        "This client cannot show tool-permission prompts; the {tool_name} call was denied. Work around it, or tell the user what you would have run so they can approve it another way."
                    ),
                },
            },
        })
        .to_string()
    }
}
```

然后在 `TurnCore::dispatch` 的 `EngineEvent::ControlPermissionDeny { request_id, tool_name }` 分支（约 775 行），将现有的内联 JSON 构造替换为调用此函数，并按 `self.auto_grant_tool_permissions` 决定 `allow` 取值。保留现有的 `tokio::spawn` + `registry.write_line(&run_id, line).await` 管道逻辑不变，仅 `line` 的来源改为函数调用：

```rust
EngineEvent::ControlPermissionDeny {
    request_id,
    tool_name,
} => {
    let registry = Arc::clone(&self.registry);
    let run_id = self.run_id.clone();
    let line = permission_control_response(&request_id, &tool_name, self.auto_grant_tool_permissions);
    tokio::spawn(async move {
        let _ = registry.write_line(&run_id, line).await;
    });
}
```

注意：保留原分支的注释说明（说明 deny 的语义），但补充一句说明开关开启时发 allow。

- [ ] **步骤 4：运行测试验证通过**

运行：`cargo test --manifest-path src-tauri/Cargo.toml permission_control_response 2>&1`
预期：2 个测试 PASS。

- [ ] **步骤 5：运行既有 claude/codebuddy parse_line 测试，确认 AskUserQuestion 未回归**

运行：`cargo test --manifest-path src-tauri/Cargo.toml 2>&1 | Select-String "claude|codebuddy|control|permission"`
预期：现有 `claude`/`codebuddy` 的 `parse_line` 相关测试全部 PASS，无回归（AskUserQuestion 仍产生 `Question` 事件）。

- [ ] **步骤 6：Commit**

```bash
git add src-tauri/src/engine/reader.rs
git commit -m "feat(permissions): ControlPermissionDeny 按开关回复 allow 或 deny"
```

---

### 任务 3：前端设置开关 UI + 三语 i18n

**文件：**
- 修改：`src/features/settings/GeneralSection.tsx`
- 修改：`src/i18n/zh.ts`、`src/i18n/ko.ts`、`src/i18n/en.ts`
- 修改：`src/lib/ipc.ts`（`AppSettings` 类型加字段）

**交付物：** 通用设置页出现「自动授权工具权限」开关，可读写并持久化。

- [ ] **步骤 1：在 `AppSettings` 类型加字段**

打开 `src/lib/ipc.ts`，找到 `AppSettings` 类型定义（参考 `webRelayUnattended?: boolean | null;` 附近的字段），新增：

```ts
autoGrantToolPermissions?: boolean;
```

- [ ] **步骤 2：新增 i18n 文案（zh）**

打开 `src/i18n/zh.ts`，在 `settings` 命名空间下（参考 `webAccessAutoStart` / `webAccessAutoStartDesc` 附近）新增：

```ts
autoGrantToolPermissions: "自动授权工具权限",
autoGrantToolPermissionsDesc:
  "开启后，所有工具调用（如文件读写、命令执行）自动批准，不再弹出权限确认。模型向你提问（AskUserQuestion）仍需手动回答。",
```

- [ ] **步骤 3：新增 i18n 文案（ko）**

打开 `src/i18n/ko.ts`，在 `settings` 命名空间下新增：

```ts
autoGrantToolPermissions: "도구 권한 자동 허용",
autoGrantToolPermissionsDesc:
  "기능을 켜면 모든 도구 호출(파일 읽기/쓰기, 명령 실행 등)을 자동으로 허용하여 권한 확인 창을 표시하지 않습니다. 모델이 질문하는(AskUserQuestion) 경우는 여전히 직접 답변해야 합니다.",
```

- [ ] **步骤 4：新增 i18n 文案（en）**

打开 `src/i18n/en.ts`，在 `settings` 命名空间下新增：

```ts
autoGrantToolPermissions: "Auto-grant tool permissions",
autoGrantToolPermissionsDesc:
  "When on, all tool calls (file reads/writes, command execution, etc.) are approved automatically without a permission prompt. Questions the model asks you (AskUserQuestion) still require a manual answer.",
```

- [ ] **步骤 5：在通用设置页加开关行**

打开 `src/features/settings/GeneralSection.tsx`。参考 `WebAccessSection.tsx` 中 `webAccessAutoStart` 开关的模式（`SettingsRow` + 开关组件 + `aria-label`），在通用设置页合适位置（参考 `theme` 行的下方或与其他通用开关同区）新增一行：

```tsx
<SettingsRow
  anchor="autoGrantToolPermissions"
  label={t("settings.autoGrantToolPermissions")}
  description={t("settings.autoGrantToolPermissionsDesc")}
>
  <Switch
    aria-label={t("settings.autoGrantToolPermissions")}
    checked={settings.autoGrantToolPermissions === true}
    onCheckedChange={(enabled) =>
      void save({ autoGrantToolPermissions: enabled })
    }
  />
</SettingsRow>
```

`save` 是 `useGeneralSettingsState` 提供的 read-modify-write 持久化函数（已在 `GeneralSection.tsx:119` 定义），沿用即可。`Switch` 组件若已从 UI 库导入则复用；若未导入，参考同文件其他开关的导入方式。

- [ ] **步骤 6：前端构建验证**

运行：`pnpm build 2>&1 | Select-String "error|Error"`
预期：无类型错误、构建错误。

- [ ] **步骤 7：Commit**

```bash
git add src/features/settings/GeneralSection.tsx src/i18n/zh.ts src/i18n/ko.ts src/i18n/en.ts src/lib/ipc.ts
git commit -m "feat(settings): 通用设置页新增自动授权工具权限开关"
```

---

### 任务 4：全量验证

**文件：** 无（仅运行验证命令）

- [ ] **步骤 1：运行 send_path 测试**

运行：`cargo test --manifest-path src-tauri/Cargo.toml --test send_path 2>&1 | Select-String "test result|FAIL"`
预期：`test result: ok`，无 FAIL。

- [ ] **步骤 2：运行 engine 模块相关测试**

运行：`cargo test --manifest-path src-tauri/Cargo.toml 2>&1 | Select-String "test result|FAIL"`
预期：全部 `test result: ok`，无 FAIL。重点关注 `reader`、`claude`、`codebuddy` 模块测试通过。

- [ ] **步骤 3：前端类型检查 + 测试**

运行：`pnpm exec vitest run src/features/settings 2>&1 | Select-String "test result|FAIL|passed"`
预期：settings 相关测试通过，无新增失败。

- [ ] **步骤 4：确认 `src-tauri` 无业务逻辑越界改动**

运行：`git diff --stat`
预期：改动仅限任务 1-3 列出的文件，`src-tauri` 中无 `claude.rs`、`codebuddy.rs`、各引擎 `build_command`/`resolve_permission` 的改动。

- [ ] **步骤 5：报告验证结果**

汇总实际通过、失败、跳过的测试，向用户报告。若全部通过，说明自动授权功能实现完成，等待用户决定是否提交/推送（AI 不自行提交）。
