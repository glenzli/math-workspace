# Dev Skeleton

## Purpose

- Support long-form mathematical and technical Markdown writing with stable source IDs, generated reader-facing numbering, reference checks, a local enhanced Reader, and publication exports.
- Make AI-assisted editing safer by letting agents draft with temporary markers while deterministic tooling finalizes IDs and verifies generated state.
- Provide a standalone desktop workbench using the shared Reader, CLI and mathematical runtime, with manuscript, draft, Lean, revision, publication, seminar and native multi-runtime conversation views. Project configuration, source and review records stay in the writing project.
- v0.17.0 begins standalone App distribution. The previous Codex marketplace plugin is a legacy compatibility path; its last public release was v0.16.0. The shared CLI remains available for project tooling and automation.

## Non-Goals

- Automatically taking over Markdown previews without an explicit Math Workspace open action.
- Cloud services, remote indexing, telemetry, or hidden state.
- A theorem prover or mathematical correctness checker.
- A persistent AI implementation KB, source index, or call-graph mirror.
- Automatic skill installation, remote skill updates, or target-project policy ownership.

## Source Of Truth

- `packages/core/src/**`: shared formal scanner, numbering, references, lookup, dependency analysis, conservative project-knowledge discovery, and pure common bibliographic metadata normalization.
- `src/cli/**`, `src/reader/**`: primary CLI and localhost Reader implementation. The formal workspace source serves configured projects and their listed pages. A lightweight reading source serves other explicitly selected Markdown files and unconfigured folders.
- `src/manuscript/**`: shared read-only page-creation plans and explicit no-overwrite manuscript creation; the CLI performs source writes, while Reader prepares the native-conversation handoff.
- `src/archive/**`: project-owned academic evidence, immutable snapshots, Sigstore verification, format conversion, and archive publication; Reader and MCP projections use this owner.
- `src/publication/**`: project publication metadata, edition overrides, frozen PDF/public-source/Lean packages, reviewed repository and hosted-release delivery, and manual or Zenodo DOI/version lifecycle. Public files are an explicit subset of private build inputs; each target owns its recovery and verification receipt. Source-archive signatures remain independent.
- `src/lean/**`: deterministic anchors/build facts, explicit elaborated evidence, read-only local Lean language sessions, and atomic per-object human review/audit artifacts. Codex assistance writes only separately bound candidate metadata; human verdicts remain explicit. Source/evidence freshness, candidates and human verdicts are independent; snapshots and decision history stay bounded.
- `src/mcp/reader-app*.ts`：MCP Reader UI 资源、侧边栏与会话入口，以及独立视图的本地传输和生命周期；正文渲染仍由 Reader 负责。
- `src/codex/**`: explicit Codex Desktop file-handler setup and source-location handoff into the Reader.
- `src-tauri/**`, `src/desktop/**`, `src/reader/web/desktop-*.ts`: native Tauri workbench, Rust Codex App Server and AGY ACP connections, local Reader sidecar, runtime configuration and desktop conversation state. Cross-runtime transcripts retain native session IDs and per-runtime context cursors in app data; temporary transcripts stay in memory. Desktop math MCP instances and conversation-history lookup are project-bound. Reader owns mathematical rendering and project operations.
- `src/desktop/seminar.ts`, `src/reader/seminars.ts` and `src/reader/web/desktop-seminar.ts`: project-owned multi-model seminars, with independently opened read-only model sessions, bounded cross-model exchange and durable per-call history.
- `src/lean/lean-ai-review*.ts` and `src/reader/web/desktop-lean-*.ts`: per-object AI review histories with scope fingerprints, bounded evidence batches and independent native review sessions. Human decisions remain in the existing review store.
- `legacy/vscode-extension/**`: frozen historical VS Code implementation, excluded from builds, release artifacts, and product support.
- `tests/math-workspace.test.mjs`: regression coverage for formal syntax, migration, export, graph, and audit behavior.
- `examples/**`: fixtures and sample writing projects used to exercise behavior.
- `docs-src/**/*.vasm.md`: source for maintained public documentation.
- `skills-src/**/*.vasm.md`: source for target-project AI skill outputs.
- `docs-src/fragments/**/*.vasm.md`: shared source fragments used by public docs and skills.
- `README.md`, `docs/usage.md`, `docs/release.md`: generated or reviewed public documentation output.
- `skills/editor.md`: generated executable target-project AI writing rules.
- `skills/integrator.md`: generated VASMC integrative composition guide artifact.
- `package.json`, `tsconfig*.json`, `vite.*.ts`: build and packaging configuration for core, CLI, and Reader.
- Generated outputs under `out/`, `dist/`, and `.math-workspace/` are verification artifacts, not durable development guidance.

