# 自动授权工具权限 — 设计文档

日期：2026-12-05
状态：待批准

## 目标

新增一个**应用级设置开关**：开启后，后端对所有引擎的 `can_use_tool` 请求（工具权限，不含 AskUserQuestion）自动回复 `allow`，不再拒绝、不再弹权限卡。用户无需逐次批准工具调用，模型可直接执行 Bash/Edit/Write/MCP 等工具。

## 非目标

- **不自动放行 AskUserQuestion**：模型向用户提问是交互而非权限，仍走现有 UI 问答流程，用户照常回答。
- **不改变 bypass 模式**：bypass 是 spawn 时用 CLI 标志预授权（`--dangerously-skip-permissions` 等），各引擎支持度不同。本方案是**运行时后端统一回复 allow**，覆盖所有发 `can_use_tool` 的引擎，不依赖引擎是否支持 bypass 标志。两者可叠加：bypass + 自动授权 = 双重放行（bypass 时引擎本就不发请求，自动授权是兜底）。
- **不做会话级/临时授权**：开关是应用级持久化设置，不随会话变化。
- **不改引擎 spawn 逻辑**：`resolve_permission`、`supported_permissions`、各引擎 `build_command` 均不动。

## 现状分析

### 权限模式与运行时回复

四种权限模式（`auto` / `manual` / `plan` / `bypass`），`Engine::resolve_permission` 把请求映射到引擎支持的模式。**bypass** 在 spawn 时通过 CLI 标志预授权，运行时引擎通常不再发 `can_use_tool`。**非 bypass 模式**（auto/manual/plan）下，引擎在运行时会对需要审批的工具发 `can_use_tool` 控制请求。

### `can_use_tool` 处理链路（Claude）

1. Claude CLI 发 `control_request`（`subtype: "can_use_tool"`），含 `tool_name`、`tool_use_id`、`request_id`。
2. `claude.rs:parse_line`（约 571 行）解析：
   - `tool_name == "AskUserQuestion"` → 转成 `EngineEvent::Question`，路由到 UI 让用户回答。
   - 其他工具 → 转成 `EngineEvent::ControlPermissionDeny { request_id, tool_name }`。
3. `reader.rs:775` 处理 `ControlPermissionDeny`：构造 `control_response`，`behavior: "deny"`，附带说明文字，写回 CLI stdin。**这是方案 A 的改动点。**

### 设置存储

`AppSettings`（`settings.rs:25`）是应用级持久化设置，`read_settings()` 在 `prepare_launch`（`engine/mod.rs:626`）已调用。开关加在此结构，通过 `RunContext` 传入 reader。

### RunContext 构造

`RunContext`（`reader.rs:948`）在 `engine/mod.rs:1464` 等位置构造，携带本轮运行的全部上下文。`prepare_launch` 已持有 settings，可在此把开关状态注入 `RunContext`。

## 设计

### 1. 设置字段

`AppSettings` 新增：

```rust
/// 自动授权工具权限（设置 → 通用）。开启后，后端对所有引擎的
/// can_use_tool 请求自动回复 allow，不再拒绝或弹权限卡。
/// 不影响 AskUserQuestion（仍走 UI 问答）。默认关闭。
#[serde(default)]
pub auto_grant_tool_permissions: bool,
```

### 2. RunContext 携带开关

`RunContext` 新增字段：

```rust
/// 自动授权工具权限开关（取自发送时的设置）。为 true 时，
/// ControlPermissionDeny 处理改发 allow 而非 deny。
pub(crate) auto_grant_tool_permissions: bool,
```

`prepare_launch` 在构造 `RunContext` 时从 `settings.auto_grant_tool_permissions` 注入。所有 `RunContext` 构造点（含测试）需补此字段——测试默认 `false`。

### 3. reader 处理逻辑

`reader.rs` 的 `ControlPermissionDeny` 处理分支：根据开关选择回复形状。

**关闭（默认，现有行为）**：`behavior: "deny"`，附带现有说明文字，不变。

**开启**：构造 `behavior: "allow"` 的 `control_response`，回传 `request_id`。不附带 deny 说明。回复形状对齐 Claude SDK 的 allow 协议：

```json
{
  "type": "control_response",
  "response": {
    "subtype": "success",
    "request_id": "<request_id>",
    "response": {
      "behavior": "allow"
    }
  }
}
```

实现上，在 `ControlPermissionDeny` 分支内分支判断 `ctx.auto_grant_tool_permissions`，构造对应的 JSON。两条回复都走现有的 `tokio::spawn` + `registry.write_line` 路径，管道处理逻辑不变。

### 4. 事件与 UI

- **不新增引擎事件**：`ControlPermissionDeny` 仍由 parse_line 产生，只是 reader 的回复内容不同。前端无需改动。
- **权限卡**：自动授权开启时，工具权限不再被拒，前端不会收到 `PermissionDenied` 事件，自然不弹权限卡。无需前端改动。
- **设置 UI**：`src/features` 中通用设置页新增一个开关项，绑定 `auto_grant_tool_permissions`，沿用现有开关组件和 i18n 方式。文案要点明「自动批准所有工具调用，AskUserQuestion 仍需手动回答」。

### 5. i18n

`src/i18n` 新增开关的中英文文案。说明文字需明确：
- 开启后所有工具调用自动批准，不弹权限卡。
- AskUserQuestion（模型提问）仍会弹窗，需手动回答。

## 安全考量

- **开关默认关闭**：不影响现有行为，用户需显式开启。
- **不绕过 AskUserQuestion**：模型向用户的提问始终可见，用户不会在不知情的情况下被模型"自动回答"。
- **不读凭据、不隐藏窗口、不跨进程**：本功能纯在 engine reader 内回复控制协议，不触碰 AGENTS.md 安全约束的任何红线。
- **bypass 已存在的先例**：bypass 模式已允许 `--dangerously-skip-permissions`，自动授权是同一信任级别的运行时版本，用户显式开启即知情同意。

## 验证计划

1. **单元测试**（`src-tauri/tests/`）：
   - 开关关闭时，`ControlPermissionDeny` 回复 `behavior: "deny"`（回归，确认现有行为不变）。
   - 开关开启时，回复 `behavior: "allow"`，`request_id` 正确回传。
   - `RunContext` 各构造点补字段后编译通过。
2. **send_path 测试**：构造一条 `can_use_tool` 控制请求，验证开关开启时 reader 回 allow、CLI 继续执行而非被拒。
3. **前端构建**：`pnpm build` 确认设置页改动类型检查通过。
4. **cargo 测试**：`cargo test --test send_path` 及相关 engine 测试通过。

## 不改动范围

- `src-tauri/src/engine/claude.rs`、`codebuddy.rs` 等引擎的 `parse_line`：`can_use_tool` 的事件转换不变，仍产生 `ControlPermissionDeny`。
- `Engine::resolve_permission`、`supported_permissions`、`build_command`：spawn 逻辑不动。
- `plan_approval`：计划审批不受影响。
- 插件 SDK：不涉及。
