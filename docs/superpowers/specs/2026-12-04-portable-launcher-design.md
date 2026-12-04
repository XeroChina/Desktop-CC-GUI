# 便携化（Launcher + Program + Data 布局）设计文档

日期：2026-12-04
状态：待批准

## 意图与背景

基于开源项目 desktop-cc-gui（Tauri 2 桌面客户端，多引擎 AI 编程界面）做定制化改进。第一步目标是**便携化**：让用户拿到一个自包含的文件夹，双击根目录的启动器即可运行，所有用户数据留在文件夹内，不污染用户主目录。

便携包典型部署位置：`D:\Tools\CCGUI\`（非系统盘、用户主目录之外）。

目标目录结构：

```
D:\Tools\CCGUI\                 ← 便携包根目录
├── ccgui-next.exe              ← launcher（启动器，根目录唯一入口）
├── portable                    ← 便携模式标志文件（存在即激活）
└── Program\                    ← 运行程序目录
    ├── ccgui-next.exe          ← 真正的主程序
    ├── ccgui-computer-use.exe  ← 电脑操控辅助程序（主程序会 spawn 它）
    ├── portable-data.json      ← 便携数据指针（launcher 写入，主程序读取）
    ├── agent-catalogs\         ← 内置 agent 目录（Tauri 资源）
    └── skills\                 ← 内置 skills（Tauri 资源）

