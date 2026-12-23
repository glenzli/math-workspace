---
vasm:
  alias: math-workspace-release
  intent: "Document standalone Math Workspace desktop release artifacts, local build and validation, version alignment, and publication to the two source repositories."
  compile:
    format: informational
    targetLangs: ["en", "zh-CN"]
---

# Math Workspace 独立版发布

自 v0.17.0 起，公开产品 release 围绕 Tauri 独立桌面 App。首个发行目标是 macOS Apple Silicon（arm64）。发布物包含 App、内置 Node.js、Reader、CLI、项目 AI 工作规则与相应许可证。历史 Codex plugin 和 npm/CLI 分发流程保留在 v0.16.0 的[发布说明](https://github.com/glenzli/math-workspace/blob/v0.16.0/docs/release.md)中，新的桌面发布不再更新 marketplace。

## 版本与本地依赖

在 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 保持相同的 App 版本。旧 Codex plugin manifest 维持最后发布的版本。

从干净的源码 checkout 准备 Node.js、Rust、macOS Tauri 构建环境以及锁定的依赖。首个独立发布使用 Node.js v24.13.0，内置二进制随版本对应的 Node.js 许可证一同分发。改变所选 Node.js 版本时，更新 `media/licenses/` 中对应的许可声明。

## 本地构建与验收

```bash
npm ci
npm run content:build
npm test
npm run desktop:release:macos
```

`desktop:release:macos` 构建 CLI、Reader 和桌面 sidecar，再构建 macOS App 及 DMG，并校验 App 签名及包内 Node.js 实际执行 JavaScript 的能力。Tauri 产物位于 `src-tauri/target/release/bundle/`。`desktop:package` 仅构建 `.app`，用于本地预览时可运行 `desktop:preview`。

使用独立演示数学项目核对书稿、导航、Lean、研讨与跨运行时交互。确认 App 和内置运行时架构、应用标识、版本、许可证和打包资源一致。检查实际安装盘能否挂载、App 能否启动和打开项目，并生成最终资产的 SHA-256 校验和。正式发行的 App 使用稳定 bundle identifier `com.glenzli.math-workspace.desktop`。

公开 README 和截图来自演示项目，所有用户原稿、AI 账户状态、真实项目数据和开发缓存都留在发行资产之外。首个开发预览采用临时代码签名（ad-hoc），尚未完成 Apple Developer ID 签名与公证，发行说明应明确当前状态。

## 发布到 GitHub 与 GitLab

1. 提交已经验证的源码和截图，确保两边 `main` 指向同一提交。
2. 为该提交创建与版本对应的 Git tag，例如 `v0.17.0`，同步到两个源仓库。
3. 在 GitHub 与 GitLab 创建同版本 Release，附上 macOS arm64 安装盘、SHA-256 校验文件和发行说明。两个平台使用字节一致的安装包。
4. 回读 tag、Release 元数据及资产下载结果，对照本地 SHA-256。

发布链接：[GitHub Releases](https://github.com/glenzli/math-workspace/releases) / [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases)。

历史 `scripts/publish-release.js` 和原来的 `release:*` CLI/plugin 构建、发布入口留作兼容性验证和历史维护用途。独立 App 使用上面的桌面打包与双仓库发布路径。

## 文档与 AI 规则

公开文档与通用数学规则的维护源仍位于 `docs-src/`、`skills-src/`。修改后运行 `npm run content:build`，检查 VASMC 的翻译和审阅报告。App 使用随包的通用规则，目标数学项目只维护自己的配置和原生规则。
