# Math Workspace

![Math Workspace：独立数学写作与研究工作台](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/banner.jpg)

[中文](#zh-cn) | [English](#en)

---

<a id="zh-cn"></a>

## 中文

Math Workspace 是面向长篇数学书稿的本地研究工作台。书稿、定理、证明、Lean 声明、修订记录和出版版次构成工作空间，AI 会话围绕这些数学对象展开。

独立桌面版基于 Tauri，复用原有 Math Workspace 数学核心与 Reader，并把书稿、草稿箱、Lean、修订、版本与出版、研讨会放在同一个应用里。

### 下载与开始使用

**v0.17.0 是第一版独立桌面应用。** 当前发布 macOS Apple Silicon（arm64）开发预览。

- [GitHub Releases](https://github.com/glenzli/math-workspace/releases/tag/v0.17.0)
- [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases/v0.17.0)

下载安装包，将 Math Workspace 放入「应用程序」，打开现有数学项目或 Markdown 文件。应用包含本地 Reader、CLI 和运行所需的 Node.js，无需依赖 Codex 插件。AI 功能使用本机已安装和登录的 Codex CLI（App Server）或 Antigravity CLI（AGY），可在应用设置中指定运行时路径。没有 AI 运行时也可以阅读书稿与使用本地数学工具。

第一版使用临时代码签名（ad-hoc），尚未完成 Apple Developer ID 签名和公证。更多安装说明、项目接入及内置 CLI 用法见[安装与项目适配指南](docs/install.md)。

自 v0.17.0 起，独立 App 成为后续维护和分发的产品形态。原 Codex 插件以 v0.16.0 为最后公开版本，进入退役阶段。既有 npm/CLI 可继续用于原有自动化流程，独立 App 也内置同一数学核心与 CLI。已有项目可以直接使用独立 App 继续读取原有 Markdown、`.math-workspace` 配置与审阅记录，不需要迁移正文格式。

### 数学写作与阅读

- 导航书卷、章节和草稿箱，查阅定义与符号，通过稳定标识跨页跳转。
- 渲染 Markdown、LaTeX 数学公式、习题与解答、Mermaid 图以及项目内交互图。数学公式保留源码、编号和引用关系。
- 管理初稿、修订中、稳定稿及里程碑，发现断裂引用、依赖结构和符号作用域问题。
- 在 Git 项目中按固定基准审阅变更，在原稿上下文里查看陈述、证明、段落的新增与删除。可记录探索稿的来源与例证，回到对应正式对象。

原稿保存在本地 Markdown 文件中。界面支持中文、英文与黑灰色主题，数学和 Lean 的语法高亮保留其语义配色。

### 围绕项目的 AI 会话

每个项目可有多个会话标签与分类，支持独立项目窗口。可在正文选择原始 Markdown 或 LaTeX，连同所在位置加入当前会话，也可开启拥有独立模型选择的临时讨论。

模型选择器接入 Codex App Server 与 AGY，在运行时支持时显示模型、推理强度、额度及会话消耗。切换运行时可以继续同一逻辑会话，使用已有原生会话历史和受限的增量上下文衔接。

AI 通过项目内的工作流程编辑文件，原稿和项目记录位于项目目录。授权、工具与模型可用性取决于本机配置的运行时和账户。

### Lean 对照与 AI 审阅

![独立工作台中的正文、Lean 声明及 AI 审阅历史](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-lean-review.jpg)

Lean 是独立工作页面，可按对象与章节阅读正文和关联证明，查看完整 Lean 源码、类型、依赖、公理和构建证据。源码支持语法高亮、搜索、折叠及差异检查。

- 一键审阅、批量审阅和增量复审，使用受限的对象级证据与变化材料。
- 对象整体审阅状态与各模型结果同时展示。每次审阅记录模型、时间、审阅范围与材料指纹；材料变化后提示复审，保留历史。
- 机器验证、模型审阅与人工判断分别保留。真实 Lean 构建和语义查询使用项目已有的本地工具链与依赖。

### 多模型数学研讨

![GPT 与 Gemini 对数学问题独立分析并讨论](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-seminar.jpg)

在正文选中内容或直接提出数学想法，选择两个不同模型家族开展研讨。主模型和讨论模型先独立分析，主模型根据分歧决定继续质询或形成结论。可设置调用上限，查看每轮发言和累计消耗，随时介入或 @ 某个参与者。较慢模型的返回与后续调度可以异步衔接。

研讨适合构造反例、检查假设、比较证明思路等需要不同认知视角的问题。每场研讨的独立分析、讨论过程和结论保存在对应项目中。

### 版本记录与出版

可对原稿做学术留档及签名核验，管理作品和分卷的版本关系。在 PDF 出版页面按卷、章选择本次收录范围，使用原稿的统一编号和引用，构建封面、前后文、目录及正文。

PDF 构建依赖本机 Pandoc 与 LaTeX 引擎，Lean 功能需要项目已有的 Lean 工具链。Cosign / Sigstore 签署、Zenodo DOI 及发布操作需要用户显式发起并完成对应认证。

### 数学原稿格式

书稿以普通 Markdown 为基础，对需要稳定引用的对象使用临时标识，例如：

```markdown
# #tmp-1 自然数加法

定理 #tmp-2（右零元）：对每个自然数 $n$，都有 $n+0=n$。

证明：由自然数加法在第二个参数上的递归定义可得。
证毕。

由 @tmp-2，可以消去加法右边的零。
```

内置 CLI 的 `finish` 固化临时标识并校验，`verify` 检查整个项目的结构一致性。定义、符号和命题各自保留适当的标记与定位。完整语法、章节组织、Lean 契约及出版配置见[CLI 与使用指南](docs/usage.md)，其中保留历史插件操作供旧版用户参考。

以上界面截图均使用独立演示数学项目，展示已有演示审阅、研讨记录和会话回放。数学正确性和正文与 Lean 的语义对应仍需结合具体证据审阅。

### 从源码构建

准备 Node.js、Rust 和当前平台的 Tauri 构建环境。

```bash
git clone https://github.com/glenzli/math-workspace.git
cd math-workspace
npm ci
npm run desktop:preview
```

构建桌面 `.app` 使用 `npm run desktop:package`，macOS 安装盘使用 `npm run desktop:release:macos`，完整回归使用 `npm test`。当前公开安装包的内置 Node.js 版本为 v24.13.0。文档从 `docs-src/**/*.vasm.md` 维护，运行 `npm run content:build` 生成。

- [安装与项目适配](docs/install.md)
- [使用指南](docs/usage.md)
- [独立版发布说明](docs/release.md)
- [GitHub 主仓库](https://github.com/glenzli/math-workspace)
- [GitLab 镜像](https://gitlab.com/glenzli/math-workspace)

MIT License。

[English](#en)

---

<a id="en"></a>

## English

Math Workspace is a local research workbench for long mathematical manuscripts. Manuscripts, theorems, proofs, Lean declarations, revision records and publication editions form the workspace, with AI conversations organized around these mathematical objects.

The standalone desktop app is built with Tauri. It reuses the Math Workspace mathematical core and Reader in one application with dedicated views for manuscripts, drafts, Lean, revisions, publication and seminars.

### Download and get started

**v0.17.0 is the first standalone desktop release.** This development preview is available for macOS on Apple Silicon (arm64).

- [GitHub Releases](https://github.com/glenzli/math-workspace/releases/tag/v0.17.0)
- [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases/v0.17.0)

Download the installer, move Math Workspace to Applications, and open an existing mathematical project or Markdown file. The application bundles the local Reader, CLI and Node.js runtime. AI features connect to your locally installed and authenticated Codex CLI (App Server) or Antigravity CLI (AGY). Runtime executable paths can be selected in the app settings. Manuscript reading and local mathematical tools work without an AI runtime.

The first release uses ad-hoc code signing and has yet to be signed with an Apple Developer ID or notarized. See the [installation and project adaptation guide](docs/install.md) for setup, project integration and bundled CLI usage.

Starting with v0.17.0, the standalone app is the maintained product and distribution channel. The Codex plugin enters retirement with v0.16.0 as its last public release. Existing npm/CLI installations can continue to serve existing automation, and the app bundles the same mathematical core and CLI. Existing projects can open their Markdown files, `.math-workspace` configuration and review records directly in the app, without migrating the source format.

### Mathematical writing and reading

- Navigate books, volumes, chapters and drafts. Look up definitions and symbols, and follow stable identifiers across pages.
- Render Markdown, LaTeX formulas, exercises and solutions, Mermaid diagrams, and project-local interactive figures. Mathematical formulas retain their source, numbering and references.
- Manage draft, revising and stable manuscript stages and milestones. Find broken references, dependency structures and symbol-scope issues.
- Review changes in Git projects against a fixed base, and inspect additions and deletions to statements, proofs and passages in their original context. Record sources and examples from exploratory drafts and navigate to the relevant formal object.

Manuscripts remain local Markdown files. The app supports Chinese and English interfaces and grayscale themes, preserving the semantic colors used for mathematical and Lean syntax highlighting.

### Project-centered AI conversations

Each project supports multiple conversation tabs and categories, with independent project windows. Select original Markdown or LaTeX in the manuscript and add the excerpt and its location to a conversation, or start a temporary discussion with an independent model preference.

The model picker connects to Codex App Server and AGY, displaying available models, reasoning effort, quotas and conversation usage when supported by the runtime. Switch runtimes within a logical conversation, using retained native session history and bounded incremental context to continue the discussion.

AI edits files through the project's workflow. Manuscripts and project records stay in the project directory. Authorization, tools and model availability depend on the runtime and account configured locally.

### Lean comparison and AI review

![Manuscript, Lean declarations and AI review history in the standalone workbench](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-lean-review.jpg)

Lean has a dedicated workspace for reading objects and chapters alongside associated proofs, full Lean source, types, dependencies, axioms and build evidence. The source view supports syntax highlighting, search, folding and difference inspection.

- One-click reviews, batch reviews and incremental re-reviews use bounded object-level evidence and changed material.
- The overall object review status appears alongside the results from individual models. Each review records the model, time, scope and material fingerprints. Changes flag objects for re-review and preserve the history.
- Machine verification, model reviews and human judgments are kept separately. Actual Lean builds and semantic queries use the project's existing local toolchain and dependencies.

### Multi-model mathematical seminars

![GPT and Gemini independently analyze and discuss a mathematical question](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-seminar.jpg)

Select a passage or raise a mathematical idea directly, then choose two different model families for a seminar. The lead and peer models analyze independently first. The lead model decides whether to continue questioning differences or reach a conclusion. Set a call limit, inspect each contribution and cumulative usage, and intervene or mention a participant at any time. Slower model responses and subsequent scheduling can proceed asynchronously.

Seminars are suited to constructing counterexamples, checking assumptions and comparing proof strategies where different perspectives are valuable. Independent analyses, the discussion and the conclusion are saved with the corresponding project.

### Version history and publication

Archive original manuscripts and verify signatures, managing the version relationships between works and volumes. In the PDF publication view, select volumes and chapters for an edition, use the original manuscript's numbering and references, and build the cover, front matter, back matter, contents and chapters.

PDF builds use local Pandoc and a LaTeX engine. Lean features need the project's existing Lean toolchain. Cosign / Sigstore signing, Zenodo DOI and publication operations are initiated explicitly and require the corresponding authentication.

### Mathematical manuscript format

Manuscripts use ordinary Markdown, with temporary identifiers for objects that need stable references, for example:

```markdown
# #tmp-1 Natural-number addition

Theorem #tmp-2 (right zero): For every $n\in\mathbb{N}$, we have $n+0=n$.

Proof: This follows from the recursive definition of addition in the second argument.
QED.

By @tmp-2, we can eliminate the zero on the right of addition.
```

The bundled CLI's `finish` finalizes temporary identifiers and validates the selected scope. `verify` checks project-wide structural consistency. Definitions, symbols and theorems retain appropriate markers and locations. The [CLI and usage guide](docs/usage.md) covers the syntax, chapter structure, Lean contracts and publication configuration, including historical plugin instructions for users of older versions.

All screenshots show a separate demonstration mathematics project with existing demonstration review and seminar records and replayed conversation content. Mathematical correctness and the semantic correspondence between the manuscript and Lean still require review of the specific evidence.

### Build from source

Set up Node.js, Rust and the Tauri build environment for your platform.

```bash
git clone https://github.com/glenzli/math-workspace.git
cd math-workspace
npm ci
npm run desktop:preview
```

Use `npm run desktop:package` to build the desktop `.app`, `npm run desktop:release:macos` for the macOS installer, and `npm test` for the complete regression suite. The current published installer bundles Node.js v24.13.0. Documentation is maintained in `docs-src/**/*.vasm.md` and generated with `npm run content:build`.

- [Installation and project adaptation](docs/install.md)
- [Usage guide](docs/usage.md)
- [Standalone release guide](docs/release.md)
- [GitHub repository](https://github.com/glenzli/math-workspace)
- [GitLab mirror](https://gitlab.com/glenzli/math-workspace)

MIT License.

[中文](#zh-cn)