实际用户数据目录是根目录的 Data\（见「便携数据流」）。
```

## 目标

1. 根目录 `ccgui-next.exe` 作为唯一用户入口，双击即启动。
2. 存在 `portable` 标志文件时，激活便携模式：用户数据（设置、会话库、插件、skills-hub、各引擎 staging 等）全部写入便携包内的 `Data\`，不写 `~/.ccgui-next`。
3. 无 `portable` 标志时，launcher 直接启动主程序，走默认数据目录 `~/.ccgui-next`（非便携，兼容开发与安装版场景）。
4. launcher 透传命令行参数给主程序（支持主程序已有的内部 MCP 模式参数，并为未来用户级参数留好通道）。
5. CI（GitHub Actions）在 Windows 上构建后，自动产出便携包 zip，上传为 release artifact。

## 非目标

- 不改动主程序的业务逻辑、引擎适配、UI。
- 不实现自动更新（便携包的更新由用户重新下载整个包完成；主程序内置 updater 在便携模式下语义复杂，暂不处理，留待后续）。
- 不做安装版（NSIS）与便携版的统一打包——便携包是独立产物，与现有 NSIS 安装器并存。
- 不在 launcher 里实现 GUI 或参数解析 UI——launcher 是极薄的进程启动器。

## 反目标（做了就算失败）

- **绕过 `paths.rs` 的便携 home 安全约束**（便携 home 必须在用户主目录之外）。这是 assetProtocol 的安全设计，便携包部署在 `D:\Tools\CCGUI` 已满足，不得在 launcher 或主程序中放开此约束。
- **让 launcher 依赖 Tauri 或任何 GUI 框架**。launcher 不链接 tauri，只复用项目已有的轻量 crate（`dirs`、`dunce`、`serde_json`，均已在依赖中，不新增），编译快、体积小、跨平台。
- **让主程序直接读根目录的 `portable` 标志**。便携检测必须由 launcher 负责，主程序的 `paths.rs` 机制不变，避免把便携逻辑混入主程序热路径。
- **launcher 阻塞等待主程序退出**。launcher 启动主程序后立即退出，主程序独立运行。

## 约束

1. **现有便携机制**：`src-tauri/src/paths.rs` 的 `read_portable_app_home()` 在主程序启动时读取**主程序 exe 所在目录**的 `portable-data.json`，解析 `appHome`（必须绝对路径、必须在用户主目录之外），据此重定向约 40 个调用方的数据目录。无此文件则回退 `~/.ccgui-next`。**此机制完整复用，不改动。**
2. **资源加载**：`agent_catalog.rs` 与 `creator_skill.rs` 通过 Tauri `app.path().resource_dir()` 加载 `agent-catalogs/` 和 `skills/`。Windows 上 `resource_dir()` 指向 exe 所在目录，因此资源必须与主程序同在 `Program/`。
3. **辅助程序**：主程序通过 `computer_use::HELPER_BIN`（`ccgui-computer-use`）spawn 电脑操控辅助程序，二者须同目录。
4. **主程序参数**：主程序处理 `--mcp-lazy -- <cmd…>`、`--memory-mcp --bot-id <id>`、computer-use 转发等参数（引擎 CLI spawn 时使用）。launcher 透传所有参数即可覆盖。
5. **Cargo 多 bin**：`src-tauri/Cargo.toml` 已有 `ccgui-next`（主程序）和 `ccgui-computer-use`（辅助程序）两个 bin target。Cargo 不允许两个 bin 同名，故 launcher 源码 bin 名用 `ccgui-launcher`，CI 打包时重命名为 `ccgui-next.exe` 放到根目录。
6. **AGENTS.md 安全规则**：不新增隐藏窗口的外部进程调用、不枚举凭据、便携包位置在主目录之外。launcher 用 Rust `std::process::Command` 启动主程序，不涉及上述违规。
7. **WebView2 系统依赖**：主程序是 Tauri 2 应用，Windows 上依赖 WebView2 Runtime。便携包**不携带** WebView2，假定目标机器已安装（Windows 10/11 自带，绝大多数现代机器满足）。若目标机器未安装 WebView2，主程序无法启动——这是系统级依赖，不在本便携化范围内解决。文档与 README 需注明此依赖。
8. **home 校验一致性**：launcher 在便携模式下校验 `data_dir` **不在用户主目录内**，须与 `paths.rs` 的 `home_dir()`（生产环境走 `dirs::home_dir()`）语义完全一致，否则会出现 launcher 写入指针文件、主程序却因路径判定分歧而忽略该文件、静默回退 `~/.ccgui-next` 的失败。为此 launcher 复用项目已有的 `dirs` crate 解析 home。

## 实现方案

### 方案选择

采用**方案 A：独立轻量 Rust launcher + 复用现有便携机制**。

考虑过的方案：

- **方案 B（改 paths.rs 让主程序直接识别 portable 标志）**：不满足「程序归拢到 Program + 根目录 launcher」的结构要求，且把便携检测混入主程序热路径。排除。
- **方案 C（批处理/脚本 launcher）**：用户明确要求 `ccgui-next.exe`，排除。

方案 A 的理由：主程序零改动，便携逻辑集中在 launcher，跨平台一致，复用项目已验证的 `portable-data.json` 机制。

### launcher 设计

**源码位置**：`src-tauri/src/bin/ccgui-launcher/main.rs`，新增第三个 bin target。

**依赖**：`std` + 项目已有的 `dirs`、`dunce`、`serde_json`（均已在 `src-tauri/Cargo.toml` 的 `[dependencies]` 中，launcher 复用、不新增任何 crate、不链接 tauri）。使用 `dirs::home_dir()` 而非读环境变量，保证与 `paths.rs` 生产环境的 home 解析完全一致（见约束 8）。`dunce::canonicalize` 规范路径。`serde_json` 用于序列化指针文件。

**行为**（按顺序）：

1. 解析自身所在目录 `root`（`std::env::current_exe()` 的 parent）。这是便携包根目录。
2. 计算主程序路径：`root.join("Program").join("ccgui-next.exe")`（Windows）/ `ccgui-next`（macOS、Linux）。
3. 检测根目录是否存在 `portable` 标志文件（`root.join("portable")`）：
   - **存在**（便携模式）：
     a. 计算数据目录 `data_dir = root.join("Data")`，创建（`create_dir_all`，如不存在）。
     b. 校验 `data_dir` 不在用户主目录下（用 `dirs::home_dir()` 比对，与 `paths.rs` 一致）。若在主目录下，向 stderr 报错并退出——保持安全约束，双保险。
     c. 用 `dunce::canonicalize` 规范 `data_dir` 路径，写入 `Program\portable-data.json`，内容为 `{"appHome": "<data_dir 绝对路径>", "managedBy": "ccgui-launcher"}`。`managedBy` 标记该指针文件由 launcher 写入，供非便携分支识别清理。
     d. 若 `Program\portable-data.json` 已存在且 `appHome` 与当前 `data_dir` 一致，跳过重写（避免无谓 IO）。
   - **不存在**（非便携模式）：
     a. 删除 `Program\portable-data.json` **仅当**它含 `managedBy: "ccgui-launcher"` 标记。用户手动放置的无标记指针文件不动——避免误删用户有意配置的便携指针。
     b. 完成清理后，不写入任何文件，主程序启动后走默认 `~/.ccgui-next`。
4. 启动主程序：`std::process::Command::new(main_exe).args(std::env::args().skip(1)).spawn()`。
   - 透传 launcher 收到的所有参数（skip 自身 exe 路径）。
   - `spawn()`（非 `status()`）——不等待，launcher 立即退出，主程序独立运行。
5. 启动失败处理：若主程序 exe 不存在或 spawn 报错，launcher 向 stderr 输出明确错误（含期望路径），以非零码退出。不做重试或 GUI 弹窗。

**参数透传的意义**：主程序当前有内部 MCP 模式参数（`--mcp-lazy`、`--memory-mcp` 等），由引擎 CLI 直接 spawn 主程序时使用，不经过 launcher。但透传保证：(a) launcher 不会吞掉任何用户在命令行传入的参数；(b) 未来主程序若支持用户级命令行参数（如 `ccgui-next.exe --project <path>` 直接打开某项目），launcher 天然支持。

**launcher 同名处理**：源码 bin 名 `ccgui-launcher`，产物 `ccgui-launcher.exe`。CI 打包时复制到根目录并重命名为 `ccgui-next.exe`。主程序的 `ccgui-next.exe` 放入 `Program/`。两者文件名相同、内容不同、目录不同，互不冲突。

**launcher 的 Windows 子系统**：launcher 作为用户双击的入口，**不**设 `windows_subsystem = "windows"`（即保留控制台窗口）。理由：便携场景下用户可能想看 launcher 的 stderr 报错；且 launcher 瞬间退出，控制台一闪而过无影响。若后续要去掉控制台，可改为 `windows_subsystem = "windows"` 并用弹窗报错——留待用户反馈决定，当前保留控制台便于排障。

### 便携数据流

```
用户双击根目录 ccgui-next.exe (launcher)
        │
        ▼
