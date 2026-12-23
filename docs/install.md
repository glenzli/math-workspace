# Math Workspace Installation and Project Adaptation

[🌍 English](#en) | [🇨🇳 中文](#zh-cn)

---

<a name="en"></a>

## 🌍 English

### Install the desktop app

Download v0.17.0 or a later standalone app from [GitHub Releases](https://github.com/glenzli/math-workspace/releases) or [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases). The first desktop release supports macOS on Apple Silicon (arm64). Open the installer, move Math Workspace to Applications, then launch it and choose a project folder.

The app bundles the Reader, CLI, Node.js runtime and generic mathematical workflow rules. The first release uses ad-hoc code signing and has yet to be signed with an Apple Developer ID or notarized. Download the installer from the project's official Releases and verify the included SHA-256 checksum. If macOS displays an unknown-developer prompt, see \[Apple's guidance] (https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

- AI conversations use the local Codex CLI (App Server) or Antigravity CLI (AGY) and the corresponding account. You can specify an absolute executable path in the app settings. Manuscript reading does not require an AI runtime.
- Configure Lean only for workspaces with an existing local Lean 4/Lake project.
- PDF builds use local Pandoc and LaTeX when needed. Signing and publication are configured and initiated explicitly by the user.

### Open or initialize a project

Open an existing mathematical project with `.math-workspace/config.json` directly in the app. Manuscripts, configuration, stable identifiers, drafts, reviews and archive records remain in the original project. Markdown files or folders without mathematical configuration can be opened in plain reading mode.

The app uses the configuration in the project root. To create a formal mathematical workspace or run batch operations, use the bundled CLI. Define a thin shell entry pointing to your actual installation:

```bash
APP="/Applications/Math Workspace.app"
math-workspace() {
  "$APP/Contents/MacOS/math-workspace-node" \
    "$APP/Contents/Resources/runtime/out/cli/math-workspace.js" "$@"
}
```

From the target project root, run:

```bash
math-workspace init
math-workspace prepare
math-workspace verify
```

`init` creates or completes configuration, `prepare` refreshes the index, and `verify` checks structural consistency. After editing, use `finish <file-or-dir>` to finalize temporary identifiers and validate the scope. Existing npm/CLI installations can continue serving established automation with the same configuration and file formats. Use an explicit runtime version in everyday workflows.

### Set scanning boundaries

When adapting an existing repository, identify the Markdown files that belong to the formal manuscript. Exclude drafts, private notes, build directories and historical material first:

```json
{
  "language": "zh",
  "scan": {
    "exclude": [".build/**", ".context/**", "draft/**", "notes/private/**"]
  },
  "documents": {
    "collections": [
      { "id": "drafts", "title": "Exploratory drafts", "mode": "draft", "include": ["draft/**"] }
    ]
  }
}
```

Draft collections are available in the dedicated Drafts view. They do not generate formal theorem numbers, dependency nodes or Lean anchors. Stable formal identifiers, document stages, Lean evidence, review decisions and seminar records are stored with the project. Save configuration, run `prepare` and `verify`, and check that the app navigation matches the intended scanning scope.

### Adapt AI to the project

Open the target mathematical repository in an app project conversation. Review its existing `AGENTS.md`, mathematical conventions, build methods and project-specific rules before selecting a model and task. The app uses project-bound mathematical query capabilities, and provides conversation and tool authorization interactions.

For explicit manuscript creation, identifier finalization or publication, use the CLI entry actually supplied by the app. Existing project-specific rules for earlier Codex plugin workflows can stay in the project. The new app and generated workspace guide provide generic rules, while the project maintains its axioms, terminology, writing style and constraints.

New versions of the Codex plugin cease distribution starting with v0.17.0. For historical plugin installations, refer to the [v0.16.0 adaptation guide](https://github.com/glenzli/math-workspace/blob/v0.16.0/docs/install.md). Existing manuscripts and stable identifiers can carry over to the app without conversion.

### Optional Lean alignment

Configure `lean.projects` in `.math-workspace/config.json` only when the manuscript objects are sufficiently stable and the Lean project builds independently. The bundled CLI supports:

```bash
math-workspace lean scan
math-workspace lean verify
math-workspace lean coverage
math-workspace lean build
```

Anchors, builds, actual types, axioms and dependencies provide separate evidence. The app's Lean view supports single-object or batch AI review, different models' review histories and re-review status after material changes.

### Updates and daily checks

Download the new standalone app version. Close the old application before replacing it, then reopen the original project and verify configuration, index, Lean and review status. Use `finish` for regular editing and `verify` as the project-wide gate.

- Plain reading mode lacks formal workspace features: check for `.math-workspace/config.json` in the project root, and use `doctor` and `init` as needed.
- AI models are unavailable: check the configured CLI path, runtime login state and model availability.
- Index differs from source: run `prepare` or `verify`, preserving saved review records.
- Lean evidence is stale: refresh it using the project's existing build methods.

See the [usage guide](usage.md) for mathematical manuscript syntax and CLI commands, including historical plugin operations. See the [standalone release guide](release.md) for desktop builds and publication.

---

<a name="zh-cn"></a>

## 🇨🇳 中文

## 安装桌面 App

从 [GitHub Releases](https://github.com/glenzli/math-workspace/releases) 或 [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases) 下载 v0.17.0 或之后的独立 App。首个桌面发行包适用于 macOS Apple Silicon（arm64）。打开安装盘，将 Math Workspace 放到「应用程序」，再打开 App 并选择项目文件夹。

应用内置 Reader、CLI、Node.js 运行时和通用数学工作规则。首版采用临时代码签名（ad-hoc），尚未完成 Apple Developer ID 签名和公证，请从项目的正式 Releases 获取安装包并核对所附 SHA-256 校验和。若 macOS 提示未知开发者，参阅 [Apple 的安装说明](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac)。

- AI 会话需要本机可执行的 Codex CLI（App Server）或 Antigravity CLI（AGY）及相应账户。应用设置可以指定可执行文件的绝对路径。书稿阅读不要求 AI 运行时。
- Lean 只在工作区已经配置本地 Lean 4/Lake 工程时使用。
- PDF 构建按需使用本机 Pandoc 与 LaTeX；签署和发布也由用户显式配置和启动。

## 打开或初始化项目

已有 `.math-workspace/config.json` 的数学项目直接在 App 打开。原稿、配置、稳定标识、草稿、审阅与归档记录继续留在原项目。没有数学配置的 Markdown 文件或文件夹可进入普通阅读模式。

独立 App 使用项目根目录中的配置。新建正式数学工作区或需要批处理时，可使用内置 CLI。从终端定义一个指向实际安装的薄入口：

```bash
APP="/Applications/Math Workspace.app"
math-workspace() {
  "$APP/Contents/MacOS/math-workspace-node" \
    "$APP/Contents/Resources/runtime/out/cli/math-workspace.js" "$@"
}
```

从目标项目根目录运行：

```bash
math-workspace init
math-workspace prepare
math-workspace verify
```

`init` 创建或补全配置，`prepare` 刷新索引，`verify` 检查结构一致性。编辑完成后用 `finish <file-or-dir>` 固化临时标识并校验。旧 npm/CLI 安装可以继续服务原有自动化，使用同一份项目配置与文件格式。日常工作应明确实际使用的运行时版本。

## 明确扫描边界

接入已有仓库时，先确认哪些 Markdown 属于正式正文。草稿、私人笔记、构建目录和历史材料应先排除：

```json
{
  "language": "zh",
  "scan": {
    "exclude": [".build/**", ".context/**", "draft/**", "notes/private/**"]
  },
  "documents": {
    "collections": [
      { "id": "drafts", "title": "探索稿", "mode": "draft", "include": ["draft/**"] }
    ]
  }
}
```

草稿集合可在独立草稿箱中浏览，不产生正式命题编号、依赖节点和 Lean 锚点。正式对象的稳定标识、文档状态、Lean 证据、审阅决定与研讨记录保存在项目中。保存配置后运行 `prepare` 和 `verify`，再检查 App 左侧目录与预期扫描范围是否一致。

## 让 AI 适配项目

用独立 App 的项目会话打开目标数学仓库。先核对该仓库已有的 `AGENTS.md`、数学约定、构建方式与项目特化规则，再选择模型和任务。应用会使用项目绑定的数学查询能力，并承担会话和工具授权的交互。

明确需要建稿、固化标识或出版时，使用应用所提供的实际 CLI 入口。旧 Codex 插件内的项目规则可继续保存在项目中；通用规则由新应用及工作区生成指南提供，项目侧只维护自己的公理、术语、文风和约束。

旧版 Codex 插件自 v0.17.0 起停止新版本分发。需要维护历史插件安装时，可查阅 [v0.16.0 的接入指南](https://github.com/glenzli/math-workspace/blob/v0.16.0/docs/install.md)。现有项目不需要为迁移到 App 重写原稿或重新生成稳定标识。

## 可选 Lean 对齐

只有在正文对象相对稳定且 Lean 工程可独立构建时，才配置 `.math-workspace/config.json` 中的 `lean.projects`。使用内置 CLI 可以检查：

```bash
math-workspace lean scan
math-workspace lean verify
math-workspace lean coverage
math-workspace lean build
```

锚点、构建、实际类型、公理与依赖分别提供证据。在 App 的 Lean 页面可以发起单项或批量 AI 审阅，查看不同模型的记录和材料变化后的复审状态。

## 更新与日常检查

下载新的独立 App 版本，关闭正在运行的旧版应用后替换安装。重新打开原项目并核对配置、索引、Lean 与审阅状态。日常编辑运行 `finish`，整项目门禁运行 `verify`。

- 普通阅读模式没有正式工作区功能：检查项目根中的 `.math-workspace/config.json`，需要时运行 `doctor` 与 `init`。
- AI 模型不可用：检查设置中的 CLI 路径、运行时登录状态与模型可用性。
- 索引和源码不一致：运行 `prepare` 或 `verify`，保留已经保存的审阅记录。
- Lean 证据过期：按项目已有构建方式刷新证据。

更多数学原稿格式和 CLI 命令见[使用指南](usage.md)，其中保留旧插件的历史操作说明。桌面构建与发布见[独立版发布说明](release.md)。
