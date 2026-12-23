# Math Workspace Standalone Releases

[🌍 English](#en) | [🇨🇳 中文](#zh-cn)

---

<a name="en"></a>

## 🌍 English

Starting with v0.17.0, public product releases center on the standalone Tauri desktop app. The first distribution target is macOS Apple Silicon (arm64). The release contains the app, bundled Node.js, Reader, CLI, project AI workflow rules and corresponding license notices. Historical Codex plugin and npm/CLI distribution procedures remain in the [v0.16.0 release guide](https://github.com/glenzli/math-workspace/blob/v0.16.0/docs/release.md). New desktop releases no longer update the marketplace.

### Version and local dependencies

Keep the application version aligned in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. The legacy Codex plugin manifest retains its last published version.

Start from a clean source checkout. Prepare Node.js, Rust, the macOS Tauri build environment and locked dependencies. The first standalone release uses Node.js v24.13.0, with the matching Node.js license distributed alongside the bundled binary. Update the corresponding license notice in `media/licenses/` when selecting a different Node.js runtime version.

### Local build and validation

```bash
npm ci
npm run content:build
npm test
npm run desktop:release:macos
```

`desktop:release:macos` builds the CLI, Reader and desktop sidecar, then builds the macOS app and DMG and verifies the app signature and actual JavaScript execution by the bundled Node.js. Tauri artifacts are located in `src-tauri/target/release/bundle/`. `desktop:package` builds the `.app` only, and `desktop:preview` launches a local preview.

Use a separate demonstration mathematical project to check manuscripts, navigation, Lean, seminars and cross-runtime interaction. Verify the application and bundled runtime architecture, identifier, version, licenses and packaged assets. Check that the actual installer mounts, that the app launches and opens a project, and generate SHA-256 checksums for the final release assets. Released applications use the stable bundle identifier `com.glenzli.math-workspace.desktop`.

Public README screenshots use demonstration projects. User manuscripts, AI account state, real project data and development caches stay outside the release assets. The first development preview uses ad-hoc code signing and has yet to be signed with an Apple Developer ID or notarized, and the release notes should state its current status.

### Publish to GitHub and GitLab

1. Commit the verified source and screenshots. Ensure both repositories' `main` branches point to the same commit.
2. Create the matching version tag for that commit, such as `v0.17.0`, and synchronize it to both source repositories.
3. Create a Release of the same version on GitHub and GitLab, attaching the macOS arm64 installer, SHA-256 checksum file and release notes. The installers must be byte-identical on both platforms.
4. Read back the tag, Release metadata and asset downloads, checking them against the local SHA-256 checksum.

Release links: [GitHub Releases](https://github.com/glenzli/math-workspace/releases) / [GitLab Releases](https://gitlab.com/glenzli/math-workspace/-/releases).

The historical `scripts/publish-release.js` and earlier `release:*` CLI/plugin build and publication entrypoints remain for compatibility validation and historical maintenance. The standalone app follows the desktop packaging and dual-repository publication workflow above.

### Documentation and AI rules

Public documentation and generic mathematical rules are maintained in `docs-src/` and `skills-src/`. After making changes, run `npm run content:build` and check the VASMC translation and review reports. The app uses its bundled generic rules, and the target mathematical project maintains its own configuration and native rules.

---

<a name="zh-cn"></a>

## 🇨🇳 中文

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