launcher 检测 portable 标志
        │
        ├── 存在 → 写 Program\portable-data.json = {"appHome": "<root>\Data", "managedBy": "ccgui-launcher"}
        │          → 启动 Program\ccgui-next.exe
        │
        └── 不存在 → 删除 Program\portable-data.json（仅当带 managedBy 标记）
                         → 启动 Program\ccgui-next.exe
                         │
                         ▼
                  主程序 paths.rs 读 Program\portable-data.json
                         │
                         ├── 读到 → app_home() = <root>\Data
                         │         （app.db / settings.json / plugins/ / skills-hub/ / 各引擎 staging 全在此）
                         │
                         └── 未读到 → app_home() = ~/.ccgui-next（非便携）
```

`Data\` 目录内容由主程序在首次运行时自行创建（`paths::ensure_dirs()` 已实现 `create_dir_all` + 目录权限收紧）。launcher 只负责创建 `Data\` 本身和写入指针文件。

### CI 打包设计

新增 GitHub Actions 工作流 `.github/workflows/build-portable.yml`（`workflow_dispatch` 触发，与现有 `build-windows-artifact.yml` 风格一致），或扩展现有工作流。推荐独立工作流，职责清晰。

**步骤**（`windows-latest`）：

1. checkout、setup pnpm/Node/Rust、`pnpm install --frozen-lockfile`（与现有 Windows 构建一致）。
2. 前端构建 + Rust 编译：`pnpm exec tauri build --no-bundle`。产物在 `src-tauri/target/release/`：`ccgui-next.exe`、`ccgui-computer-use.exe`、`ccgui-launcher.exe`。
3. 组装便携包目录（在 runner 临时目录或 `release-artifacts/portable/`）：
   - `Program\`：复制 `ccgui-next.exe`、`ccgui-computer-use.exe`；复制 `src-tauri/resources/agent-catalogs\` → `Program\agent-catalogs\`；复制 `src-tauri/resources/skills\` → `Program\skills\`。
   - 根目录：复制 `ccgui-launcher.exe` → `ccgui-next.exe`（重命名）；创建空文件 `portable`。
   - **不**预先创建 `Data\`（由 launcher/主程序首次运行时创建，保持包干净）。
4. 压缩为 zip：`ccgui-portable-<version>-x64.zip`。
5. `actions/upload-artifact` 上传。如需随 release 发布，在 `release.yml` 的 `release` job 里追加下载此 artifact 并加入 `gh release create` 的 assets（可选，第一版可只上传 artifact，不进 release）。

**签名**：与现有 Windows 构建一致，若配置了 Authenticode 签名，launcher exe 也需签名。`tauri build --no-bundle` 默认不签名额外 bin；CI 中调用 `scripts/windows-sign.ps1` 对便携包内的三个 exe 逐一签名（复用现有脚本，它接受 exe 路径参数）。无签名配置时跳过并告警，与 release.yml 行为一致。

**版本号**：从 `src-tauri/tauri.conf.json` 读取，与现有工作流一致。

### 对现有代码的改动清单

1. **新增** `src-tauri/src/bin/ccgui-launcher/main.rs`：launcher 源码。
2. **修改** `src-tauri/Cargo.toml`：新增 `[[bin]]` 段，`name = "ccgui-launcher"`，`path = "src/bin/ccgui-launcher/main.rs"`。`[dependencies]` 不新增任何 crate（launcher 复用已有的 `dirs`、`dunce`、`serde_json`，见 launcher 设计）。确认 `default-run` 仍为 `ccgui-next`（不变）。
3. **新增** `.github/workflows/build-portable.yml`：便携包 CI 工作流。
4. **可能修改** `release.yml`：在 `release` job 的 assets 列表追加便携包 zip（第一版可选，由用户决定是否纳入 release 流程）。
5. **文档**：更新 `README.zh-CN.md` 增加便携版使用说明（目录结构、如何启用、数据存放位置）。

**不改动**：`src-tauri/src/paths.rs`、主程序源码、`tauri.conf.json`、现有 NSIS 构建流程。

## 留给建造者决定的部分

以下为实现时可自行定夺的细节，不改变本设计的意图：

1. **launcher 报错方式**：当前设计为 stderr + 非零退出码。若实现时觉得双击场景下用户看不到 stderr，可改为 Windows 下弹 `MessageBoxW` 提示（用 `std::os::windows::raw::...` 或轻量 FFI），但**不得**为此引入隐藏窗口的外部进程调用（遵守 AGENTS.md）。优先用 stderr，简单且跨平台。
2. **`portable` 标志文件内容**：设计为「存在即激活」，不解析内容。实现时若想支持可选的 `appHome` 覆盖（写在 `portable` 文件里），可加，但默认行为不变。第一版不做，保持简单。
3. **CI 便携包是否进 release assets**：第一版先只上传 artifact，不进 `gh release create`。用户确认后可扩展。
4. **launcher 在 macOS/Linux 的命名**：源码统一叫 `ccgui-launcher`，产物在 macOS/Linux 下为 `ccgui-launcher`（无扩展名），CI 重命名为 `ccgui-next`。第一版 CI 仅做 Windows 便携包，macOS/Linux 的 launcher 实现可后续按需补。
5. **`Program\` 目录名大小写**：Windows 不敏感，用 `Program`。实现时保持一致。

## 验证方式

1. **本地构建**：`pnpm exec tauri build --no-bundle` 编译三个 exe，确认 `ccgui-launcher.exe` 产出。
2. **便携模式功能验证**：
   - 组装便携包目录，双击根目录 `ccgui-next.exe`（launcher）。
   - 确认主程序窗口出现，`Data\` 目录下生成 `app.db`、`settings.json` 等（首次启动）。
   - 在设置里改一项，重启后确认改动仍在 `Data\`。
   - 确认 `~/.ccgui-next` **未**被写入（便携模式下）。
3. **非便携模式验证**：
   - 场景一：便携模式下启动过一次（`Program\portable-data.json` 已由 launcher 写入、带 `managedBy` 标记），移除根目录 `portable` 标志后启动 launcher，确认 launcher 删除该指针文件，主程序走 `~/.ccgui-next`。
   - 场景二：手动放置一个无 `managedBy` 标记的 `Program\portable-data.json`，移除 `portable` 标志后启动 launcher，确认 launcher **不**删除该指针、主程序仍走便携模式（不误删用户有意配置的指针）。
4. **参数透传验证**：`ccgui-next.exe --memory-mcp --bot-id test` 经 launcher 启动，确认主程序按 MCP 模式运行（而非正常 GUI）。
5. **安全约束验证**：将便携包临时放到用户主目录内（如 `C:\Users\<user>\ccgui-test`），启动 launcher，确认 launcher 拒绝写入 `portable-data.json`（appHome 在主目录下）并报错退出。
6. **CI 验证**：推送后在 Actions 手动触发 `build-portable`，确认 zip 产出且三个 exe 结构正确。
7. **cargo test**：`cargo test --manifest-path src-tauri/Cargo.toml`（launcher 若加单元测试，如路径解析逻辑，一并跑）。
