---
vasm:
  alias: math-workspace-readme
  intent: "Introduce the standalone Math Workspace desktop app through mathematical manuscripts, native AI collaboration, Lean review, multi-model seminars, revision review and publication."
  compile:
    format: informational
    targetLangs: ["zh-CN", "en"]
---

# Math Workspace

![Math Workspace：独立数学写作与研究工作台](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/banner.jpg)

Math Workspace 是面向长篇数学书稿的本地研究工作台。书稿、定理、证明、Lean 声明、修订记录和出版版次构成工作空间，AI 会话围绕这些数学对象展开。

独立桌面版基于 Tauri，复用原有 Math Workspace 数学核心与 Reader，并把书稿、草稿箱、Lean、修订、版本与出版、研讨会放在同一个应用里。

## 下载与开始使用

**v0.17.0 是第一版独立桌面应用。** 当前发布 macOS Apple Silicon（arm64）开发预览。

- [GitHub Releases](https://github.com/glenzli/math-workspace/releases/tag/v0.17.0)
- [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases/v0.17.0)

下载安装包，将 Math Workspace 放入「应用程序」，打开现有数学项目或 Markdown 文件。应用包含本地 Reader、CLI 和运行所需的 Node.js，无需依赖 Codex 插件。AI 功能使用本机已安装和登录的 Codex CLI（App Server）或 Antigravity CLI（AGY），可在应用设置中指定运行时路径。没有 AI 运行时也可以阅读书稿与使用本地数学工具。

第一版使用临时代码签名（ad-hoc），尚未完成 Apple Developer ID 签名和公证。更多安装说明、项目接入及内置 CLI 用法见[安装与项目适配指南](docs/install.md)。

自 v0.17.0 起，独立 App 成为后续维护和分发的产品形态。原 Codex 插件以 v0.16.0 为最后公开版本，进入退役阶段。既有 npm/CLI 可继续用于原有自动化流程，独立 App 也内置同一数学核心与 CLI。已有项目可以直接使用独立 App 继续读取原有 Markdown、`.math-workspace` 配置与审阅记录，不需要迁移正文格式。

## 数学写作与阅读

- 导航书卷、章节和草稿箱，查阅定义与符号，通过稳定标识跨页跳转。
- 渲染 Markdown、LaTeX 数学公式、习题与解答、Mermaid 图以及项目内交互图。数学公式保留源码、编号和引用关系。
- 管理初稿、修订中、稳定稿及里程碑，发现断裂引用、依赖结构和符号作用域问题。
- 在 Git 项目中按固定基准审阅变更，在原稿上下文里查看陈述、证明、段落的新增与删除。可记录探索稿的来源与例证，回到对应正式对象。

原稿保存在本地 Markdown 文件中。界面支持中文、英文与黑灰色主题，数学和 Lean 的语法高亮保留其语义配色。

## 围绕项目的 AI 会话

每个项目可有多个会话标签与分类，支持独立项目窗口。可在正文选择原始 Markdown 或 LaTeX，连同所在位置加入当前会话，也可开启拥有独立模型选择的临时讨论。

模型选择器接入 Codex App Server 与 AGY，在运行时支持时显示模型、推理强度、额度及会话消耗。切换运行时可以继续同一逻辑会话，使用已有原生会话历史和受限的增量上下文衔接。

AI 通过项目内的工作流程编辑文件，原稿和项目记录位于项目目录。授权、工具与模型可用性取决于本机配置的运行时和账户。

## Lean 对照与 AI 审阅

![独立工作台中的正文、Lean 声明及 AI 审阅历史](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-lean-review.jpg)

Lean 是独立工作页面，可按对象与章节阅读正文和关联证明，查看完整 Lean 源码、类型、依赖、公理和构建证据。源码支持语法高亮、搜索、折叠及差异检查。

- 一键审阅、批量审阅和增量复审，使用受限的对象级证据与变化材料。
- 对象整体审阅状态与各模型结果同时展示。每次审阅记录模型、时间、审阅范围与材料指纹；材料变化后提示复审，保留历史。
- 机器验证、模型审阅与人工判断分别保留。真实 Lean 构建和语义查询使用项目已有的本地工具链与依赖。

## 多模型数学研讨

![GPT 与 Gemini 对数学问题独立分析并讨论](https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/desktop-seminar.jpg)

在正文选中内容或直接提出数学想法，选择两个不同模型家族开展研讨。主模型和讨论模型先独立分析，主模型根据分歧决定继续质询或形成结论。可设置调用上限，查看每轮发言和累计消耗，随时介入或 @ 某个参与者。较慢模型的返回与后续调度可以异步衔接。

研讨适合构造反例、检查假设、比较证明思路等需要不同认知视角的问题。每场研讨的独立分析、讨论过程和结论保存在对应项目中。

## 版本记录与出版

可对原稿做学术留档及签名核验，管理作品和分卷的版本关系。在 PDF 出版页面按卷、章选择本次收录范围，使用原稿的统一编号和引用，构建封面、前后文、目录及正文。

PDF 构建依赖本机 Pandoc 与 LaTeX 引擎，Lean 功能需要项目已有的 Lean 工具链。Cosign / Sigstore 签署、Zenodo DOI 及发布操作需要用户显式发起并完成对应认证。

## 数学原稿格式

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

## 从源码构建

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