## Stable Constraints

- Source Markdown should stay readable to humans and AI; generated numbering must not require broad manual rewrite.
- Formal IDs are stable implementation data; reader-facing numbers are rendered or exported from metadata.
- Definitions and symbols are lookup aids, not theorem-numbering objects.
- Project knowledge analysis may derive context from deliberately named concept/glossary, notation, and summary pages, but must not infer terms or symbol meanings from ordinary prose or rewrite source content.
- The local Reader is explicitly opened, binds only to loopback, and is source read-only. Without `.math-workspace/config.json`, reading mode loads chosen Markdown and local resources without project scans, metadata writes or project operations. Configuration errors require a visible choice before reading-only fallback. Configured workspaces retain formal capabilities. Deliberate local actions may save publication metadata in the project config metadata field, edition profiles, document lifecycle metadata, selected manuscript provenance, academic archive records, and per-object Lean review/evidence/audit artifacts. Lean review saves check record revision and displayed evidence. Positional audit decisions retain exact source identities and explicit stale/recheck history. Passive reads never build or infer semantic equivalence. Live Lean semantics remain independent of saved proof evidence and human verdicts. Academic archive actions preserve source files and original signed bytes. Signature, source completeness, source drift, and proof status are separate facts. Ordinary Markdown preview should stay ordinary elsewhere.
- Codex Desktop integration is user-installed and may change only its clearly delimited block in the user configuration. File-location handoff must remain local, token-protected, and limited to the explicitly selected local Markdown file/folder or prepared project.
- Desktop releases ship the Tauri App, bundled Node sidecar, CLI/Reader runtime, generated AI artifacts and license notices. Release assets for both source remotes must come from the same validated commit and have matching checksums. Legacy plugin and npm builds remain compatibility tooling.
- Built Reader and CLI runtimes should remain dependency-free after bundling.
- Publication reads and builds never reserve, upload, or publish remotely. Explicit provider actions bind the project, work/version, and reviewed artifact; published editions remain immutable and credentials stay in the server process.
- Dependency changes require caution and explicit verification because supply-chain risk matters for editor tooling.
- Entry hints should stay at file or artifact-category level, not function level.
- For no-side-effect VASMC checks, run `npm run content:build -- --dry-run` or the alias `npm run content:build -- --plan`, optionally with `--report-out /tmp/report.yaml`; use `vasmc expand <source> --target-lang <lang>` for single-source import expansion without workspace routing, build-state, or default report writes.
- `vasmc build --out-dir` is not a dry-run substitute: workspace routing still controls matched output paths.

## Domain Assumptions

- Mathematical writing changes structure often; stable references matter more than preserving handwritten numbers.
- AI agents can read the current source for implementation facts. Durable guidance should describe boundaries and review preferences, not current control flow.
- Target projects may already have their own writing instructions; math-workspace rules should be merged into those native instructions instead of layered blindly.

## Entry Hints

- Public usage or target-project integration: start with `docs-src/**/*.vasm.md`, `skills-src/**/*.vasm.md`, generated `README.md` / `docs/*.md`, generated `skills/*.md`, and catalog artifacts under `vasm-catalog/`.
- Writing-rule details: start with `skills-src/editor.vasm.md` and generated `skills/editor.md`.
- CLI or syntax behavior changes: start with `src/cli/math-workspace.ts`, `packages/core/src/formal-core.ts`, and `tests/math-workspace.test.mjs`.
- Reader behavior changes: start with `src/reader/server.ts`, `src/reader/web/**`, `packages/core/src/formal-core.ts`, and the relevant tests or examples.
- Codex file-link routing: start with `src/codex/file-handler.ts`, `src/reader/location-bridge.ts`, `src/reader/server.ts`, and the Reader source-location handling in `src/reader/web/main.ts`.
- Desktop release boundary changes: start with `package.json`, `src-tauri/tauri.conf.json`, `scripts/desktop-runtime.js`, `docs-src/docs/release.vasm.md` and generated `docs/release.md`. Legacy CLI/plugin distribution uses `src/cli/release.ts` and `scripts/publish-release.js`.

## Refresh Triggers

Update this file only when project purpose, non-goals, source-of-truth categories, stable constraints, release boundaries, dependency posture, or common entry hints change. Routine implementation changes should not update it.

## Boundary

This skeleton is orientation only. Verify facts against source, tests, config, generated release artifacts, and maintained public docs.
