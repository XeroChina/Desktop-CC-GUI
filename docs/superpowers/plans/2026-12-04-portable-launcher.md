# 便携化（Launcher + Program + Data 布局）实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 subagent-driven-development（推荐）或 executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 新增轻量 Rust launcher，实现便携包布局（根目录 launcher + `Program/` 运行程序 + `Data/` 用户数据），通过 `portable` 标志激活便携模式，复用现有 `portable-data.json` 机制，并在 GitHub Actions 上构建便携包 zip。

**架构：** 根目录 `ccgui-next.exe` 是 launcher（源码 bin `ccgui-launcher`），检测 `portable` 标志后决定是否写入 `Program\portable-data.json` 指针文件（指向 `Data\`），然后透传参数启动 `Program\ccgui-next.exe`（真正的主程序）。主程序的 `paths.rs` 便携机制不变，零改动。

**技术栈：** Rust（`std` + 已有 `dirs`/`dunce`/`serde_json`）、Tauri 2、GitHub Actions（Windows）。

**规格：** `docs/superpowers/specs/2026-12-04-portable-launcher-design.md`

## 全局约束

- launcher 源码放在 `src-tauri/src/bin/ccgui-launcher/main.rs`，**不修改 `Cargo.toml`**（Cargo 自动发现 `src/bin/*/main.rs`；`ccgui-computer-use` 即此模式）；`default-run` 保持 `ccgui-next` 不变。
- launcher 复用已有 `[dependencies]` 中的 `dirs`、`dunce`、`serde_json`，不新增依赖，不链接 tauri，不引用 `ccgui_next_lib`。
- launcher 的 home 校验用 `dirs::home_dir()`，与 `paths.rs` 生产环境语义一致（不得改用环境变量解析）。
- 指针文件 `Program\portable-data.json` 的 `appHome` 值必须为 `Data` 目录经 `dunce::canonicalize` 后的绝对路径，且带 `managedBy: "ccgui-launcher"` 字段。
- 非便携分支只删除带 `managedBy: "ccgui-launcher"` 标记的指针文件，无标记文件不动。
- launcher 启动主程序用 `spawn()`（非 `status()`），不等待，透传 `std::env::args().skip(1)` 全部参数。
- 不绕过 `paths.rs` 的安全约束：便携 home 不得在用户主目录内，launcher 在写入前做双保险校验。
- launcher 不设 `windows_subsystem = "windows"`（保留控制台便于看 stderr 报错）。
- 便携包假定目标机器已装 WebView2 Runtime（Windows 10/11 自带），不携带。
- 不提交任何 git commit/push——完成后报告，等待人类指示。

## 审查重点（Review Focus）

1. **便携包部署在用户主目录内**（如 `C:\Users\<user>\ccgui`）→ 期望 launcher 拒绝写入指针、报错退出，不启动主程序 → 任务 1 测试 `test_portable_refuses_data_under_home`。
2. **便携模式用过之后移除 `portable` 标志，残留 launcher 写的带标记指针** → 期望 launcher 清理该指针、主程序走 `~/.ccgui-next` → 任务 1 测试 `test_non_portable_removes_managed_pointer`。
3. **用户手动放置无 `managedBy` 标记的 `portable-data.json`，移除标志后** → 期望 launcher 不删除它、主程序仍走便携模式 → 任务 1 测试 `test_non_portable_keeps_unmanaged_pointer`。
4. **`Program\ccgui-next.exe` 不存在或路径错误** → 期望 launcher 报错退出，不静默成功 → 任务 1 测试 `test_launch_errors_when_program_missing`。
5. **`Data` 目录无法创建**（如同名文件占用、权限不足）→ 期望 launcher 报错退出，不写半截指针 → 任务 1 测试 `test_portable_errors_when_data_dir_unwritable`。

---

## 文件结构

- **创建** `src-tauri/src/bin/ccgui-launcher/main.rs` — launcher 源码，含核心函数与 `#[cfg(test)]` 单元测试模块。职责：解析路径、检测标志、管理指针文件、启动主程序。
- **创建** `.github/workflows/build-portable.yml` — Windows 便携包 CI 工作流。职责：编译三个 exe、组装便携包目录、压缩上传。
- **修改** `README.zh-CN.md` — 增加便携版使用说明。职责：文档。

`Cargo.toml`、`src-tauri/src/paths.rs`、主程序源码、`tauri.conf.json` 均**不改动**。

---

### 任务 1：launcher 源码与单元测试

**文件：**
- 创建：`src-tauri/src/bin/ccgui-launcher/main.rs`
- 测试：同文件内的 `#[cfg(test)] mod tests`（launcher 是独立 bin，逻辑函数可被同文件测试模块直接调用）

**核心函数签名（实现者按此签名实现，函数体由实现者写，签名和测试已钉死）：**

```rust
use std::path::{Path, PathBuf};

fn launcher_root() -> Result<PathBuf, String>;
fn program_exe_path(root: &Path) -> PathBuf;
fn data_dir(root: &Path) -> PathBuf;
fn portable_flag(root: &Path) -> PathBuf;
fn pointer_file(root: &Path) -> PathBuf;
fn is_under(path: &Path, ancestor: &Path) -> bool;
fn ensure_portable_pointer(root: &Path, home: &Path) -> Result<(), String>;
fn clear_managed_pointer(root: &Path) -> Result<(), String>;
fn launch_program(program: &Path, args: &[String]) -> Result<(), String>;
fn main();
```

- `program_exe_path` 在 Windows 返回 `root/Program/ccgui-next.exe`，非 Windows 返回 `root/Program/ccgui-next`（用 `cfg!(windows)`）。
- `ensure_portable_pointer(root, home)`：创建 `data_dir`，`dunce::canonicalize` 后用 `is_under` 校验不在 `home` 内，序列化 `{"appHome": <canonical>, "managedBy": "ccgui-launcher"}` 写入 `pointer_file`；已存在且 `appHome` 一致时跳过重写。
- `clear_managed_pointer(root)`：读取 `pointer_file`，仅当含 `managedBy == "ccgui-launcher"` 时删除，否则不动。
- `launch_program`：检查 `program` 存在，`std::process::Command::new(program).args(args).spawn()`，返回 `Ok(())` 或错误。
- `main`：解析 `launcher_root()`，有 `portable_flag` 则调 `ensure_portable_pointer`（home 用 `dirs::home_dir()`，失败用 `root` 兜底），否则调 `clear_managed_pointer`；再调 `launch_program`。任一环节出错向 stderr 打印 `[launcher] <错误>` 并 `std::process::exit(1)`。

- [ ] **步骤 1：编写失败的测试**

在 `src-tauri/src/bin/ccgui-launcher/main.rs` 的 `#[cfg(test)] mod tests` 中写入以下测试（测试用 `std::env::temp_dir()` 建临时目录树模拟 root，用临时目录作 home）：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_root(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccgui-launcher-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_portable_refuses_data_under_home() {
        let home = scratch_root("home");
        let root = home.join("ccgui-portable"); // root 在 home 内
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(root.join("Program")).unwrap();
        let err = ensure_portable_pointer(&root, &home).unwrap_err();
        assert!(err.contains("home"), "error should mention home: {err}");
        assert!(!pointer_file(&root).exists(), "no pointer should be written");
    }

    #[test]
    fn test_portable_writes_pointer_with_managed_by() {
        let home = scratch_root("home");
        let root = scratch_root("root");
        let result = ensure_portable_pointer(&root, &home);
        assert!(result.is_ok(), "{result:?}");
        let text = std::fs::read_to_string(pointer_file(&root)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["managedBy"], "ccgui-launcher");
        let app_home = v["appHome"].as_str().unwrap();
        assert_eq!(app_home, dunce::canonicalize(data_dir(&root)).unwrap().to_string_lossy());
    }

    #[test]
    fn test_portable_errors_when_data_dir_unwritable() {
        let home = scratch_root("home");
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        // "Data" 被一个文件占用，create_dir_all(Data) 会失败
        std::fs::write(data_dir(&root), "blocker").unwrap();
        let err = ensure_portable_pointer(&root, &home).unwrap_err();
        assert!(err.contains("Data") || err.contains("create"), "error should mention data dir: {err}");
    }

    #[test]
    fn test_non_portable_removes_managed_pointer() {
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        std::fs::write(pointer_file(&root), r#"{"appHome":"C:\\somewhere","managedBy":"ccgui-launcher"}"#).unwrap();
        clear_managed_pointer(&root).unwrap();
        assert!(!pointer_file(&root).exists(), "managed pointer must be removed");
    }

    #[test]
    fn test_non_portable_keeps_unmanaged_pointer() {
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        std::fs::write(pointer_file(&root), r#"{"appHome":"C:\\somewhere"}"#).unwrap();
        clear_managed_pointer(&root).unwrap();
        assert!(pointer_file(&root).exists(), "unmanaged pointer must be kept");
    }

    #[test]
    fn test_non_portable_noop_when_no_pointer() {
        let root = scratch_root("root");
        clear_managed_pointer(&root).unwrap();
        assert!(!pointer_file(&root).exists());
    }

    #[test]
    fn test_launch_errors_when_program_missing() {
        let root = scratch_root("root");
        let missing = root.join("Program").join("ccgui-next.exe");
        let err = launch_program(&missing, &[]).unwrap_err();
        assert!(err.contains("not found"), "error should mention missing: {err}");
    }
}
```

注意：测试用到 `uuid`，已在 `Cargo.toml` 依赖中（`uuid = { version = "1", features = ["v4"] }`），launcher 直接使用。

- [ ] **步骤 2：运行测试验证失败**

运行：`cargo test --manifest-path src-tauri/Cargo.toml --bin ccgui-launcher`
预期：FAIL，报错 `cannot find function ensure_portable_pointer` 等（函数尚未实现）。

- [ ] **步骤 3：实现 launcher 核心函数**

在 `src-tauri/src/bin/ccgui-launcher/main.rs` 中按上述签名实现全部函数。要点：
- `ensure_portable_pointer` 用 `dunce::canonicalize` 处理 `data_dir`，`serde_json::json!` 构造 payload，`std::fs::write` 写指针文件；重写跳过逻辑：读已有文件解析 `appHome` 字符串，与新 canonical 字符串相等则返回 `Ok(())`。
- `clear_managed_pointer` 用 `serde_json::from_str` 解析，`.and_then` 取 `managedBy` 字符串比对。
- `launch_program` 用 `std::process::Command::new(program).args(args).spawn()`，`program.exists()` 为假时返回含 "not found" 的错误。
- `main` 中 home 解析：`dirs::home_dir().unwrap_or_else(|| root.clone())`。

- [ ] **步骤 4：运行测试验证通过**

运行：`cargo test --manifest-path src-tauri/Cargo.toml --bin ccgui-launcher`
预期：PASS，7 个测试全部通过。

- [ ] **步骤 5：确认主程序构建不受影响**

运行：`cargo build --manifest-path src-tauri/Cargo.toml --bin ccgui-next`
预期：成功，确认新增 bin 未破坏主程序编译。

- [ ] **步骤 6：Commit**

```bash
git add src-tauri/src/bin/ccgui-launcher/main.rs
git commit -m "feat(launcher): 新增便携模式启动器源码与单元测试"
```

---

### 任务 2：CI 便携包构建工作流

**文件：**
- 创建：`.github/workflows/build-portable.yml`

- [ ] **步骤 1：编写工作流文件**

创建 `.github/workflows/build-portable.yml`，`workflow_dispatch` 触发，`windows-latest`，参考 `.github/workflows/build-windows-artifact.yml` 的依赖安装与 NSIS 预取步骤。工作流步骤：
1. checkout、`pnpm/action-setup@v4`（10.29.3）、`actions/setup-node@v4`（node 22，cache pnpm）、`dtolnay/rust-toolchain@stable`、`pnpm install --frozen-lockfile`。
2. `pnpm exec tauri build --no-bundle`，产物在 `src-tauri/target/release/`。
3. 组装便携包到 `release-artifacts/portable/`：
   - `Program\`：复制 `ccgui-next.exe`、`ccgui-computer-use.exe`；复制 `src-tauri/resources/agent-catalogs\` → `Program\agent-catalogs\`；复制 `src-tauri/resources/skills\` → `Program\skills\`。
   - 根目录：复制 `ccgui-launcher.exe` → `ccgui-next.exe`（重命名）；创建空文件 `portable`。
   - 不创建 `Data\`。
4. 用 Compress-Archive 压缩为 `ccgui-portable-<version>-x64.zip`（version 从 `src-tauri/tauri.conf.json` 读取）。
5. `actions/upload-artifact@v4` 上传，`name: portable-x64`，`path: ccgui-portable-*-x64.zip`，`if-no-files-found: error`。
6. （可选，无签名配置时告警）若配置了 Authenticode，对便携包内三个 exe 调 `scripts/windows-sign.ps1` 签名；无配置时打印告警跳过。

- [ ] **步骤 2：校验工作流语法**

运行：`pwsh -NoProfile -Command "[yaml.load((Get-Content .github/workflows/build-portable.yml -Raw))] | Out-Null; 'ok'"`（或等效 YAML 解析检查）
预期：输出 `ok`，无语法错误。

- [ ] **步骤 3：Commit**

```bash
git add .github/workflows/build-portable.yml
git commit -m "ci(portable): 新增 Windows 便携包构建工作流"
```

---

### 任务 3：README 便携版文档

**文件：**
- 修改：`README.zh-CN.md`

- [ ] **步骤 1：添加便携版使用说明**

在 `README.zh-CN.md` 的「下载」或构建章节之后，新增「便携版」小节，内容包括：
- 便携包目录结构（根目录 `ccgui-next.exe` 启动器 + `portable` 标志 + `Program/` 程序 + `Data/` 用户数据）。
- 启用方式：保留 `portable` 标志即激活便携模式，用户数据写入 `Data\`，不写 `~/.ccgui-next`。
- 移除 `portable` 标志即切回默认数据目录 `~/.ccgui-next`。
- 系统依赖：需已安装 WebView2 Runtime（Windows 10/11 自带）。
- 便携包应放在用户主目录之外（安全约束）。
- 构建方式：在 GitHub Actions 手动触发 `Build portable artifact` 工作流。

- [ ] **步骤 2：内容检查**

运行：`git diff README.zh-CN.md`
预期：diff 包含新增的便携版小节，无无关改动。

- [ ] **步骤 3：Commit**

```bash
git add README.zh-CN.md
git commit -m "docs: 新增便携版使用说明"
```

---

## 自检结果

- **规格覆盖度**：launcher 行为（标志检测、指针读写、参数透传、启动）→ 任务 1；CI 打包 → 任务 2；文档 → 任务 3。覆盖规格全部目标与约束。
- **步骤扫描**：每个步骤有明确可检查结果；函数体未照抄（只给签名+要点），测试代码已给出确切断言。
- **类型一致性**：`ensure_portable_pointer(root, home)`、`clear_managed_pointer(root)`、`launch_program(program, args)` 签名前后一致，测试调用与之匹配。
- **审查重点**：5 条均映射到任务 1 的具体测试，无遗漏。
- **比例**：计划长度与规格相当，代码块集中在测试与函数签名，未照抄实现。
