import { readerPreferences } from './reader-preferences';
import { readerLabel, readerText, readerAttribute, refreshReaderLabels, readerWords } from './reader-ui-labels';
import { revealExerciseTarget } from './reader-exercises';
import './styles.css';
import { readerFetch, readerEvents, isReaderEmbedded } from './reader-route';
import { initializeReaderHost, isReaderPageRestored, expandReader, openReaderLink, readerExpansionTarget, subscribeReaderHostContext, subscribeReaderLaunch, readerHistory, readerSearch, canReferenceReaderInConversation, referenceReaderInConversation, type ReaderEvents, type ReaderLaunchEvent } from './reader-host';
import { readerReference, readerReferenceMarkdown } from './reader-references';
import { mountReaderAssets } from './reader-assets';
import { readerAnchorPrefix } from './reader-markdown-html';
import { mountReaderEmbeddedView, readerViewStateChanged } from './reader-embed';
import { mountReaderFigures } from './reader-figures';
import { mountReaderMermaid } from './reader-mermaid';
import { mountReaderFormulaLayout, type ReaderFormulaLayout } from './reader-formula-layout';
import { ReaderArchive } from './reader-archive';
import { ReaderPublication } from './reader-publication';
import { ReaderCreatePage } from './reader-create-page';
import { ReaderSearch } from './reader-search';
import { ReaderPlainNavigation } from './reader-plain-navigation';
import { ReaderSourceBadge } from './reader-source-context';
import { ReaderChangeNavigation } from './reader-change-navigation';
import {
    createFormalRenderer,
    createReadingRenderer,
    renderReadingDocument,
    bindFormalInterfaceLabels,
    updateFormalLeanMarkers,
    renderFormalDocument,
    renderFormalInline,
    renderReaderFormula,
    renderFormalMarkdown,
    type ReaderDependencyMarker,
    type ReaderFormula,
    type ReaderPageIntegration,
    type ReaderLabel,
    type ReaderPage
} from './formal-renderer';
import {
    ReaderSourceActions,
    type ReaderDefinitionMatch
} from './source-actions';
import { ReaderRecallPopover } from './recall-popover';
import { ReaderDependencyPopover } from './reader-dependency-popover';
import { ReaderLeanPopover, type ReaderLeanAnchorPayload } from './reader-lean-popover';
import { leanAssistanceUpdatePaths, ReaderLeanReview } from './reader-lean-review';
import { readerIcon, readerIconAction, replaceReaderButtonIcon, type ReaderIconName } from './reader-icons';
import { ReaderToolbarPanel } from './reader-toolbar-panel';
import { ReaderToolbarMenu } from './reader-toolbar-menu';
import { ReaderUncommittedChanges } from './reader-uncommitted';
import { ReaderRevisionReviewPanel } from './reader-revision-review';
import { loadManuscriptRelationsPanel } from './manuscript-relations-runtime';
import type { ManuscriptSourceSelection } from '../manuscript-relation-types';
import { ReaderDocumentHistory } from './reader-document-history';
import { readerPublishedVersion, readerPublicationCoverage, readerPublicationCoverageText, readerPublicationCoverageDescription } from './reader-publication-status';
import { ReaderPageAnalysis } from './reader-page-analysis';
import { ReaderPropositionReview, type ReaderPropositionReviewItem } from './reader-proposition-review';
import { ReaderTooltip } from './reader-tooltip';
import {
    ReaderSymbolAudit,
    type ReaderSymbolAuditModel,
    type ReaderSymbolAuditStatus
} from './reader-symbol-audit';
import { ReaderSymbolAuditReportView } from './reader-symbol-audit-report';
import { desktopBridge } from './desktop-bridge';
import type { DesktopWorkbench, DesktopReaderSnapshot } from './desktop-workbench';
import type { DesktopMode, DesktopProjectView } from '../../desktop/bridge-contract';

type Language = 'zh' | 'en';

interface DefinitionSummary {
    index: number;
    title: string;
    aliases?: string[];
    filePath: string;
    line: number;
}

interface ReaderState {
    rootPath?: string;
    mode?: 'workspace' | 'reading';
    initialPagePath?: string;
    configurationError?: string;
    projectId?: string;
    available?: boolean;
    revision: number;
    rootName: string;
    language: Language;
    pages: ReaderPage[];
    definitions: DefinitionSummary[];
    issues: Array<{ severity: string; code: string; message: string }>;
    leanSummary?: Record<string, number>;
    analysisPending?: boolean;
    requestToken?: string;
    recentProjects?: Array<{ id: string; index: number; rootName: string; openedAt: string }>;
}

interface ReaderPagePayload {
    readingPages?: ReaderPage[];
    revision: number;
    filePath: string;
    page?: ReaderPage;
    content: string;
    frontMatter?: import('../markdown-front-matter').MarkdownFrontMatter;
    sourceHash?: string;
    analysisPending?: boolean;
    labels: Record<string, ReaderLabel>;
    dependencyMarkers?: Record<string, ReaderDependencyMarker>;
    formulas?: ReaderFormula[];
    symbols: Array<{
        index: number;
        pattern: string;
        display: string;
        meaning: string;
        sourceFilePath?: string;
        sourceLine?: number;
    }>;
}

const words = {
    zh: {
        contents: '目录',
        volumeChapters: '本卷章节',
        bookChapters: '本书章节',
        collectionPages: '本草稿区篇目',
        readerTools: '阅读工具',
        toolsReference: '查阅',
        toolsReview: '审阅',
        toolsEdition: '版本与出版',
        toolsDisplay: '设置',
        interfaceLanguage: '界面语言',
        appearance: '外观',
        automatic: '自动',
        chinese: '中文',
        english: 'English',
        light: '浅色',
        dark: '深色',
        projectNavigation: '项目导航',
        versionHistory: '版本记录',
        pdfPublication: '作品发布',
        sourceLineNumbers: '源码行号',
        uncommittedChanges: '未提交修改',
        definitions: '定义',
        symbols: '符号',
        relations: '来源与例证',
        propositions: '命题审阅',
        revisionReview: '近期修订',
        symbolAudit: '符号审计',
        symbolAuditIntro: '仅在点击开始后调用 Codex。它结合原文检查同形记号的含义冲突，以及异形记号的复用机会；保留合理的局部复用与必要区分，简化建议由人工取舍。',
        draftFormalToolsUnavailable: '探索稿中不可用',
        symbolAuditCache: (reusable: number, total: number, missing: number) => `缓存：${reusable}/${total} 个文件可复用；本次需提取 ${missing} 个。`,
        symbolAuditConfiguredModel: '模型',
        symbolAuditConfiguredEffort: '强度',
        symbolAuditCodexDefault: '跟随 Codex 默认',
        symbolAuditModel: '模型',
        symbolAuditEffort: '推理强度',
        symbolAuditScope: '审计范围',
        symbolAuditScopeAll: '全部内容',
        symbolAuditScopeVolume: '单卷',
        symbolAuditScopeChapters: '自选章节',
        symbolAuditScopeVolumePicker: '卷',
        symbolAuditScopePages: '选择章节',
        symbolAuditScopeSummary: (files: number, externalSpecials: number) => `范围：${files} 页；与 ${externalSpecials} 项范围外专用记号交叉比对。`,
        symbolAuditScopeRequired: '请至少选择一个章节。',
        symbolAuditSavingSettings: '正在保存审计设置…',
        symbolAuditCreatingJob: '正在创建审计任务…',
        symbolAuditCancellingJob: '正在取消审计任务…',
        symbolAuditActivity: (activity: string | undefined) => ({
            'connecting-server': '正在连接 Codex Server',
            'creating-task': '正在创建只读任务',
            'waiting-response': 'Codex 正在处理',
            'receiving-response': 'Codex 已开始生成结构化结果',
            'saving-result': '正在校验并缓存本章提取结果',
            'comparing-conflicts': '正在发现同形符号候选',
            'reviewing-candidates': 'Codex 正在归并并判别候选关系',
            'finalizing-report': '正在校验并保存审计报告'
        }[activity || ''] || 'Codex 正在处理'),
        symbolAuditElapsed: (seconds: number) => `已运行 ${seconds} 秒`,
        symbolAuditTokenUsage: (usage: NonNullable<ReaderSymbolAuditStatus['job']>['tokenUsage'], reportedCalls: number, modelCalls: number) => {
            if (modelCalls === 0) return '用量：尚未调用 Codex（若全程命中缓存则为 0）。';
            if (!usage) return `用量：Codex Server 未提供精确统计（${modelCalls} 个任务）。`;
            const details = [`输入 ${usage.inputTokens.toLocaleString()}`, `输出 ${usage.outputTokens.toLocaleString()}`];
            if (usage.reasoningOutputTokens) details.push(`推理 ${usage.reasoningOutputTokens.toLocaleString()}`);
            if (usage.cachedInputTokens) details.push(`缓存输入 ${usage.cachedInputTokens.toLocaleString()}`);
            return `用量：${usage.totalTokens.toLocaleString()} tokens（${details.join(' · ')}；${reportedCalls}/${modelCalls} 个任务已回报）。`;
        },
        symbolAuditSaveSettings: '保存设置',
        symbolAuditStart: '开始审计',
        symbolAuditForce: '重新审计全部',
        symbolAuditCancel: '取消',
        symbolAuditRunning: (completed: number, total: number, filePath?: string) => `正在审计 ${completed}/${total}${filePath ? ` · ${filePath}` : ''}`,
        symbolAuditComplete: (scanned: number, reused: number) => `本次提取 ${scanned} 个文件，复用缓存 ${reused} 个。`,
        symbolAuditFailed: '审计未完成',
        symbolAuditCancelled: '审计已取消',
        symbolAuditReportCurrent: '当前审计结果',
        symbolAuditReportStale: '上次结果已过期：源文件或模型设置已变化。',
        symbolAuditNoReport: '尚未生成审计结果。',
        symbolAuditHardConflicts: (count: number) => `高置信冲突 ${count} 项`,
        symbolAuditLegacyCandidates: (count: number) => `旧版未归并候选 ${count} 项`,
        symbolAuditPossibleConfusion: (count: number) => `待核对 ${count} 项`,
        symbolAuditNoHardConflicts: '语义归并后未发现高置信冲突。',
        symbolAuditNoAdvisories: '未留下需要人工核对的候选。',
        symbolAuditOpenReport: '打开审计报告',
        symbolAuditLocate: '定位来源',
        symbolAuditLoading: '正在读取审计状态…',
        symbolAuditModelLoadFailed: '无法读取可用模型',
        symbolAuditActionFailed: '符号审计操作失败',
        reference: '引用到 Codex',
        referenceAdded: '已加入当前会话输入框',
        referenceUnavailable: '请在 Codex 会话中的 Math Workspace 面板使用引用',
        sourceActionFailed: '当前操作未完成，请重试。',
        back: '返回',
        forward: '前进',
        showNavigation: '展开书籍导航',
        hideNavigation: '折叠书籍导航',
        showSourceLineNumbers: '显示源码行号',
        hideSourceLineNumbers: '隐藏源码行号',
        search: '筛选章节',
        searchDefinitions: '搜索定义',
        searchAllDefinitions: '全书检索',
        showChapterDefinitions: '返回本章定义',
        noDefinitions: '没有匹配的定义',
        noChapterDefinitions: '本章没有提及可检索定义',
        noSymbols: '当前页没有已索引的项目符号',
        propositionReviewGraphTitle: '本章关系图',
        propositionReviewGraphHint: '实线为严格依赖；数字虚线为图外严格关系；数字徽章表示正文补充提及，Lean 徽章表示存在 Lean 锚点。颜色与快审只看严格下游。',
        propositionReviewEmpty: '当前章没有命题、引理、定理或推论。',
        propositionReviewHub: '支撑枢纽',
        propositionReviewLinked: '一般关联',
        propositionReviewTerminal: '终端命题',
        propositionReviewIsolated: '孤立命题',
        propositionReviewTerminalPropositions: '终端命题',
        propositionReviewTerminalPropositionSummary: (count: number) => `终端命题 ${count} 项`,
        propositionReviewTerminalPropositionHint: '这些命题当前在严格依赖图中没有下游引用；其章节作用与形式化锚点可按需审阅。',
        propositionReviewNodeLabel: (display: string, upstream: number, downstream: number, ambientReferences: number, leanDeclarations: number, status: string) => `${display}；严格上游 ${upstream} 项，严格下游 ${downstream} 项，正文补充提及 ${ambientReferences} 处${leanDeclarations > 0 ? `，Lean 锚点 ${leanDeclarations} 个声明` : ''}；${status}`,
        source: '来源',
        jump: '定位',
        recall: '引用回溯',
        statementDependency: '命题依赖',
        remarkDependency: '注释依赖',
        upstreamDependencies: '上游依赖',
        downstreamDependencies: '下游依赖',
        noUpstreamDependencies: '没有直接引用的依赖对象',
        noDownstreamDependencies: '尚未被其他依赖对象引用',
        otherFormalReferences: (count: number) => `另引用 ${count} 项章节、定义或其他 formal 对象`,
        live: '实时同步',
        noContents: '当前页面没有标题',
        close: '关闭',
        copyLatex: '复制 LaTeX',
        adaptFormula: '适应宽度',
        restoreFormula: '恢复原公式排版',
        adaptingFormula: '正在调整公式排版…',
        copySelectedMarkdown: '复制选中 Markdown',
        comparePrevious: '对比旧稿',
        copySourceLines: '复制所在行 Markdown',
        lookupDefinition: '查定义',
        copied: '已复制',
        refineDefinitionQuery: '请选择完整的术语',
        decreaseFont: '减小字号',
        increaseFont: '增大字号',
        fontSize: '正文大小',
        chooseProject: '选择项目目录',
        recentProjects: '最近打开的项目',
        removeRecentProject: (name: string) => `从最近打开移除“${name}”`,
        removeRecentProjectFailed: '暂时无法移除这条记录，请重试。',
        noRecentProjects: '还没有最近打开的项目。',
        noMainPages: '项目中暂无正文页面。可展开目录中的草稿区，选择草稿。',
        noMarkdownPages: '项目中暂无 Markdown 页面。',
        projectLauncherTitle: '打开 Math Workspace',
        projectLauncherDescription: '选择本地文件夹。数学项目启用工作区功能，其他文档以阅读模式打开。',
        projectSelectionCancelled: '尚未选择项目。',
        leanAlignment: 'Lean 对齐',
        leanReview: 'Lean 对照',
        leanLoading: '正在读取 Lean 对齐信息…',
        leanUnavailable: '暂时无法读取 Lean 对齐信息。',
        leanContract: '契约',
        leanBuild: '构建',
        leanDependencies: '依赖',
        leanDeclarations: 'Lean 声明',
        leanMarkdownOnly: '正文声明但 Lean 未观察到',
        leanOnly: '额外 Lean 支撑',
        leanNone: '没有可显示的条目',
        integrationManaged: '结构接入完成',
        integrationSegmented: '分段接入',
        integrationUnmanaged: '未接入',
        integrationAttention: '需要收束',
        documentStage: '文档阶段',
        documentStageUnset: '设置阶段',
        documentStageDraft: '初稿',
        documentStageRevising: '修订中',
        documentStageStable: '稳定稿',
        documentStageChanged: '有改动',
        documentStageSinceStable: '稳定稿后有改动',
        documentStageBaselineMissing: '稳定基线待确认',
        documentStageHint: '确认稳定稿会记住当前内容；后续修改自动显示为修订中，恢复确认时的内容则回到稳定稿。Git 提交不会自动确认稳定。',
        documentStageSaved: '已更新文档阶段',
        draftCollectionSummary: (total: number) => total + ' 篇',
        expandDraftCollection: (name: string) => '展开' + name,
        collapseDraftCollection: (name: string) => '收起' + name,
        documentStageMenu: '修改状态',
        documentStageSelection: (count: number) => `已选 ${count} 篇文档`,
        documentStageBatch: (count: number) => count === 1 ? '修改文档阶段' : `修改 ${count} 篇文档阶段`,
        documentStageBatchSaved: (count: number) => count === 1 ? '已更新文档阶段' : `已更新 ${count} 篇文档阶段`,
        documentStageBatchNoFormal: '探索稿不使用文档阶段',
        integrationGroupSummary: (managed: number, total: number) => `接入 ${managed}/${total}`,
        integrationManagedDetail: (anchors: number) => `唯一页锚点已建立；稳定锚点 ${anchors} 个`,
        integrationSegmentedDetail: (anchors: number) => `已有 ${anchors} 个稳定锚点，但尚无唯一页锚点`,
        integrationUnmanagedDetail: '尚未发现稳定锚点',
        integrationAttentionDetail: (temporary: number, issues: number) => `临时锚点 ${temporary} 个；扫描提示 ${issues} 项`
    },
    en: {
        contents: 'Contents',
        volumeChapters: 'Volume chapters',
        bookChapters: 'Book chapters',
        collectionPages: 'Draft collection pages',
        readerTools: 'Reader tools',
        toolsReference: 'Reference',
        toolsReview: 'Review',
        toolsEdition: 'Versions & publication',
        toolsDisplay: 'Settings',
        interfaceLanguage: 'Interface language',
        appearance: 'Appearance',
        automatic: 'Auto',
        chinese: '中文',
        english: 'English',
        light: 'Light',
        dark: 'Dark',
        projectNavigation: 'Project navigation',
        versionHistory: 'Version history',
        pdfPublication: 'Work publication',
        sourceLineNumbers: 'Source line numbers',
        uncommittedChanges: 'Uncommitted changes',
        definitions: 'Definitions',
        symbols: 'Symbols',
        relations: 'Sources and examples',
        propositions: 'Proposition review',
        revisionReview: 'Recent revisions',
        symbolAudit: 'Symbol audit',
        symbolAuditIntro: 'Codex is called only after you start an audit. It checks source context for same-surface conflicts and opportunities to reuse different notation, preserving reasonable local reuse and necessary distinctions. Simplification suggestions remain yours to assess.',
        draftFormalToolsUnavailable: 'Unavailable for exploratory drafts',
        symbolAuditCache: (reusable: number, total: number, missing: number) => `Cache: ${reusable}/${total} files reusable; ${missing} need extraction.`,
        symbolAuditConfiguredModel: 'Model',
        symbolAuditConfiguredEffort: 'Effort',
        symbolAuditCodexDefault: 'Follow Codex default',
        symbolAuditModel: 'Model',
        symbolAuditEffort: 'Reasoning effort',
        symbolAuditScope: 'Audit scope',
        symbolAuditScopeAll: 'All content',
        symbolAuditScopeVolume: 'One volume',
        symbolAuditScopeChapters: 'Selected chapters',
        symbolAuditScopeVolumePicker: 'Volume',
        symbolAuditScopePages: 'Choose chapters',
        symbolAuditScopeSummary: (files: number, externalSpecials: number) => `Scope: ${files} pages; compared against ${externalSpecials} out-of-scope declared symbols.`,
        symbolAuditScopeRequired: 'Choose at least one chapter.',
        symbolAuditSavingSettings: 'Saving audit settings…',
        symbolAuditCreatingJob: 'Creating audit job…',
        symbolAuditCancellingJob: 'Cancelling audit job…',
        symbolAuditActivity: (activity: string | undefined) => ({
            'connecting-server': 'Connecting to Codex Server',
            'creating-task': 'Creating read-only task',
            'waiting-response': 'Codex is processing',
            'receiving-response': 'Codex has started generating the structured result',
            'saving-result': 'Validating and caching the extracted result',
            'comparing-conflicts': 'Discovering same-surface notation candidates',
            'reviewing-candidates': 'Codex is reconciling candidate relationships',
            'finalizing-report': 'Validating and saving the audit report'
        }[activity || ''] || 'Codex is processing'),
        symbolAuditElapsed: (seconds: number) => `Running for ${seconds}s`,
        symbolAuditTokenUsage: (usage: NonNullable<ReaderSymbolAuditStatus['job']>['tokenUsage'], reportedCalls: number, modelCalls: number) => {
            if (modelCalls === 0) return 'Usage: Codex has not been called; this stays at 0 when every result is cached.';
            if (!usage) return `Usage: Codex Server did not provide an exact count for ${modelCalls} task${modelCalls === 1 ? '' : 's'}.`;
            const details = [`input ${usage.inputTokens.toLocaleString()}`, `output ${usage.outputTokens.toLocaleString()}`];
            if (usage.reasoningOutputTokens) details.push(`reasoning ${usage.reasoningOutputTokens.toLocaleString()}`);
            if (usage.cachedInputTokens) details.push(`cached input ${usage.cachedInputTokens.toLocaleString()}`);
            return `Usage: ${usage.totalTokens.toLocaleString()} tokens (${details.join(' · ')}; reported by ${reportedCalls}/${modelCalls} task${modelCalls === 1 ? '' : 's'}).`;
        },
        symbolAuditSaveSettings: 'Save settings',
        symbolAuditStart: 'Start audit',
        symbolAuditForce: 'Re-audit all',
        symbolAuditCancel: 'Cancel',
        symbolAuditRunning: (completed: number, total: number, filePath?: string) => `Auditing ${completed}/${total}${filePath ? ` · ${filePath}` : ''}`,
        symbolAuditComplete: (scanned: number, reused: number) => `Extracted ${scanned} files and reused ${reused} cached results.`,
        symbolAuditFailed: 'Audit did not finish',
        symbolAuditCancelled: 'Audit cancelled',
        symbolAuditReportCurrent: 'Current audit result',
        symbolAuditReportStale: 'The previous result is stale because source files or model settings changed.',
        symbolAuditNoReport: 'No audit result yet.',
        symbolAuditHardConflicts: (count: number) => `${count} high-confidence conflict${count === 1 ? '' : 's'}`,
        symbolAuditLegacyCandidates: (count: number) => `${count} unreconciled legacy candidate${count === 1 ? '' : 's'}`,
        symbolAuditPossibleConfusion: (count: number) => `${count} item${count === 1 ? '' : 's'} to review`,
        symbolAuditNoHardConflicts: 'No high-confidence conflict remains after semantic reconciliation.',
        symbolAuditNoAdvisories: 'No candidate remains for manual review.',
        symbolAuditOpenReport: 'Open audit report',
        symbolAuditLocate: 'Locate source',
        symbolAuditLoading: 'Reading audit status…',
        symbolAuditModelLoadFailed: 'Could not load available models',
        symbolAuditActionFailed: 'Symbol audit action failed',
        reference: 'Quote in Codex',
        referenceAdded: 'Added to the current conversation input',
        referenceUnavailable: 'Quote from the Math Workspace panel inside a Codex conversation',
        sourceActionFailed: 'The action did not complete. Please try again.',
        back: 'Back',
        forward: 'Forward',
        showNavigation: 'Show book navigation',
        hideNavigation: 'Hide book navigation',
        showSourceLineNumbers: 'Show source line numbers',
        hideSourceLineNumbers: 'Hide source line numbers',
        search: 'Filter pages',
        searchDefinitions: 'Search definitions',
        searchAllDefinitions: 'Search all definitions',
        showChapterDefinitions: 'Back to chapter definitions',
        noDefinitions: 'No matching definitions',
        noChapterDefinitions: 'No indexed definitions are mentioned in this chapter',
        noSymbols: 'No indexed project notation occurs on this page',
        propositionReviewGraphTitle: 'Chapter relation map',
        propositionReviewGraphHint: 'Solid lines are strict dependencies; numbered dashed lines are outside-map strict relations; numbered badges count supplemental text mentions, and a Lean badge marks a Lean anchor. Color and review use strict downstream only.',
        propositionReviewEmpty: 'No proposition, lemma, theorem, or corollary occurs in this chapter.',
        propositionReviewHub: 'Support hub',
        propositionReviewLinked: 'Linked',
        propositionReviewTerminal: 'Terminal proposition',
        propositionReviewIsolated: 'Isolated proposition',
        propositionReviewTerminalPropositions: 'Terminal propositions',
        propositionReviewTerminalPropositionSummary: (count: number) => `${count} terminal proposition${count === 1 ? '' : 's'}`,
        propositionReviewTerminalPropositionHint: 'These propositions currently have no downstream reference in the strict dependency graph; their chapter role and formalization anchors can be reviewed when useful.',
        propositionReviewNodeLabel: (display: string, upstream: number, downstream: number, ambientReferences: number, leanDeclarations: number, status: string) => `${display}; ${upstream} strict upstream, ${downstream} strict downstream, ${ambientReferences} supplemental text mention${ambientReferences === 1 ? '' : 's'}${leanDeclarations > 0 ? `, Lean anchor with ${leanDeclarations} declaration${leanDeclarations === 1 ? '' : 's'}` : ''}; ${status}`,
        source: 'Source',
        jump: 'Locate',
        recall: 'Recall',
        statementDependency: 'Statement dependencies',
        remarkDependency: 'Supplemental remark dependencies',
        upstreamDependencies: 'Upstream dependencies',
        downstreamDependencies: 'Downstream dependencies',
        noUpstreamDependencies: 'No directly referenced dependency nodes',
        noDownstreamDependencies: 'Not referenced by other dependency nodes',
        otherFormalReferences: (count: number) => `${count} additional section, definition, or other formal reference${count === 1 ? '' : 's'}`,
        live: 'Live',
        noContents: 'No headings on this page',
        close: 'Close',
        copyLatex: 'Copy LaTeX',
        adaptFormula: 'Adapt formula',
        restoreFormula: 'Restore original formula layout',
        adaptingFormula: 'Adapting formula…',
        copySelectedMarkdown: 'Copy selected Markdown',
        comparePrevious: 'Compare previous content',
        copySourceLines: 'Copy source lines',
        lookupDefinition: 'Find definition',
        copied: 'Copied',
        refineDefinitionQuery: 'Select a fuller term',
        decreaseFont: 'Decrease text size',
        increaseFont: 'Increase text size',
        fontSize: 'Text size',
        chooseProject: 'Choose project folder',
        recentProjects: 'Recent projects',
        removeRecentProject: (name: string) => `Remove ${name} from recent projects`,
        removeRecentProjectFailed: 'Could not remove this recent project. Please try again.',
        noRecentProjects: 'No recent projects yet.',
        noMainPages: 'No main pages in this project. Expand Drafts in the contents to choose a draft.',
        noMarkdownPages: 'No Markdown pages were found in this project.',
        projectLauncherTitle: 'Open Math Workspace',
        projectLauncherDescription: 'Choose a local folder. Prepared projects enable workspace tools; other documents open in reading mode.',
        projectSelectionCancelled: 'No project was selected.',
        leanAlignment: 'Lean alignment',
        leanReview: 'Lean comparison',
        leanLoading: 'Loading Lean alignment…',
        leanUnavailable: 'Lean alignment details are unavailable.',
        leanContract: 'Contract',
        leanBuild: 'Build',
        leanDependencies: 'Dependencies',
        leanDeclarations: 'Lean declarations',
        leanMarkdownOnly: 'Markdown-only review',
        leanOnly: 'Additional Lean support',
        leanNone: 'Nothing to show',
        integrationManaged: 'Structure integrated',
        integrationSegmented: 'Segmented integration',
        integrationUnmanaged: 'Not integrated',
        integrationAttention: 'Needs consolidation',
        documentStage: 'Document stage',
        documentStageUnset: 'Set stage',
        documentStageDraft: 'Initial draft',
        documentStageRevising: 'Revising',
        documentStageStable: 'Stable draft',
        documentStageChanged: 'Changed',
        documentStageSinceStable: 'Changed since stable draft',
        documentStageBaselineMissing: 'Stable baseline needs confirmation',
        documentStageHint: 'Confirming a stable draft remembers its content. Later edits show Revising; restoring the confirmed content restores Stable draft. Git commits do not confirm stability.',
        documentStageSaved: 'Document stage updated',
        draftCollectionSummary: (total: number) => String(total),
        expandDraftCollection: (name: string) => 'Expand ' + name,
        collapseDraftCollection: (name: string) => 'Collapse ' + name,
        documentStageMenu: 'Change stage',
        documentStageSelection: (count: number) => `${count} document${count === 1 ? '' : 's'} selected`,
        documentStageBatch: (count: number) => count === 1 ? 'Change document stage' : `Change stage for ${count} documents`,
        documentStageBatchSaved: (count: number) => count === 1 ? 'Document stage updated' : `Updated stage for ${count} documents`,
        documentStageBatchNoFormal: 'Draft collections do not use document stages',
        integrationGroupSummary: (managed: number, total: number) => `Integrated ${managed}/${total}`,
        integrationManagedDetail: (anchors: number) => `A unique page anchor is available; ${anchors} stable anchor${anchors === 1 ? '' : 's'}`,
        integrationSegmentedDetail: (anchors: number) => `${anchors} stable anchor${anchors === 1 ? '' : 's'} found, but no unique page anchor`,
        integrationUnmanagedDetail: 'No stable anchor was found',
        integrationAttentionDetail: (temporary: number, issues: number) => `${temporary} temporary anchor${temporary === 1 ? '' : 's'}; ${issues} scanner notice${issues === 1 ? '' : 's'}`
    }
} as const;

function escapeHtml(value: string): string {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function queryPath(): string {
    return new URLSearchParams(readerSearch()).get('path') || '';
}

interface ReaderSourceLocation {
    line: number;
    column?: number;
}

function querySourceLocation(): ReaderSourceLocation | undefined {
    const query = new URLSearchParams(readerSearch());
    const line = Number(query.get('line'));
    const column = Number(query.get('column'));
    if (!Number.isInteger(line) || line < 1) return undefined;
    return {
        line,
        ...(Number.isInteger(column) && column >= 1 ? { column } : {})
    };
}

function queryView(): string {
    return new URLSearchParams(readerSearch()).get('view') || '';
}

function normalizeQuery(value: string): string {
    return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

function compactPropositionDisplay(display: string): string {
    return display.match(/\d+(?:\.\d+)+/)?.[0] || display;
}

function leanStatusLabel(language: Language, kind: 'contract' | 'build' | 'dependencies', value: string | undefined): string {
    const zh = language === 'zh';
    if (kind === 'contract') {
        if (value === 'current') return zh ? '已记录，当前未变更' : 'captured and current';
        if (value === 'markdown-drifted') return zh ? '正文已变更，需复核' : 'Markdown changed; review needed';
        if (value === 'declaration-drifted') return zh ? 'Lean 声明已变更，需复核' : 'Lean declaration changed; review needed';
        if (value === 'drifted') return zh ? '正文与 Lean 均已变更，需复核' : 'both sides changed; review needed';
        return zh ? '尚未记录' : 'not captured';
    }
    if (kind === 'build') {
        if (value === 'passed') return zh ? '最近一次通过' : 'last build passed';
        if (value === 'failed') return zh ? '最近一次失败' : 'last build failed';
        if (value === 'stale') return zh ? '结果已过期' : 'result is stale';
        return zh ? '尚未验证' : 'not verified';
    }
    if (value === 'matched') return zh ? '严格边已观察到' : 'strict edges observed';
    if (value === 'markdown-gap') return zh ? '存在正文边待复核' : 'Markdown edges need review';
    if (value === 'supplemental') return zh ? '存在额外 Lean 支撑' : 'additional Lean support';
    if (value === 'stale') return zh ? '比对已过期' : 'comparison is stale';
    return zh ? '尚未比对' : 'not compared';
}

function pageIntegration(page?: ReaderPage): ReaderPageIntegration {
    return page?.integration || {
        status: 'unmanaged',
        stableAnchorCount: 0,
        temporaryAnchorCount: 0,
        issueCount: 0
    };
}

function pageIntegrationStatusLabel(integration: ReaderPageIntegration, language: Language): string {
    const dictionary = words[language];
    switch (integration.status) {
        case 'managed': return dictionary.integrationManaged;
        case 'segmented': return dictionary.integrationSegmented;
        case 'attention': return dictionary.integrationAttention;
        default: return dictionary.integrationUnmanaged;
    }
}

function pageIntegrationDetail(integration: ReaderPageIntegration, language: Language): string {
    const dictionary = words[language];
    switch (integration.status) {
        case 'managed': return dictionary.integrationManagedDetail(integration.stableAnchorCount);
        case 'segmented': return dictionary.integrationSegmentedDetail(integration.stableAnchorCount);
        case 'attention': return dictionary.integrationAttentionDetail(integration.temporaryAnchorCount, integration.issueCount);
        default: return dictionary.integrationUnmanagedDetail;
    }
}

function pageIntegrationTooltip(page: ReaderPage | undefined, language: Language): string {
    const integration = pageIntegration(page);
    return `${pageIntegrationStatusLabel(integration, language)} · ${pageIntegrationDetail(integration, language)}`;
}

const DOCUMENT_STAGE_OPTIONS = [
    { stage: 'draft', label: 'documentStageDraft', icon: 'stage-draft' },
    { stage: 'revising', label: 'documentStageRevising', icon: 'stage-revising' },
    { stage: 'stable', label: 'documentStageStable', icon: 'stage-stable' }
] as const;

type DocumentStage = typeof DOCUMENT_STAGE_OPTIONS[number]['stage'];

function documentStageLabel(page: ReaderPage | undefined, language: Language): string {
    const option = DOCUMENT_STAGE_OPTIONS.find(option => option.stage === page?.lifecycle?.stage);
    return option ? words[language][option.label] : words[language].documentStageUnset;
}

function documentStageContent(stage: DocumentStage | undefined, language: Language, compact = false): HTMLElement {
    const content = document.createElement('span');
    content.className = 'reader-document-stage';
    const option = DOCUMENT_STAGE_OPTIONS.find(option => option.stage === stage);
    if (option) content.append(readerIcon(option.icon, 16));
    if (!compact) {
        const label = document.createElement('span'); label.className = 'reader-document-stage-label';
        readerText(label, () => { const locale = readerPreferences.snapshot().language;
            return option ? words[locale][option.label] : words[locale].documentStageUnset; });
        content.append(label);
    }
    return content;
}

function documentChangeText(page: ReaderPage | undefined, language: Language): string {
    const lifecycle = page?.lifecycle;
    return lifecycle?.stableBaselineMissing ? words[language].documentStageBaselineMissing
        : lifecycle?.publication && lifecycle.changedSincePublication ? language === 'zh' ? '有待发布的更新' : 'Unpublished updates'
        : lifecycle?.changedSinceStable ? words[language].documentStageSinceStable : '';
}

function documentStatusText(page: ReaderPage | undefined, language: Language): string {
    const stage = documentStageLabel(page, language);
    const published = page?.lifecycle?.publication;
    return [stage, readerPublishedVersion(page), published ? (language === 'zh' ? '基于发布版 ' : 'Based on published edition ') + published.label : '', documentChangeText(page, language)].filter(Boolean).join(' · ');
}

function documentStatusBadge(page: ReaderPage | undefined, language: Language, interactive = false): HTMLElement | undefined {
    const lifecycle = page?.lifecycle;
    if (page?.documentMode === 'draft' || page?.documentMode === 'reading') return undefined;
    const hasState = !!lifecycle?.stage || !!lifecycle?.checkpoint || !!lifecycle?.publication || !!lifecycle?.milestoneCount;
    if (!interactive && !hasState) return undefined;
    const element = interactive ? document.createElement('button') : document.createElement('span');
    element.className = 'reader-document-status' + (interactive ? ' is-interactive' : '') + (documentChangeText(page, language) ? ' is-changed' : '');
    const status = documentStatusText(page, language);
    const description = words[language].documentStage + (language === 'en' ? ': ' : '：') + status;
    const describe = () => { const locale = readerPreferences.snapshot().language;
        return words[locale].documentStage + (locale === 'en' ? ': ' : '：') + documentStatusText(page, locale); };
    readerAttribute(element, 'data-reader-tooltip', describe);
    if (!lifecycle?.stage && lifecycle?.checkpoint) element.append(readerIcon('stage-checkpoint', 16));
    if (lifecycle?.stage || interactive) element.append(documentStageContent(lifecycle?.stage, language, !interactive));
    if (interactive) {
        (element as HTMLButtonElement).type = 'button';
        element.dataset.documentStatus = 'true';
        readerAttribute(element, 'aria-label', describe);
        if (lifecycle?.publication) {
            const checkpoint = document.createElement('span'); checkpoint.className = 'reader-document-checkpoint';
            readerText(checkpoint, () => '· ' + readerPublishedVersion(page)); element.append(checkpoint);
        }
        if (documentChangeText(page, language) && (!lifecycle?.publication || lifecycle?.stableBaselineMissing)) {
            const changed = document.createElement('span'); changed.className = 'reader-document-changed';
            readerText(changed, () => '· ' + documentChangeText(page, readerPreferences.snapshot().language)); element.append(changed);
        }
    } else {
        element.classList.add('is-compact');
        element.setAttribute('aria-hidden', 'true');
    }
    return element;
}

function pageIntegrationGlyph(page: ReaderPage | undefined, language: Language): HTMLSpanElement {
    const glyph = document.createElement('span');
    if (page?.documentMode === 'draft') {
        glyph.className = 'reader-page-integration is-hidden';
        return glyph;
    }
    const integration = pageIntegration(page);
    glyph.className = 'reader-page-integration is-' + integration.status;
    readerAttribute(glyph, 'data-reader-tooltip', () => pageIntegrationTooltip(page, readerPreferences.snapshot().language));
    glyph.setAttribute('aria-hidden', 'true');
    glyph.append(readerIcon(`integration-${integration.status}`, 16));
    return glyph;
}

const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 24;
const FONT_SIZE_STORAGE_KEY = 'math-workspace.font-size';
const DRAFT_COLLECTIONS_STORAGE_KEY = 'math-workspace.expanded-draft-collections';
const NAVIGATION_STORAGE_KEY = 'math-workspace.navigation-collapsed';
const SOURCE_LINE_NUMBERS_STORAGE_KEY = 'math-workspace.source-line-numbers';

function storedFontSize(): number {
    try {
        const value = Number.parseInt(localStorage.getItem(FONT_SIZE_STORAGE_KEY) || '', 10);
        return Number.isInteger(value) ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, value)) : DEFAULT_FONT_SIZE;
    } catch (_error) {
        return DEFAULT_FONT_SIZE;
    }
}

function storedNavigationCollapsed(): boolean {
    try {
        return localStorage.getItem(NAVIGATION_STORAGE_KEY) === 'true';
    } catch (_error) {
        return false;
    }
}

function storedSourceLineNumbers(): boolean {
    try {
        return localStorage.getItem(SOURCE_LINE_NUMBERS_STORAGE_KEY) === 'true';
    } catch (_error) {
        return false;
    }
}

function storedExpandedDraftCollections(): Set<string> {
    try {
        const value = JSON.parse(localStorage.getItem(DRAFT_COLLECTIONS_STORAGE_KEY) || '[]');
        return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    } catch (_error) {
        return new Set();
    }
}


class ReaderApplication {
    private desktop?: DesktopWorkbench;
    private desktopSecondary?: HTMLElement;
    private desktopRevision?: HTMLElement;
    private desktopPropositionPath?: string;
    private desktopPropositionAnalysis?: ReaderPageAnalysis;
    private projectSelectionPending = false;
    private disposeFigures: () => void = () => {};
    private disposeMermaid?: () => void;
    private disposeAssets: () => void = () => {};
    private stopFollowingAnchor?: () => void;
    private formulaLayout: ReaderFormulaLayout | undefined;
    private readonly root = document.getElementById('reader-app') as HTMLElement;
    private readonly markdown = createFormalRenderer();
    private readonly readingMarkdown = createReadingRenderer();
    private plainNavigation?: ReaderPlainNavigation;
    private sourceContext?: ReaderSourceBadge;
    private openingSelection = false;
    private state: ReaderState | undefined;
    private page: ReaderPagePayload | undefined;
    private currentPath = '';
    private selectedPagePaths: string[] = [];
    private selectionAnchorPath = '';
    private navigationContextMenu: HTMLElement | undefined;
    private navigationContextMenuCleanup: (() => void) | undefined;
    private pageHistory: { filePath: string; anchor?: string }[] = [];
    private historyIndex = -1;
    private pageRequestId = 0;
    private fontSize = storedFontSize();
    private navigationCollapsed = storedNavigationCollapsed();
    private sourceLineNumbersVisible = storedSourceLineNumbers();
    private sourceLineNumberAlignmentFrame = 0;
    private main!: HTMLElement;
    private expandedDraftCollections = storedExpandedDraftCollections();
    private article!: HTMLElement;
    private pageTitle!: HTMLElement;
    private liveStatus!: HTMLElement;
    private sourceActions!: ReaderSourceActions;
    private recallPopover!: ReaderRecallPopover;
    private dependencyPopover!: ReaderDependencyPopover;
    private leanPopover!: ReaderLeanPopover;
    private leanReview!: ReaderLeanReview;
    private toolbarPanel!: ReaderToolbarPanel;
    private toolbarMenu!: ReaderToolbarMenu;
    private uncommitted!: ReaderUncommittedChanges;
    private documentHistory!: ReaderDocumentHistory;
    private pageAnalysis!: ReaderPageAnalysis;
    private fullSearch!: ReaderSearch;
    private changeNavigation!: ReaderChangeNavigation;
    private tooltip!: ReaderTooltip;
    private propositionReview!: ReaderPropositionReview;
    private revisionReview!: ReaderRevisionReviewPanel;
    private manuscriptSource?: ManuscriptSourceSelection;
    private archive!: ReaderArchive;
    private publication!: ReaderPublication;
    private createPage!: ReaderCreatePage;
    private symbolAudit!: ReaderSymbolAudit;
    private symbolAuditReport!: ReaderSymbolAuditReportView;
    private symbolAuditReportOpen = false;
    private realtimeEvents: ReaderEvents | undefined;
    private clearSourceLocationHighlight: (() => void) | undefined;
    private disposePreferences: (() => void) | undefined;

    async start(): Promise<void> {
        this.buildShell();
        const bridge = desktopBridge();
        if (bridge) {
            const { DesktopWorkbench } = await import('./desktop-workbench');
            this.desktop = new DesktopWorkbench(this.root, {
                snapshot: () => this.desktopSnapshot(),
                leanReviewContext: () => this.state?.rootPath && this.state.projectId && this.state.requestToken ? {
                    root: this.state.rootPath, projectId: this.state.projectId, token: this.state.requestToken, language: this.uiLanguage
                } : undefined,
                openPage: async (filePath, scroll = 0, line, anchor) => {
                    await this.openPage(filePath, 'push', anchor || '', false, line ? { line } : undefined);
                    if (!line && !anchor) this.main.scrollTop = scroll;
                },
                switchMode: (mode, view) => this.switchDesktopMode(mode, view),
                pickProject: () => this.chooseProject('/api/projects/pick'),
                openRecentProject: id => this.chooseProject('/api/projects/recent', { id }),
                closeProject: () => this.chooseProject('/api/projects/close'),
                listRecentProjects: async () => (await this.fetchJson<Pick<ReaderState, 'recentProjects'>>('/api/projects/recent')).recentProjects || [],
                search: () => { void this.desktop?.selectMode('manuscript').then(() => this.root.querySelector<HTMLElement>('#reader-search')?.click()); },
                scrollTo: top => { this.main.scrollTop = top; }
            }, bridge);
            await this.desktop.initialize();
        }
        mountReaderEmbeddedView(this.main);
        try { await this.startReading(); } catch (error) { this.disposePreferences?.(); throw error; }
    }

    private desktopSnapshot(): DesktopReaderSnapshot {
        return {
            rootPath: this.state?.rootPath, rootName: this.state?.rootName, projectId: this.state?.projectId,
            available: !!this.state?.available, readingOnly: this.readingOnly, currentPath: this.currentPath,
            pages: this.state?.pages || [], revision: this.state?.revision, scrollTop: this.main?.scrollTop || 0
        };
    }

    private clearDesktopSecondary(): void {
        this.desktopPropositionAnalysis?.cancel(); this.desktopPropositionAnalysis = undefined;
        this.desktopPropositionPath = undefined;
        if (this.desktopRevision) {
            this.revisionReview?.reset(); this.desktopRevision.replaceChildren(); this.desktopRevision = undefined;
        }
        if (!this.desktopSecondary) return;
        if (this.desktopSecondary.dataset.desktopReview === 'symbols') this.symbolAudit?.dispose();
        this.revisionReview?.reset();
        this.desktopSecondary.remove(); this.desktopSecondary = undefined;
        this.main.classList.remove('is-desktop-secondary');
    }

    private async switchDesktopMode(mode: DesktopMode, view: DesktopProjectView): Promise<void> {
        this.sourceActions?.closeSelection();
        this.clearDesktopSecondary();
        this.toolbarMenu.close(); this.toolbarPanel.close();
        if (mode === 'manuscript' || mode === 'drafts') {
            this.prepareToolbarView('menu');
            this.updateToolbarLabels();
            const filter = this.root.querySelector<HTMLInputElement>('#reader-page-filter');
            if (filter) filter.value = '';
            this.renderNavigation();
            if (!this.readingOnly && !this.navigationPages().length) {
                this.pageRequestId++;
                this.pageAnalysis?.cancel(); this.formulaLayout?.dispose(); this.disposeMermaid?.();
                this.page = undefined; this.currentPath = ''; this.selectedPagePaths = []; this.selectionAnchorPath = '';
                this.symbolAuditReportOpen = false; this.article.classList.remove('is-loading', 'is-symbol-audit-report');
                this.pageTitle.replaceChildren(); this.article.replaceChildren();
                readerText(this.article, () => mode === 'drafts'
                    ? (this.uiLanguage === 'en' ? 'No drafts in this project yet.' : '此项目还没有草稿。')
                    : (this.uiLanguage === 'en' ? 'No manuscript pages in this project yet.' : '此项目还没有书稿。'));
                this.updateDraftToolbarAvailability(); this.desktop?.sync();
            }
            return;
        }
        if (!this.state?.available || this.readingOnly) return;
        if (mode === 'seminar') {
            this.prepareToolbarView('menu');
            this.main.classList.add('is-desktop-secondary');
            const page = document.createElement('section'); page.className = 'desktop-secondary desktop-seminar-page';
            this.main.append(page); this.desktopSecondary = page; this.main.scrollTop = 0;
            this.desktop?.seminar.mount(page);
            return;
        }
        if (mode === 'lean') {
            this.prepareToolbarView('lean');
            if (view.leanId && view.leanPath && this.state.pages.some(page => page.filePath === view.leanPath)) {
                if (this.currentPath !== view.leanPath) {
                    await this.openPage(view.leanPath, 'push', '', false, undefined, false, true);
                }
                await this.leanReview.open(view.leanId, undefined, undefined, true);
            } else await this.leanReview.openPageQueue(undefined, true);
            return;
        }
        if (mode === 'revision') {
            this.prepareToolbarView('panel');
            const section = view.revisionView || 'changes';
            if (section === 'changes') {
                const queue = this.root.querySelector<HTMLElement>('#desktop-revision-queue');
                if (queue) { this.desktopRevision = queue; this.revisionReview.mount(queue, true); }
            } else {
                this.main.classList.add('is-desktop-secondary');
                const page = document.createElement('section'); page.className = 'desktop-secondary desktop-review-page';
                page.dataset.desktopReview = section;
                this.main.append(page); this.desktopSecondary = page; this.main.scrollTop = 0;
                if (section === 'propositions') this.mountDesktopPropositions(page, view);
                else this.mountDesktopSymbolAudit(page);
            }
            return;
        }
        const edition = view.editionView || 'publication';
        this.prepareToolbarView(edition);
        this.main.classList.add('is-desktop-secondary');
        const page = document.createElement('section'); page.className = 'desktop-secondary';
        this.main.append(page); this.desktopSecondary = page; this.main.scrollTop = 0;
        if (edition === 'archive') {
            await this.archive.open(page, () => { void this.desktop?.selectMode('manuscript'); });
        } else {
            await this.publication.open(page, () => { void this.desktop?.selectMode('manuscript'); });
        }
    }

    private mountDesktopPropositions(container: HTMLElement, view: DesktopProjectView): void {
        const state = this.state!;
        const pages = state.pages.filter(page => page.documentMode !== 'draft');
        const header = document.createElement('header'), heading = document.createElement('h1'), chapters = document.createElement('select');
        readerText(heading, () => this.dictionary().propositions);
        readerAttribute(chapters, 'aria-label', () => this.uiLanguage === 'zh' ? '选择章节' : 'Choose chapter');
        for (const page of pages) {
            const option = document.createElement('option');
            option.value = page.filePath; option.textContent = page.displayHeading || page.title || page.filePath;
            chapters.append(option);
        }
        chapters.value = [view.revisionPath, this.currentPath, pages[0]?.filePath].find(path => pages.some(page => page.filePath === path)) || '';
        header.append(heading, chapters);
        const content = document.createElement('div'); content.className = 'desktop-proposition-content';
        container.append(header, content);
        const analysis = this.desktopPropositionAnalysis = new ReaderPageAnalysis(readerFetch);
        const render = async () => {
            analysis.cancel();
            const path = chapters.value;
            view.revisionPath = path;
            this.desktop?.sync();
            this.desktopPropositionPath = path;
            const current = () => container.isConnected && this.desktopSecondary === container && this.state?.projectId === state.projectId && chapters.value === path;
            content.replaceChildren(this.emptyState(this.uiLanguage === 'zh' ? '正在读取命题…' : 'Loading propositions…'));
            if (!path) { content.replaceChildren(this.emptyState(this.dictionary().propositionReviewEmpty)); return; }
            try {
                const page = await this.fetchJson<ReaderPagePayload>('/api/page?path=' + encodeURIComponent(path));
                if (!current()) return;
                this.propositionReview.render(content, this.currentPropositionReviewItems(page));
                if (page.analysisPending && page.sourceHash && state.projectId && state.requestToken) {
                    analysis.bind({ filePath: path, sourceHash: page.sourceHash, project: state.projectId, token: state.requestToken, revision: page.revision }, result => {
                        if (!current()) return;
                        page.dependencyMarkers = result.dependencyMarkers;
                        this.propositionReview.render(content, this.currentPropositionReviewItems(page));
                    });
                }
            } catch (error) { if (current()) content.replaceChildren(this.emptyState(String(error))); }
        };
        chapters.addEventListener('change', () => { void render(); });
        void render();
    }

    private mountDesktopSymbolAudit(container: HTMLElement): void {
        const header = document.createElement('header'), heading = document.createElement('h1');
        readerText(heading, () => this.dictionary().symbolAudit);
        header.append(heading);
        const controls = document.createElement('div'); controls.className = 'desktop-symbol-audit-controls';
        container.replaceChildren(header, controls);
        this.renderSymbolAudit(controls);
    }

    private async startReading(): Promise<void> {
        await this.refreshState();
        this.installHandlers();
        if (!this.state?.available) {
            this.renderProjectLauncher();
            return;
        }
        await this.openInitialPage();
        this.installRealtimeUpdates();
    }

    private async openInitialPage(): Promise<void> {
        const initialView = queryView();
        const initialScroll = Number(new URLSearchParams(readerSearch()).get('readerScroll')) || 0;
        const initialLocation = querySourceLocation();
        const initialAnchor = this.readingOnly && !isReaderEmbedded() ? window.location.hash?.slice(1) : '';
        const requestedPath = queryPath() || this.state?.initialPagePath || '';
        const requested = this.pageForPath(requestedPath);
        const initialPath = this.readingOnly ? (requestedPath || this.defaultPagePath()) : requested && (!isReaderPageRestored() || requested.documentMode !== 'draft')
            ? requested.filePath : this.defaultPagePath();
        if (!initialPath) {
            this.uncommitted?.bind();
            this.formulaLayout?.dispose();
            this.page = undefined;
            this.currentPath = '';
            this.pageTitle.replaceChildren();
            if (this.readingOnly) {
                const mode = document.createElement('span'); mode.className = 'reader-reading-mode';
                readerText(mode, () => this.uiLanguage === 'en' ? 'Reading mode' : '阅读模式'); this.pageTitle.append(mode);
            }
            readerText(this.article, () => this.readingOnly ? (this.uiLanguage === 'en' ? 'Browse the folder to open a Markdown document.' : '浏览文件夹，选择要阅读的 Markdown 文档。') : this.state?.pages.length ? this.dictionary().noMainPages : this.dictionary().noMarkdownPages);
            return;
        }
        this.selectedPagePaths = [initialPath];
        this.selectionAnchorPath = initialPath;
        await this.openPage(initialPath, 'replace', initialAnchor, false, initialLocation);
        if (!isReaderEmbedded() && requested?.filePath === initialPath && !initialLocation && !initialAnchor && Number.isFinite(initialScroll) && initialScroll > 0) this.main.scrollTop = initialScroll;
        if (initialView === 'symbol-audit-report') await this.openSymbolAuditReport('replace');
    }

    private buildShell(): void {
        this.root.innerHTML = [
            '<div class="reader-shell' + (this.navigationCollapsed ? ' is-navigation-collapsed' : '') + '">',
            '<aside id="reader-sidebar" class="reader-sidebar" aria-label="Project navigation">',
            '<div class="reader-navigation-actions">',
            '<label class="reader-filter"><span class="sr-only">Filter pages</span><input id="reader-page-filter" type="search" autocomplete="off" /></label>',
            '<button id="reader-create-page" class="icon-button" type="button"></button>',
            '</div>',
            '<nav id="reader-page-nav" class="reader-page-nav"></nav>',
            '<div id="desktop-lean-queue" class="desktop-lean-queue"></div>',
            '<div id="desktop-revision-queue" class="desktop-revision-queue"></div>',
            '</aside>',
            '<main id="reader-main" class="reader-main">',
            '<div class="reader-chrome">',
            '<header class="reader-toolbar">',
            '<button id="reader-navigation-toggle" class="icon-button reader-navigation-toggle" type="button"></button>',
            '<div class="reader-history"><button id="reader-back" class="icon-button" aria-label="Back"></button><button id="reader-forward" class="icon-button" aria-label="Forward"></button></div>',
            '<div id="reader-page-title" class="reader-page-title"></div>',
            '<div class="reader-tools" role="group" aria-label="Reader tools">',
            '<button id="reader-search" class="tool-button" type="button"></button>',
            '<button id="reader-lean-review" class="tool-button" type="button" aria-label="Lean comparison"></button>',
            '<button class="tool-button" type="button" data-panel="contents" aria-label="Contents"></button>',
            '<button id="reader-reference-tools" class="tool-button" type="button" data-tool-menu="reference" aria-label="Reference"></button>',
            '<button id="reader-review-tools" class="tool-button" type="button" data-tool-menu="review" aria-label="Review"></button>',
            '<button id="reader-edition-tools" class="tool-button" type="button" data-tool-menu="edition" aria-label="Versions and publication"></button>',
            '<button id="reader-display-tools" class="tool-button" type="button" data-tool-menu="display" aria-label="Settings"></button>',
            (isReaderEmbedded() ? '<button id="reader-expand" class="tool-button" type="button" aria-label="Full screen"></button>' : ''),
            '</div>',
            '<span id="reader-live" class="reader-live" aria-live="polite"></span>',
            '</header><div id="reader-source-context" class="reader-source-context" hidden></div></div><article id="reader-article" class="reader-article"></article></main>',
            '</div>'
        ].join('');
        this.main = this.root.querySelector('#reader-main') as HTMLElement;
        this.article = this.root.querySelector('#reader-article') as HTMLElement;
        this.pageTitle = this.root.querySelector('#reader-page-title') as HTMLElement;
        this.sourceContext = new ReaderSourceBadge(this.root.querySelector('#reader-source-context')!, () => this.uiLanguage, readerFetch);
        this.plainNavigation = new ReaderPlainNavigation(this.root.querySelector('#reader-page-nav')!, {
            context: () => ({ project: this.state?.projectId, token: this.state?.requestToken, language: this.uiLanguage, pages: this.state?.pages || [], currentPath: this.currentPath }),
            request: readerFetch, open: path => this.openPage(path, 'push'), report: message => this.reportLive(message)
        });
        this.liveStatus = this.root.querySelector('#reader-live') as HTMLElement;
        this.toolbarMenu = new ReaderToolbarMenu(this.root, () => this.dictionary(), () => this.prepareToolbarView('menu'), readerPreferences);
        this.pageAnalysis = new ReaderPageAnalysis(readerFetch);
        this.uncommitted = new ReaderUncommittedChanges(this.article, this.root.querySelector('#reader-uncommitted')!, () => this.uiLanguage, readerFetch,
            () => { this.queueSourceLineNumberAlignment(); this.changeNavigation?.update(); this.sourceActions?.updateChanges?.(); this.revisionReview?.update(); },
            () => { this.renderFileChangeBadges(); this.changeNavigation?.update(); this.sourceActions?.updateChanges?.(); this.revisionReview?.update(); });
        this.changeNavigation = new ReaderChangeNavigation(this.main, {
            article: this.article,
            context: () => this.page && !this.symbolAuditReportOpen ? { filePath: this.page.filePath, sourceHash: this.page.sourceHash,
                commit: this.uncommitted.baselineCommit(), reviewBase: this.uncommitted.revisionHighlights().base,
                project: this.state?.projectId || '', token: this.state?.requestToken || '', language: this.uiLanguage } : undefined,
            targets: () => this.uncommitted.targets(), hasChanges: () => this.uncommitted.hasChanges(), request: readerFetch,
            reveal: target => revealExerciseTarget(target),
            render: (source, previous) => renderFormalDocument(this.markdown, source, { currentFilePath: this.page?.filePath || '', labels: previous?.labels || this.page?.labels || {}, pages: previous?.pages || this.state?.pages || [], language: this.state?.language || 'zh' }).html,
            currentSource: () => this.desktop ? this.page?.content : undefined,
            currentArticle: () => this.desktop ? this.article : undefined,
            beforeOpen: () => this.prepareToolbarView('change-preview')
        });
        this.documentHistory = new ReaderDocumentHistory({
            context: () => this.page && !this.symbolAuditReportOpen ? { filePath: this.page.filePath, sourceHash: this.page.sourceHash, project: this.state?.projectId || '', token: this.state?.requestToken || '', language: this.uiLanguage } : undefined,
            request: readerFetch, article: () => this.article,
            render: (source, previous) => renderFormalDocument(this.markdown, source, { currentFilePath: this.page?.filePath || '', labels: previous?.labels || this.page?.labels || {}, pages: previous?.pages || this.state?.pages || [], language: this.state?.language || 'zh' }).html,
            beforeOpen: () => this.prepareToolbarView('history-preview'),
            saved: async () => { const filePath = this.page?.filePath; this.toolbarPanel.close(); await this.refreshState(); if (filePath) await this.openPage(filePath, 'replace', '', true); },
            report: message => this.reportLive(message)
        });
        const searchTrigger = this.root.querySelector<HTMLButtonElement>('#reader-search')!; replaceReaderButtonIcon(searchTrigger, 'search');
        this.fullSearch = new ReaderSearch(searchTrigger, {
            context: () => ({ projectId: this.state?.projectId, requestToken: this.state?.requestToken, revision: this.state?.revision, language: this.uiLanguage, filePath: this.readingOnly ? this.currentPath : undefined }),
            request: readerFetch, beforeOpen: () => this.prepareToolbarView('search'),
            openResult: hit => this.openPage(hit.filePath, 'push', '', false, { line: hit.startLine }),
            renderFormula: latex => renderReaderFormula({ latex, display: true }), report: message => this.reportLive(message)
        });
        this.tooltip = new ReaderTooltip();
        this.tooltip.bind(this.root);
        window.addEventListener('pagehide', () => { this.formulaLayout?.dispose(); this.createPage?.close(false); this.fullSearch?.close(false); this.changeNavigation?.closePreview(false); this.documentHistory?.close(); });
        window.addEventListener('pageshow', event => { if (event.persisted && this.page && !this.symbolAuditReportOpen) this.mountArticleFormulaLayout(); });
        window.addEventListener('pagehide', event => { this.pageAnalysis.cancel(); if (event.persisted) this.uncommitted.pause(); else this.uncommitted.dispose(); });
        window.addEventListener('pageshow', event => { if (event.persisted) { this.uncommitted.resume(); this.bindPageAnalysis(); } });
        this.installToolbarIcons();
        this.root.querySelector('#reader-expand')?.addEventListener('click', async () => {
            const button = this.root.querySelector<HTMLButtonElement>('#reader-expand')!;
            button.disabled = true;
            try { await expandReader({ pagePath: this.currentPath, scrollTop: this.main.scrollTop }); }
            catch { this.reportLive(this.uiLanguage === 'en' ? 'Could not open the reading view. Please try again.' : '未能打开阅读视图，请重试。'); }
            finally { button.disabled = false; this.updateExpandReaderButton(); }
        });
        const stopHostContext = subscribeReaderHostContext(() => this.updateExpandReaderButton());
        const stopLaunch = subscribeReaderLaunch(event => { void this.readerLaunchChanged(event); });
        window.addEventListener('pagehide', event => { if (!event.persisted) { stopHostContext(); stopLaunch(); } });
        this.updateFontSize(this.fontSize, false);
        this.setSourceLineNumbers(this.sourceLineNumbersVisible, false);
        window.addEventListener('resize', () => this.queueSourceLineNumberAlignment());
        (this.root.querySelector('#reader-page-filter') as HTMLInputElement).addEventListener('input', event => {
            this.renderNavigation((event.target as HTMLInputElement).value);
        });
        this.sourceActions = new ReaderSourceActions({
            getDefinitions: query => this.findDefinitions(query, 7),
            fetchDefinition: index => this.fetchJson<any>('/api/definition?index=' + index),
            renderDefinition: definition => this.renderDefinitionContent(definition),
            locateDefinition: definition => this.locateDefinition(definition),
            canReference: canReferenceReaderInConversation,
            canAdaptFormula: formula => this.formulaLayout?.canAdapt(formula) || false,
            isFormulaAdapted: formula => this.formulaLayout?.isAdapted(formula) || false,
            toggleFormulaLayout: formula => this.formulaLayout?.toggle(formula) || Promise.resolve(),
            canCompare: location => !this.readingOnly && this.changeNavigation.canCompare(location),
            compare: (location, trigger) => this.changeNavigation.openComparison(location, trigger),
            rememberDraftSource: location => {
                const page = this.page;
                if (page?.page.documentMode !== 'draft' || page.filePath !== location.filePath || !page.sourceHash) return;
                this.manuscriptSource = { filePath: location.filePath, startLine: location.startLine, endLine: location.endLine, sourceHash: page.sourceHash };
                this.reportLive(this.uiLanguage === 'zh' ? '已选出处。在正文页打开「来源与例证」即可保存。' : 'Source selected. Open Sources and examples on the manuscript page to save it.');
            },
            reference: async (location, markdown) => {
                try {
                    const page = this.page, projectId = this.state?.projectId;
                    if (!page || page.filePath !== location.filePath) throw new Error('The reference page has changed.');
                    const context = this.desktop ? { projectRoot: this.state?.rootPath || '' } : await this.fetchJson<{ projectRoot: string }>('/api/plugin-context');
                    if (page !== this.page || projectId !== this.state?.projectId) throw new Error('The reference page has changed.');
                    await referenceReaderInConversation([readerReference({ source: page.content,
                        projectRoot: context.projectRoot, title: page.page?.title || location.filePath }, location, markdown)]);
                    this.reportLive(this.dictionary().referenceAdded);
                } catch (error) {
                    this.reportLive(this.dictionary().sourceActionFailed);
                    throw error;
                }
            },
            canTemporaryDiscussion: () => !!this.desktop && !!this.state?.rootPath,
            temporaryDiscussion: async (location, markdown) => {
                const page = this.page, root = this.state?.rootPath;
                if (!this.desktop || !page || page.filePath !== location.filePath || !root) throw new Error('The reference page has changed.');
                this.desktop.openTemporaryDiscussion([readerReference({ source: page.content, projectRoot: root,
                    title: page.page?.title || location.filePath }, location, markdown)]);
            },
            canSeminar: () => !!this.desktop && !!this.state?.rootPath && !this.readingOnly,
            seminar: async (location, markdown) => {
                const page = this.page;
                if (!this.desktop || !page || page.filePath !== location.filePath || this.readingOnly) throw new Error('The seminar source page changed.');
                const text = readerReferenceMarkdown(page.content, location, markdown);
                if (text.length > this.desktop.seminarSourceLimit) {
                    const message = this.uiLanguage === 'zh' ? '所选内容过长，请缩小研讨选区。' : 'Select a smaller passage for the seminar.';
                    this.reportLive(message); throw new Error(message);
                }
                await this.desktop.openSeminar({ ...location, title: (page.page?.title || location.filePath).slice(0, 200), text });
            },
            labels: () => {
                const dictionary = this.dictionary();
                return {
                    copyLatex: dictionary.copyLatex,
                    adaptFormula: dictionary.adaptFormula,
                    restoreFormula: dictionary.restoreFormula,
                    adaptingFormula: dictionary.adaptingFormula,
                    comparePrevious: dictionary.comparePrevious,
                    draftSource: this.page?.page.documentMode === 'draft' ? this.uiLanguage === 'zh' ? '记为出处' : 'Use as source' : undefined,
                    copySelectedMarkdown: dictionary.copySelectedMarkdown,
                    copySourceLines: dictionary.copySourceLines,
                    lookupDefinition: dictionary.lookupDefinition,
                    locate: dictionary.jump,
                    copied: dictionary.copied,
                    noDefinitions: dictionary.noDefinitions,
                    refineDefinitionQuery: dictionary.refineDefinitionQuery,
                    reference: this.desktop ? (this.uiLanguage === 'zh' ? '加入主会话' : 'Add to main conversation') : dictionary.reference,
                    failed: dictionary.sourceActionFailed,
                    referenceUnavailable: dictionary.referenceUnavailable,
                    temporaryDiscussion: this.uiLanguage === 'zh' ? '临时讨论' : 'Temporary discussion',
                    seminar: this.uiLanguage === 'zh' ? '开启研讨会' : 'Open seminar'
                };
            }
        });
        this.recallPopover = new ReaderRecallPopover({
            fetchRecall: id => this.fetchJson<any>('/api/recall?id=' + encodeURIComponent(id)),
            renderRecall: recall => renderFormalMarkdown(this.markdown, recall.content || '', this.renderOptions(recall.filePath, recall.labels || {})),
            labels: () => ({ recall: this.dictionary().recall })
        });
        this.dependencyPopover = new ReaderDependencyPopover({
            markerFor: id => this.page?.dependencyMarkers?.[id],
            openTarget: target => this.openDependencyTarget(target.filePath, target.id),
            labels: () => {
                const dictionary = this.dictionary();
                return {
                    dependencyTitle: kind => kind === 'remark' ? dictionary.remarkDependency : dictionary.statementDependency,
                    upstream: dictionary.upstreamDependencies,
                    downstream: dictionary.downstreamDependencies,
                    noUpstream: dictionary.noUpstreamDependencies,
                    noDownstream: dictionary.noDownstreamDependencies,
                    otherFormalReferences: dictionary.otherFormalReferences
                };
            }
        });
        this.leanReview = new ReaderLeanReview(this.main, {
            context: () => ({ projectId: this.state?.projectId || '', filePath: this.currentPath,
                language: this.uiLanguage, manuscriptLanguage: this.state?.language || 'zh', token: this.state?.requestToken || '', revision: this.state?.revision || 0 }),
            request: readerFetch,
            renderProse: source => renderFormalMarkdown(this.markdown, source.content, this.renderOptions(source.filePath)),
            mountProse: container => {
                container.lang = this.state?.language || 'zh';
                const figures = mountReaderFigures(container, () => this.uiLanguage);
                const assets = mountReaderAssets(container);
                const diagrams = mountReaderMermaid(container, readerPreferences);
                return () => { figures(); assets(); diagrams(); };
            },
            locate: source => {
                this.desktop?.enteredMode('manuscript');
                this.leanReview.close(false);
                void this.openPage(source.filePath, 'push', '', false, { line: source.startLine });
            },
            navigatePage: filePath => this.openPage(filePath, 'push', '', false, undefined, false, true),
            canAssist: canReferenceReaderInConversation,
            assist: referenceReaderInConversation,
            activated: (id, filePath) => this.desktop?.enteredMode('lean', id, filePath),
            closed: () => this.desktop?.enteredMode('manuscript'),
            queueContainer: () => this.desktop ? this.root.querySelector<HTMLElement>('#desktop-lean-queue') || undefined : undefined,
            aiReview: () => this.desktop?.leanAiReview,
            report: message => this.reportLive(message)
        });
        this.root.querySelector('#reader-lean-review')?.addEventListener('click', event => {
            if (this.desktop) { void this.desktop.selectMode('lean'); return; }
            this.prepareToolbarView('lean'); void this.leanReview.openPageQueue(event.currentTarget as HTMLElement);
        });
        this.leanPopover = new ReaderLeanPopover({
            fetchAnchor: id => this.fetchJson<ReaderLeanAnchorPayload>('/api/lean?id=' + encodeURIComponent(id)),
            openReview: (id, marker) => {
                this.desktop?.enteredMode('lean', id, this.currentPath);
                this.clearDesktopSecondary();
                this.prepareToolbarView('lean'); void this.leanReview.open(id, marker, undefined, !!this.desktop);
            },
            labels: () => {
                const dictionary = this.dictionary();
                return {
                    title: dictionary.leanAlignment,
                    openReview: dictionary.leanReview,
                    loading: dictionary.leanLoading,
                    unavailable: dictionary.leanUnavailable,
                    contract: dictionary.leanContract,
                    build: dictionary.leanBuild,
                    dependencies: dictionary.leanDependencies,
                    declarations: dictionary.leanDeclarations,
                    markdownOnly: dictionary.leanMarkdownOnly,
                    leanOnly: dictionary.leanOnly,
                    none: dictionary.leanNone,
                    status: (kind, value) => leanStatusLabel(this.uiLanguage, kind, value)
                };
            }
        });
        this.archive = new ReaderArchive(() => ({ language: this.uiLanguage, manuscriptLanguage: this.state?.language || 'zh', currentPath: this.currentPath, token: this.state?.requestToken || '', project: this.state?.projectId || '' }));
        this.root.querySelector('#reader-archive')?.addEventListener('click', () => { if (this.desktop) this.desktop.selectEdition('archive'); else { this.prepareToolbarView('archive'); void this.archive.open(); } });
        this.publication = new ReaderPublication(() => ({ language: this.uiLanguage, manuscriptLanguage: this.state?.language || 'zh', token: this.state?.requestToken || '', project: this.state?.projectId || '' }));
        this.root.querySelector('#reader-publication')?.addEventListener('click', () => { if (this.desktop) this.desktop.selectEdition('publication'); else { this.prepareToolbarView('publication'); void this.publication.open(); } });
        this.createPage = new ReaderCreatePage(this.root.querySelector<HTMLButtonElement>('#reader-create-page')!, {
            context: () => ({ projectId: this.state?.projectId || null, requestToken: this.state?.requestToken,
                language: this.uiLanguage, manuscriptLanguage: this.state?.language || 'zh', currentPath: this.currentPath, revision: this.state?.revision }),
            request: readerFetch,
            beforeOpen: () => this.prepareToolbarView('create-page'),
            canAssist: canReferenceReaderInConversation,
            assist: referenceReaderInConversation,
            openPage: async (filePath, isCurrent) => {
                const projectId = this.state?.projectId, token = this.state?.requestToken;
                const state = await this.fetchJson<ReaderState>('/api/state');
                if (!isCurrent() || projectId !== this.state?.projectId || token !== this.state?.requestToken
                    || state.projectId !== projectId || state.requestToken !== token
                    || !state.pages.some(page => page.filePath === filePath)) return false;
                this.applyState(state);
                await this.openPage(filePath, 'push'); return true;
            },
            report: message => this.reportLive(message)
        });
        this.toolbarPanel = new ReaderToolbarPanel(() => ({ close: this.dictionary().close }));
        this.revisionReview = new ReaderRevisionReviewPanel({
            context: () => !this.readingOnly && this.state?.projectId && this.state.requestToken ? {
                project: this.state.projectId, token: this.state.requestToken, filePath: this.page?.filePath, language: this.uiLanguage
            } : undefined,
            request: readerFetch,
            highlights: () => this.uncommitted.revisionHighlights(),
            setBaseline: base => this.uncommitted.setReviewBase(base),
            pages: () => this.state?.pages || [],
            locate: (filePath, line) => {
                if (this.desktop?.mode === 'revision') {
                    if (filePath === this.currentPath && line) this.scrollToSourceLocation({ line });
                    else if (filePath !== this.currentPath) void this.openPage(filePath, 'push', '', false, line ? { line } : undefined);
                    return;
                }
                if (line && filePath === this.page?.filePath) {
                    this.toolbarPanel.close();
                    this.scrollToSourceLocation({ line });
                    return;
                }
                void this.openPage(filePath, 'push', '', false, line ? { line } : undefined, !line)
                    .catch(error => this.reportLive(error instanceof Error ? error.message : String(error)));
            },
            leanBuild: id => {
                const marker = this.page?.dependencyMarkers?.[id];
                if (!marker?.leanDeclarationCount) return undefined;
                return 'Lean · ' + leanStatusLabel(this.uiLanguage, 'build', marker.leanStatus?.build);
            },
            openLean: id => {
                this.desktop?.enteredMode('lean', id, this.currentPath);
                this.clearDesktopSecondary();
                this.prepareToolbarView('lean');
                void this.leanReview.open(id, this.root.querySelector<HTMLElement>('#reader-lean-review') || undefined, undefined, !!this.desktop);
            },
            canCompare: () => !!this.uncommitted.targets().length,
            compare: trigger => { void this.changeNavigation.compareFirstChange(trigger); },
            close: () => { if (this.desktop?.mode === 'revision') void this.desktop.selectMode('manuscript'); else this.toolbarPanel.close(true); },
            reposition: () => this.toolbarPanel.reposition()
        });
        this.propositionReview = new ReaderPropositionReview({
            labels: () => {
                const dictionary = this.dictionary();
                return {
                    graphTitle: dictionary.propositionReviewGraphTitle,
                    graphHint: dictionary.propositionReviewGraphHint,
                    empty: dictionary.propositionReviewEmpty,
                    hub: dictionary.propositionReviewHub,
                    linked: dictionary.propositionReviewLinked,
                    terminal: dictionary.propositionReviewTerminal,
                    isolated: dictionary.propositionReviewIsolated,
                    terminalPropositions: dictionary.propositionReviewTerminalPropositions,
                    terminalPropositionSummary: dictionary.propositionReviewTerminalPropositionSummary,
                    terminalPropositionHint: dictionary.propositionReviewTerminalPropositionHint,
                    nodeLabel: dictionary.propositionReviewNodeLabel
                };
            },
            openProposition: id => this.openCurrentProposition(id)
        });
        this.symbolAudit = new ReaderSymbolAudit();
        this.symbolAuditReport = new ReaderSymbolAuditReportView();
        let interfaceLanguage = this.uiLanguage;
        const disposePreferences = readerPreferences.subscribe(snapshot => {
            this.toolbarMenu.updatePreferences();
            if (snapshot.language === interfaceLanguage) return;
            interfaceLanguage = snapshot.language;
            this.updateInterfaceLanguage();
        });
        this.disposePreferences = disposePreferences;
        window.addEventListener('pagehide', event => { if (!event.persisted) { disposePreferences(); this.disposeMermaid?.(); this.plainNavigation?.reset(); } });
        this.updateToolbarLabels();

    }

    private get readingOnly(): boolean { return this.state?.mode === 'reading'; }
    private navigationFilterLabel(): string {
        if (this.readingOnly) return this.uiLanguage === 'en' ? 'Filter documents' : '筛选文档';
        if (this.desktop?.mode === 'drafts') return this.uiLanguage === 'en' ? 'Filter drafts' : '筛选草稿';
        return this.dictionary().search;
    }

    private get uiLanguage(): Language { return readerPreferences.snapshot().language; }

    private dictionary() {
        return readerWords(() => words[this.uiLanguage]);
    }

    private updateInterfaceLanguage(): void {
        this.updateToolbarLabels();
        this.archive?.contextChanged();
        this.publication?.contextChanged();
        this.leanReview?.contextChanged();
        this.formulaLayout?.setLanguage(this.uiLanguage);
        this.uncommitted?.updateLanguage();
        this.fullSearch?.contextChanged(); this.changeNavigation?.update();
        this.documentHistory?.update();
        if (this.readingOnly) this.plainNavigation?.render((this.root.querySelector('#reader-page-filter') as HTMLInputElement)?.value || '');
        if (this.symbolAuditReportOpen) { this.article.lang = this.uiLanguage; document.title = this.dictionary().symbolAuditOpenReport + ' — Math Workspace'; }
        refreshReaderLabels(document.body);
        this.toolbarPanel?.reposition();
    }

    private async fetchJson<T>(url: string): Promise<T> {
        const response = await readerFetch(url, {
            cache: 'no-store',
            headers: (url === '/api/document-state' || url.startsWith('/api/symbol-audit')) && this.state?.requestToken
                ? { 'x-math-workspace-token': this.state.requestToken }
                : undefined
        });
        if (!response.ok) throw new Error(await response.text());
        return response.json() as Promise<T>;
    }

    private async postJson<T>(url: string, value: unknown = {}): Promise<T> {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (url.startsWith('/api/symbol-audit') && this.state?.requestToken) {
            headers['x-math-workspace-token'] = this.state.requestToken;
        }
        if ((url === '/api/document-state' || url === '/api/projects/recent/remove' || url === '/api/projects/close' || url === '/api/reading/only') && this.state?.requestToken) {
            headers['x-math-workspace-token'] = this.state.requestToken;
        }
        const response = await readerFetch(url, {
            method: 'POST',
            cache: 'no-store',
            headers,
            body: JSON.stringify(value)
        });
        if (!response.ok) throw new Error(await response.text());
        return response.json() as Promise<T>;
    }

    private async deleteJson<T>(url: string): Promise<T> {
        const headers: Record<string, string> = {};
        if (url.startsWith('/api/symbol-audit') && this.state?.requestToken) {
            headers['x-math-workspace-token'] = this.state.requestToken;
        }
        const response = await readerFetch(url, { method: 'DELETE', cache: 'no-store', headers });
        if (!response.ok) throw new Error(await response.text());
        return response.json() as Promise<T>;
    }

    private async refreshState(): Promise<void> {
        this.applyState(await this.fetchJson<ReaderState>('/api/state'));
    }

    private async readerLaunchChanged(event: ReaderLaunchEvent): Promise<void> {
        if (event.phase === 'opening') {
            this.openingSelection = true;
            this.pageRequestId++;
            this.pageAnalysis.cancel();
            this.root.setAttribute('aria-busy', 'true');
            readerText(this.liveStatus, () => this.uiLanguage === 'en' ? 'Opening selected source…' : '正在打开所选来源…');
            return;
        }
        this.openingSelection = false;
        this.root.removeAttribute('aria-busy');
        if (event.phase === 'error') {
            readerText(this.liveStatus, () => (this.uiLanguage === 'en' ? 'Could not open the selected source. ' : '未能打开所选来源。') + (event.message || ''));
            return;
        }
        this.pageRequestId++;
        this.page = undefined; this.currentPath = '';
        this.pageHistory = []; this.historyIndex = -1;
        this.selectedPagePaths = []; this.selectionAnchorPath = '';
        this.disposeMermaid?.();
        this.article.replaceChildren(); this.pageTitle.replaceChildren();
        this.root.querySelector('.reader-shell')?.classList.remove('is-project-launcher');
        this.applyState(event.state as ReaderState);
        this.liveStatus.textContent = '';
        if (!this.state?.available) { this.renderProjectLauncher(); return; }
        try { await this.openInitialPage(); this.installRealtimeUpdates(); }
        catch (error) { this.reportLive(error instanceof Error ? error.message : String(error)); }
    }

    private applyState(state: ReaderState): void {
        const projectChanged = this.state?.projectId !== state.projectId;
        if (projectChanged && this.desktop) this.clearDesktopSecondary();
        this.pageAnalysis?.cancel();
        if (projectChanged || this.state?.requestToken !== state.requestToken) this.uncommitted?.bind();
        const formulaContextChanged = projectChanged || this.state?.requestToken !== state.requestToken || this.state?.language !== state.language;
        if (this.toolbarPanel?.isActive('chapters')) this.toolbarPanel.close(this.titleNavigationHasFocus());
        if (projectChanged || this.state?.requestToken !== state.requestToken) {
            this.manuscriptSource = undefined;
            this.revisionReview?.reset();
            if (this.toolbarPanel?.isActive('revision-review')) this.toolbarPanel.close();
            if (this.toolbarPanel?.isActive('relations')) this.toolbarPanel.close();
        }
        if (projectChanged) this.toolbarMenu?.close();
        if (projectChanged || this.state?.mode !== state.mode) this.plainNavigation?.reset();
        if (formulaContextChanged) this.formulaLayout?.dispose();
        this.state = state;
        this.sourceContext?.bind(state.rootPath);
        if (this.readingOnly) this.uncommitted?.setEnabled(false);
        if (this.readingOnly && projectChanged && window.innerWidth <= 700) this.setNavigationCollapsed(true, false);
        this.uncommitted?.bindProject(!this.readingOnly && state.projectId ? { project: state.projectId, token: state.requestToken || '', revision: state.revision } : undefined);
        this.changeNavigation?.update();
        if (formulaContextChanged && !projectChanged && this.page && !this.symbolAuditReportOpen) this.mountArticleFormulaLayout();
        this.archive?.contextChanged();
        this.publication?.contextChanged();
        this.leanReview?.contextChanged();
        this.createPage?.contextChanged();
        this.fullSearch?.contextChanged();
        const dictionary = this.dictionary();
        readerAttribute((this.root.querySelector('#reader-page-filter') as HTMLInputElement), 'placeholder', () => this.navigationFilterLabel());
        this.renderNavigation((this.root.querySelector('#reader-page-filter') as HTMLInputElement).value);
        this.updateToolbarLabels();
        readerViewStateChanged();
        this.desktop?.sync();
        if (!projectChanged) this.bindPageAnalysis();
    }

    private renderProjectLauncher(message: string | (() => string) = ''): void {
        this.pageAnalysis?.cancel();
        this.uncommitted?.bind();
        this.formulaLayout?.dispose();
        this.disposeMermaid?.();
        const shell = this.root.querySelector('.reader-shell') as HTMLElement;
        shell.classList.add('is-project-launcher');
        this.article.replaceChildren();
        const dictionary = this.dictionary();
        const panel = document.createElement('section');
        panel.className = 'reader-project-launcher';
        const title = document.createElement('h1');
        readerText(title, () => this.dictionary().projectLauncherTitle);
        const description = document.createElement('p');
        readerText(description, () => this.state?.configurationError ? (this.uiLanguage === 'en' ? 'The project configuration could not be read. You can open the documents in reading mode.' : '项目配置无法读取。可以先以阅读模式打开文档。') : (typeof message === 'function' ? message() : message) || this.dictionary().projectLauncherDescription);
        const choose = document.createElement('button');
        choose.type = 'button';
        choose.className = 'reader-project-choose';
        choose.dataset.projectPicker = 'true';
        readerText(choose, () => this.dictionary().chooseProject);
        const recentHeading = document.createElement('h2');
        readerText(recentHeading, () => this.dictionary().recentProjects);
        const recent = document.createElement('div');
        recent.className = 'reader-recent-projects';
        const projects = this.state?.recentProjects || [];
        if (!projects.length) {
            const empty = document.createElement('p');
            empty.className = 'reader-project-empty';
            readerText(empty, () => this.dictionary().noRecentProjects);
            recent.append(empty);
        } else {
            projects.forEach(project => {
                const row = document.createElement('div'); row.className = 'reader-recent-project';
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'reader-recent-project-open';
                button.dataset.recentProject = String(project.index);
                if (project.id) button.dataset.recentProjectId = project.id;
                const name = document.createElement('strong');
                name.textContent = project.rootName;
                const opened = document.createElement('span');
                const date = new Date(project.openedAt);
                opened.textContent = Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
                button.append(name, opened);
                row.append(button);
                if (project.id) {
                    const remove = readerIconAction('x', ''); remove.classList.add('reader-recent-project-remove');
                    remove.dataset.removeRecentProject = project.id;
                    readerAttribute(remove, 'aria-label', () => this.dictionary().removeRecentProject(project.rootName));
                    readerAttribute(remove, 'data-reader-tooltip', () => this.dictionary().removeRecentProject(project.rootName));
                    row.append(remove);
                }
                recent.append(row);
            });
        }
        if (this.state?.configurationError) {
            const detail = document.createElement('pre'); detail.className = 'reader-configuration-error'; detail.textContent = this.state.configurationError;
            const read = document.createElement('button'); read.type = 'button'; read.className = 'reader-project-choose'; read.dataset.readingOnly = 'true';
            readerText(read, () => this.uiLanguage === 'en' ? 'Open in reading mode' : '仅阅读'); panel.append(title, description, detail, read, choose);
        } else panel.append(title, description, choose, recentHeading, recent);
        this.article.append(panel);
    }

    private recentProjectRemovalPending = false;
    private async removeRecentProject(button: HTMLButtonElement): Promise<void> {
        const id = button.dataset.removeRecentProject, state = this.state;
        if (!id || !state || this.recentProjectRemovalPending) return;
        this.recentProjectRemovalPending = true;
        const index = state.recentProjects?.findIndex(project => project.id === id) ?? 0;
        this.article.querySelectorAll<HTMLButtonElement>('[data-remove-recent-project]').forEach(item => { item.disabled = true; });
        const current = () => this.state === state && !!this.article.querySelector('.reader-project-launcher');
        try {
            const result = await this.postJson<Pick<ReaderState, 'recentProjects'>>('/api/projects/recent/remove', { id });
            if (!current()) return;
            state.recentProjects = result.recentProjects || [];
            this.renderProjectLauncher();
            const remaining = this.article.querySelectorAll<HTMLButtonElement>('[data-remove-recent-project]');
            (remaining[Math.min(Math.max(0, index), remaining.length - 1)] || this.article.querySelector<HTMLButtonElement>('[data-project-picker]'))?.focus();
        } catch {
            if (current()) {
                this.renderProjectLauncher(() => this.dictionary().removeRecentProjectFailed);
                this.article.querySelector<HTMLButtonElement>(`[data-remove-recent-project="${id}"]`)?.focus();
            }
        } finally { this.recentProjectRemovalPending = false; }
    }

    private async chooseProject(url: string, value: unknown = {}): Promise<void> {
        if (this.projectSelectionPending) return;
        this.projectSelectionPending = true;
        try {
            const state = await this.postJson<ReaderState>(url, value);
            const unchanged = !!state.available && !!this.state?.available && state.rootPath === this.state.rootPath && state.mode === this.state.mode;
            if (unchanged) { this.applyState(state); return; }
            ++this.pageRequestId;
            this.page = undefined;
            this.currentPath = '';
            this.selectedPagePaths = []; this.selectionAnchorPath = '';
            this.pageHistory = [];
            this.historyIndex = -1;
            readerHistory('replace', {}, window.location.pathname);
            this.applyState(state);
            if (!state.available) {
                this.renderProjectLauncher(url === '/api/projects/pick' && !state.configurationError ? () => this.dictionary().projectSelectionCancelled : '');
                return;
            }
            this.root.querySelector('.reader-shell')?.classList.remove('is-project-launcher');
            await this.openInitialPage();
            this.installRealtimeUpdates();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (this.state?.available) this.reportLive(message); else this.renderProjectLauncher(message);
        } finally { this.projectSelectionPending = false; }
    }

    private updateExpandReaderButton(): void {
        const button = this.root.querySelector<HTMLElement>('#reader-expand');
        if (!button) return;
        const browser = readerExpansionTarget() === 'browser';
        const label = this.uiLanguage === 'en' ? (browser ? 'Read in browser' : 'Full screen') : (browser ? '在浏览器阅读' : '全屏阅读');
        replaceReaderButtonIcon(button, 'expand'); button.dataset.readerTooltip = label; button.setAttribute('aria-label', label);
    }

    private updateToolbarLabels(): void {
        const dictionary = this.dictionary();
        this.toolbarMenu?.updateLabels();
        if (this.desktop) {
            const display = this.root.querySelector<HTMLElement>('#reader-display-tools');
            if (display) {
                const label = this.uiLanguage === 'zh' ? '阅读显示' : 'Reading display';
                display.dataset.readerTooltip = label; display.setAttribute('aria-label', label);
            }
        }
        readerAttribute(this.root.querySelector('#reader-sidebar'), 'aria-label', () => this.readingOnly ? (this.uiLanguage === 'en' ? 'Document navigation' : '文档导航') : this.dictionary().projectNavigation);
        const filter = this.root.querySelector<HTMLInputElement>('#reader-page-filter');
        if (filter) { readerAttribute(filter, 'placeholder', () => this.navigationFilterLabel()); readerAttribute(filter, 'aria-label', () => this.navigationFilterLabel()); }
        const filterLabel = this.root.querySelector('.reader-filter .sr-only');
        if (filterLabel) readerText(filterLabel, () => this.navigationFilterLabel());
        this.createPage?.contextChanged();
        readerAttribute(this.root.querySelector('.reader-tools'), 'aria-label', () => this.dictionary().readerTools);
        this.updateExpandReaderButton();
        const back = this.root.querySelector('#reader-back') as HTMLElement;
        const forward = this.root.querySelector('#reader-forward') as HTMLElement;
        back.dataset.tooltip = dictionary.back;
        readerAttribute(back, 'aria-label', () => this.dictionary().back);
        forward.dataset.tooltip = dictionary.forward;
        readerAttribute(forward, 'aria-label', () => this.dictionary().forward);
        this.root.querySelectorAll<HTMLElement>('[data-panel]').forEach(button => {
            const panel = button.dataset.panel || '';
            const view = (panel === 'symbol-audit' ? 'symbolAudit' : panel) as keyof typeof dictionary;
            const label = typeof dictionary[view] === 'string' ? dictionary[view] : '';
            button.dataset.readerTooltip = label;
            button.setAttribute('aria-label', label);
        });
        const fontSize = this.root.querySelector('.reader-type-control') as HTMLElement;
        readerAttribute(fontSize, 'aria-label', () => this.dictionary().fontSize);
        const decrease = this.root.querySelector<HTMLElement>('[data-font-size="-1"]') as HTMLElement;
        const increase = this.root.querySelector<HTMLElement>('[data-font-size="1"]') as HTMLElement;
        decrease.dataset.readerTooltip = dictionary.decreaseFont;
        delete decrease.dataset.tooltip;
        readerAttribute(decrease, 'aria-label', () => this.dictionary().decreaseFont);
        increase.dataset.readerTooltip = dictionary.increaseFont;
        delete increase.dataset.tooltip;
        readerAttribute(increase, 'aria-label', () => this.dictionary().increaseFont);
        this.updateNavigationToggle();
        this.updateSourceLineNumberToggle();
        const leanReviewButton = this.root.querySelector<HTMLButtonElement>('#reader-lean-review');
        if (leanReviewButton) {
            replaceReaderButtonIcon(leanReviewButton, 'lean-compare');
        }
        const archiveButton = this.root.querySelector<HTMLButtonElement>('#reader-archive');
        if (archiveButton) {
            const label = dictionary.versionHistory;
            archiveButton.setAttribute('aria-label', label);
            archiveButton.dataset.readerTooltip = label;
        }
        const publicationButton = this.root.querySelector<HTMLButtonElement>('#reader-publication');
        if (publicationButton) {
            const label = dictionary.pdfPublication;
            publicationButton.setAttribute('aria-label', label);
            publicationButton.dataset.readerTooltip = label;
            publicationButton.disabled = !this.state?.projectId;
        }
        this.updateDraftToolbarAvailability();
        this.toolbarMenu?.refreshFocus();
    }

    private updateDraftToolbarAvailability(): void {
        const selectors = '#reader-create-page, #reader-lean-review, [data-tool-menu="reference"], [data-tool-menu="review"], [data-tool-menu="edition"], #reader-uncommitted';
        this.root.querySelectorAll<HTMLButtonElement>(selectors).forEach(button => { button.hidden = this.readingOnly; button.disabled = this.readingOnly; });
        this.root.classList.toggle('is-reading-mode', this.readingOnly);
        if (this.readingOnly) { this.toolbarMenu?.refreshFocus(); return; }
        const isDraft = this.page?.page.documentMode === 'draft';
        const unavailablePanels = new Set(['definitions', 'symbols', 'propositions', 'symbol-audit']);
        const dictionary = this.dictionary();
        const leanReviewButton = this.root.querySelector<HTMLButtonElement>('#reader-lean-review');
        if (leanReviewButton) {
            leanReviewButton.disabled = isDraft || !this.currentPath;
            const label = isDraft ? dictionary.draftFormalToolsUnavailable : dictionary.leanReview;
            leanReviewButton.dataset.readerTooltip = label; leanReviewButton.setAttribute('aria-label', label);
        }
        this.root.querySelectorAll<HTMLButtonElement>('[data-panel]').forEach(button => {
            const panel = button.dataset.panel || '';
            const needsProject = (panel === 'revision-review' || panel === 'relations') && !this.state?.projectId;
            const unavailable = needsProject || isDraft && unavailablePanels.has(panel);
            button.disabled = unavailable;
            button.classList.toggle('is-unavailable', unavailable);
            const titleKey = panel === 'symbol-audit' ? 'symbolAudit' : panel === 'revision-review' ? 'revisionReview' : panel;
            const candidate = dictionary[titleKey as keyof typeof dictionary];
            const label = needsProject ? dictionary.chooseProject : unavailable
                ? dictionary.draftFormalToolsUnavailable
                : (typeof candidate === 'string' ? candidate : panel);
            button.dataset.readerTooltip = label;
            button.setAttribute('aria-label', label);
        });
        this.toolbarMenu?.refreshFocus();
    }

    private updateFontSize(value: number, persist = true): void {
        this.fontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, value));
        this.root.style.setProperty('--reader-font-size', this.fontSize + 'px');
        const output = this.root.querySelector('#reader-font-size') as HTMLOutputElement | null;
        if (output) output.textContent = this.fontSize + 'px';
        const decrease = this.root.querySelector<HTMLButtonElement>('[data-font-size="-1"]');
        const increase = this.root.querySelector<HTMLButtonElement>('[data-font-size="1"]');
        if (decrease) decrease.disabled = this.fontSize <= MIN_FONT_SIZE;
        if (increase) increase.disabled = this.fontSize >= MAX_FONT_SIZE;
        this.toolbarMenu?.refreshFocus();
        this.queueSourceLineNumberAlignment();
        if (!persist) return;
        try {
            localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(this.fontSize));
        } catch (_error) {
            // A restrictive browser context can disable persistence without affecting reading.
        }
    }

    private setNavigationCollapsed(value: boolean, persist = true): void {
        this.navigationCollapsed = value;
        this.root.querySelector('.reader-shell')?.classList.toggle('is-navigation-collapsed', value);
        this.updateNavigationToggle();
        this.queueSourceLineNumberAlignment();
        if (!persist) return;
        try {
            localStorage.setItem(NAVIGATION_STORAGE_KEY, String(value));
        } catch (_error) {
            // Navigation remains usable when browser storage is unavailable.
        }
    }

    private updateNavigationToggle(): void {
        const toggle = this.root.querySelector('#reader-navigation-toggle') as HTMLButtonElement | null;
        if (!toggle) return;
        const label = this.readingOnly ? this.uiLanguage === 'en' ? (this.navigationCollapsed ? 'Show document navigation' : 'Hide document navigation') : (this.navigationCollapsed ? '显示文档导航' : '隐藏文档导航') : this.navigationCollapsed ? this.dictionary().showNavigation : this.dictionary().hideNavigation;
        toggle.dataset.tooltip = label;
        toggle.setAttribute('aria-label', label);
        toggle.setAttribute('aria-expanded', String(!this.navigationCollapsed));
        replaceReaderButtonIcon(toggle, this.navigationCollapsed ? 'navigation-open' : 'navigation-close', 18);
    }

    private setSourceLineNumbers(value: boolean, persist = true): void {
        this.sourceLineNumbersVisible = value;
        this.article.classList.toggle('shows-source-line-numbers', value);
        this.updateSourceLineNumberToggle();
        this.queueSourceLineNumberAlignment();
        if (!persist) return;
        try {
            localStorage.setItem(SOURCE_LINE_NUMBERS_STORAGE_KEY, String(value));
        } catch (_error) {
            // The in-memory view remains usable when browser storage is unavailable.
        }
    }

    private updateSourceLineNumberToggle(): void {
        const toggle = this.root.querySelector<HTMLButtonElement>('#reader-line-numbers');
        if (!toggle) return;
        const label = this.sourceLineNumbersVisible
            ? this.dictionary().hideSourceLineNumbers
            : this.dictionary().showSourceLineNumbers;
        toggle.dataset.readerTooltip = label;
        toggle.setAttribute('aria-label', label);
        toggle.setAttribute('aria-checked', String(this.sourceLineNumbersVisible));
        toggle.classList.toggle('is-active', this.sourceLineNumbersVisible);
    }

    private queueSourceLineNumberAlignment(): void {
        if (!this.sourceLineNumbersVisible && !this.article.querySelector('.has-uncommitted-change, .has-uncommitted-deletion')) return;
        if (this.sourceLineNumberAlignmentFrame) cancelAnimationFrame(this.sourceLineNumberAlignmentFrame);
        this.sourceLineNumberAlignmentFrame = requestAnimationFrame(() => {
            this.sourceLineNumberAlignmentFrame = 0;
            const articleBounds = this.article.getBoundingClientRect();
            const articleStyles = getComputedStyle(this.article);
            const contentLeft = articleBounds.left + (Number.parseFloat(articleStyles.paddingLeft) || 0);
            this.article.querySelectorAll<HTMLElement>('.reader-source-line-entry, .has-uncommitted-change, .has-uncommitted-deletion').forEach(element => {
                const indent = Math.max(0, element.getBoundingClientRect().left - contentLeft);
                const elementLineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 0;
                const markerLineHeight = Number.parseFloat(getComputedStyle(element, '::before').lineHeight) || 0;
                const firstLineTop = Math.max(0, (elementLineHeight - markerLineHeight) / 2);
                element.style.setProperty('--reader-source-line-indent', indent.toFixed(2) + 'px');
                element.style.setProperty('--reader-source-line-top', firstLineTop.toFixed(2) + 'px');
            });
        });
    }

    private draftCollectionKey(collectionId: string, groupId?: string): string {
        const project = this.state?.projectId || this.state?.rootName || '';
        return groupId === undefined ? project + ':' + collectionId : JSON.stringify([project, collectionId, groupId]);
    }

    private setDraftCollectionCollapsed(collectionId: string, value: boolean, groupId?: string): void {
        const key = this.draftCollectionKey(collectionId, groupId);
        if (this.desktop?.mode === 'drafts') this.desktop.setDraftGroupCollapsed(key, value);
        else {
            if (value) this.expandedDraftCollections.delete(key);
            else this.expandedDraftCollections.add(key);
            try {
                localStorage.setItem(DRAFT_COLLECTIONS_STORAGE_KEY, JSON.stringify([...this.expandedDraftCollections].sort()));
            } catch (_error) {
                // The in-memory setting still works in restricted browser contexts.
            }
        }
        const filter = this.root.querySelector('#reader-page-filter') as HTMLInputElement | null;
        this.renderNavigation(filter?.value || '');
        const toggles = this.root.querySelectorAll<HTMLButtonElement>('[data-draft-collection-toggle]');
        [...toggles].find(toggle => toggle.dataset.draftCollectionToggle === collectionId && toggle.dataset.draftGroupId === groupId)?.focus();
    }
    private pageForPath(filePath: string): ReaderPage | undefined {
        return this.state?.pages.find(page => page.filePath === filePath);
    }

    private defaultPagePath(): string {
        const pages = this.state?.pages || [];
        if (this.desktop?.mode === 'drafts') return pages.find(page => page.documentMode === 'draft')?.filePath || '';
        return pages.find(page => page.documentMode !== 'draft')?.filePath || (this.desktop ? pages[0]?.filePath || '' : '');
    }

    private navigationPages(): ReaderPage[] {
        const pages = this.state?.pages || [];
        if (this.desktop?.mode === 'drafts') return pages.filter(page => page.documentMode === 'draft');
        if (this.desktop?.mode === 'manuscript') return pages.filter(page => page.documentMode !== 'draft');
        return pages;
    }

    private formalSelectedPagePaths(): string[] {
        if (this.readingOnly) return [];
        return this.selectedPagePaths.filter(filePath => this.pageForPath(filePath)?.documentMode !== 'draft');
    }

    private setNavigationSelection(filePaths: string[], anchor = filePaths[0] || ''): void {
        const known = new Set(this.navigationPages().map(page => page.filePath));
        this.selectedPagePaths = [...new Set(filePaths)].filter(filePath => known.has(filePath));
        this.selectionAnchorPath = this.selectedPagePaths.includes(anchor) ? anchor : (this.selectedPagePaths[0] || '');
        this.renderNavigation((this.root.querySelector('#reader-page-filter') as HTMLInputElement | null)?.value || '');
    }

    private selectNavigationPage(filePath: string, event: MouseEvent): void {
        if (!this.state || !this.pageForPath(filePath)) return;
        const additive = event.metaKey || event.ctrlKey;
        let next: string[];
        if (event.shiftKey && this.selectionAnchorPath && this.navigationPages().some(page => page.filePath === this.selectionAnchorPath)) {
            const paths = this.navigationPages().map(page => page.filePath);
            const start = paths.indexOf(this.selectionAnchorPath);
            const end = paths.indexOf(filePath);
            const [from, to] = start <= end ? [start, end] : [end, start];
            const range = paths.slice(from, to + 1);
            next = [this.selectionAnchorPath, ...range.filter(path => path !== this.selectionAnchorPath)];
        } else if (additive) {
            next = this.selectedPagePaths.includes(filePath)
                ? this.selectedPagePaths.filter(path => path !== filePath)
                : [...this.selectedPagePaths, filePath];
            if (next.length === 0) next = [filePath];
            this.selectionAnchorPath = filePath;
        } else {
            next = [filePath];
            this.selectionAnchorPath = filePath;
        }
        this.setNavigationSelection(next, this.selectionAnchorPath || filePath);
        const primary = this.selectedPagePaths[0];
        if (primary && primary !== this.currentPath) void this.openPage(primary, 'push');
    }

    private closeNavigationContextMenu(): void {
        this.navigationContextMenuCleanup?.();
        this.navigationContextMenuCleanup = undefined;
        this.navigationContextMenu?.remove();
        this.navigationContextMenu = undefined;
    }

    private openNavigationContextMenuForPage(filePath: string, clientX: number, clientY: number): void {
        if (!this.selectedPagePaths.includes(filePath)) {
            this.selectionAnchorPath = filePath;
            this.setNavigationSelection([filePath], filePath);
            if (filePath !== this.currentPath) void this.openPage(filePath, 'push');
        }
        this.openNavigationContextMenu(clientX, clientY);
    }

    private openNavigationContextMenu(clientX: number, clientY: number): void {
        if (this.readingOnly) return;
        this.closeNavigationContextMenu();
        const filePaths = this.formalSelectedPagePaths();
        if (filePaths.length === 0) {
            this.reportLive(this.dictionary().documentStageBatchNoFormal);
            return;
        }
        const menu = document.createElement('section');
        menu.className = 'reader-nav-context-menu';
        menu.setAttribute('role', 'menu');
        readerAttribute(menu, 'aria-label', () => this.dictionary().documentStageBatch(filePaths.length));
        const title = document.createElement('div');
        title.className = 'reader-nav-context-menu-title';
        readerText(title, () => this.dictionary().documentStageSelection(filePaths.length));
        menu.append(title);
        const stageBranch = document.createElement('div');
        stageBranch.className = 'reader-nav-context-menu-branch';
        const stageTrigger = document.createElement('button');
        stageTrigger.type = 'button';
        stageTrigger.className = 'reader-nav-context-menu-trigger';
        stageTrigger.setAttribute('role', 'menuitem');
        stageTrigger.setAttribute('aria-haspopup', 'menu');
        stageTrigger.setAttribute('aria-expanded', 'false');
        const stageLabel = document.createElement('span');
        readerText(stageLabel, () => this.dictionary().documentStageMenu);
        stageTrigger.append(stageLabel, readerIcon('chevron-right', 13));
        const stageMenu = document.createElement('div');
        stageMenu.className = 'reader-nav-context-submenu';
        stageMenu.setAttribute('role', 'menu');
        const setStageMenuOpen = (open: boolean) => {
            menu.classList.toggle('is-stage-submenu-open', open);
            stageTrigger.setAttribute('aria-expanded', String(open));
        };
        stageTrigger.addEventListener('click', () => setStageMenuOpen(!menu.classList.contains('is-stage-submenu-open')));
        stageTrigger.addEventListener('mouseenter', () => setStageMenuOpen(true));
        stageTrigger.addEventListener('keydown', event => {
            if (event.key !== 'ArrowRight') return;
            event.preventDefault();
            setStageMenuOpen(true);
            stageMenu.querySelector<HTMLButtonElement>('button')?.focus();
        });
        stageBranch.addEventListener('mouseleave', () => setStageMenuOpen(false));
        DOCUMENT_STAGE_OPTIONS.forEach(({ stage }) => {
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'reader-nav-context-menu-item';
            action.setAttribute('role', 'menuitem');
            action.append(documentStageContent(stage, this.uiLanguage));
            action.addEventListener('click', () => void this.saveNavigationStages(filePaths, stage));
            stageMenu.append(action);
        });
        stageBranch.append(stageTrigger, stageMenu);
        menu.append(stageBranch);
        menu.style.left = clientX + 'px';
        menu.style.top = clientY + 'px';
        document.body.append(menu);
        window.requestAnimationFrame(() => {
            const bounds = menu.getBoundingClientRect();
            menu.style.left = Math.max(8, Math.min(clientX, window.innerWidth - bounds.width - 8)) + 'px';
            menu.style.top = Math.max(8, Math.min(clientY, window.innerHeight - bounds.height - 8)) + 'px';
        });
        const dismissPointer = (event: PointerEvent) => {
            if (!menu.contains(event.target as Node)) this.closeNavigationContextMenu();
        };
        const dismissKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') this.closeNavigationContextMenu();
        };
        document.addEventListener('pointerdown', dismissPointer, true);
        document.addEventListener('keydown', dismissKey);
        this.navigationContextMenu = menu;
        this.navigationContextMenuCleanup = () => {
            document.removeEventListener('pointerdown', dismissPointer, true);
            document.removeEventListener('keydown', dismissKey);
        };
    }

    private async saveNavigationStages(filePaths: string[], stage: 'draft' | 'revising' | 'stable'): Promise<void> {
        this.closeNavigationContextMenu();
        try {
            for (const filePath of filePaths) {
                await this.postJson('/api/document-state', { filePath, stage });
            }
            await this.refreshState();
            const primary = this.selectedPagePaths[0];
            if (primary) await this.openPage(primary, 'replace', '', true);
            this.reportLive(this.dictionary().documentStageBatchSaved(filePaths.length));
        } catch (error: any) {
            this.reportLive(error instanceof Error ? error.message : String(error));
        }
    }

    private installToolbarIcons(): void {
        const icons: Array<[string, ReaderIconName]> = [
            ['#reader-create-page', 'plus'],
            ['#reader-back', 'chevron-left'],
            ['#reader-forward', 'chevron-right'],
            ['[data-panel="contents"]', 'contents']
        ];
        icons.forEach(([selector, icon]) => {
            const button = this.root.querySelector<HTMLElement>(selector);
            if (button) replaceReaderButtonIcon(button, icon);
        });
        this.updateNavigationToggle();
    }

    private renderNavigation(query = ''): void {
        if (!this.state) return;
        if (this.readingOnly) { this.plainNavigation?.render(query); return; }
        const normalized = normalizeQuery(query);
        type NavigationGroup = { key: string; name: string; pages: ReaderPage[] };
        const groups: NavigationGroup[] = [];
        const draftCollections = new Map<string, NavigationGroup>();
        let previousGroup: NavigationGroup | undefined;
        this.navigationPages().filter(page => (
            !normalized || normalizeQuery((page.displayHeading || page.title) + ' ' + page.filePath).includes(normalized)
        )).forEach(page => {
            const book = page.bookTitle || page.bookKey || this.state?.rootName || '';
            const isDraft = page.documentMode === 'draft';
            const groupName = isDraft
                ? (page.documentCollectionTitle || this.dictionary().documentStageDraft)
                : (page.volumeTitle ? book + ' · ' + page.volumeTitle : book);
            const key = isDraft
                ? JSON.stringify(['draft', page.documentCollectionId])
                : JSON.stringify(['formal', page.bookKey, page.volumeKey]);
            let group = isDraft ? draftCollections.get(key) : previousGroup;
            if (!group || group.key !== key) {
                group = { key, name: groupName, pages: [] };
                groups.push(group);
                if (isDraft) draftCollections.set(key, group);
            }
            group.pages.push(page);
            previousGroup = group;
        });

        const navigation = this.root.querySelector('#reader-page-nav') as HTMLElement;
        navigation.replaceChildren();
        groups.forEach(({ pages, name: groupName }) => {
            const isDraftCollection = pages[0].documentMode === 'draft';
            const draftCollectionId = pages[0].documentCollectionId;
            if (isDraftCollection && draftCollectionId) {
                navigation.append(this.renderDraftNavigationGroup(groupName, pages, draftCollectionId, Boolean(normalized)));
                return;
            }
            const group = document.createElement('section');
            group.className = 'reader-nav-group';
            const heading = document.createElement('h2');
            const headingText = document.createElement('span');
            headingText.innerHTML = renderFormalInline(this.markdown, groupName, this.renderOptions('', {}));
            const integrated = pages.filter(page => pageIntegration(page).status === 'managed').length;
            const summaryText = () => isDraftCollection
                ? this.dictionary().draftCollectionSummary(pages.length)
                : this.dictionary().integrationGroupSummary(integrated, pages.length);
            const summary = document.createElement('span');
            summary.className = 'reader-nav-integration-summary';
            readerText(summary, summaryText);
            readerAttribute(summary, 'title', summaryText);
            const allPages = this.state!.pages.filter(page => page.documentMode !== 'draft' && page.bookKey === pages[0].bookKey && page.volumeKey === pages[0].volumeKey);
            const coverage = readerPublicationCoverage(allPages);
            heading.append(headingText);
            if (coverage.published) {
                const badge = document.createElement('span'); badge.className = 'reader-nav-publication';
                readerText(badge, () => readerPublicationCoverageText(coverage, this.uiLanguage));
                readerAttribute(badge, 'title', () => readerPublicationCoverageDescription(coverage, this.uiLanguage));
                readerAttribute(badge, 'aria-label', () => readerPublicationCoverageText(coverage, this.uiLanguage) + ' · ' + readerPublicationCoverageDescription(coverage, this.uiLanguage));
                heading.append(badge);
            }
            heading.append(summary);
            group.append(heading);
            pages.forEach(page => group.append(this.renderNavigationPage(page)));
            navigation.append(group);
        });
        this.renderFileChangeBadges();
    }

    private renderDraftNavigationGroup(name: string, pages: ReaderPage[], collectionId: string, filtering: boolean, groupId?: string): HTMLElement {
        const isSubgroup = groupId !== undefined;
        const section = document.createElement('section');
        section.className = isSubgroup ? 'reader-nav-draft-group' : 'reader-nav-group';
        const heading = document.createElement(isSubgroup ? 'h3' : 'h2');
        const title = document.createElement('span');
        title.innerHTML = renderFormalInline(this.markdown, name, this.renderOptions('', {}));
        const summary = document.createElement('span');
        summary.className = 'reader-nav-integration-summary';
        const summaryText = () => this.dictionary().draftCollectionSummary(pages.length);
        readerText(summary, summaryText);
        readerAttribute(summary, 'title', summaryText);

        const key = this.draftCollectionKey(collectionId, groupId);
        const collapsed = !filtering && (this.desktop?.mode === 'drafts' ? this.desktop.draftGroupCollapsed(key) : !this.expandedDraftCollections.has(key));
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'reader-nav-group-toggle' + (collapsed ? ' is-collapsed' : '');
        toggle.dataset.draftCollectionToggle = collectionId;
        if (isSubgroup) toggle.dataset.draftGroupId = groupId;
        toggle.disabled = filtering;
        toggle.setAttribute('aria-expanded', String(!collapsed));
        readerAttribute(toggle, 'aria-label', () => (collapsed ? this.dictionary().expandDraftCollection : this.dictionary().collapseDraftCollection)(name));
        toggle.append(readerIcon(collapsed ? 'chevron-down' : 'chevron-up', 13));
        heading.append(title, summary, toggle);
        section.append(heading);
        if (collapsed) return section;

        const subgroups = new Map<string, { title: string; order: number; pages: ReaderPage[] }>();
        for (const page of pages) {
            const subgroup = isSubgroup ? undefined : page.documentCollectionGroup;
            if (!subgroup) {
                section.append(this.renderNavigationPage(page));
                continue;
            }
            let group = subgroups.get(subgroup.id);
            if (!group) {
                group = { title: subgroup.title, order: subgroup.order, pages: [] };
                subgroups.set(subgroup.id, group);
            }
            group.pages.push(page);
        }
        for (const [id, group] of [...subgroups].sort(([, left], [, right]) => left.order - right.order)) {
            section.append(this.renderDraftNavigationGroup(group.title, group.pages, collectionId, filtering, id));
        }
        return section;
    }

    private renderNavigationPage(page: ReaderPage): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        const selectedIndex = this.selectedPagePaths.indexOf(page.filePath);
        button.className = 'reader-nav-page'
            + (selectedIndex >= 0 ? ' is-selected' : '')
            + (selectedIndex === 0 ? ' is-active' : '');
        button.dataset.pagePath = page.filePath;
        button.setAttribute('aria-selected', String(selectedIndex >= 0));
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            this.selectNavigationPage(page.filePath, event);
        });
        button.addEventListener('contextmenu', event => {
            event.preventDefault();
            event.stopPropagation();
            this.openNavigationContextMenuForPage(page.filePath, event.clientX, event.clientY);
        });
        const title = page.displayHeading || page.title;
        const label = document.createElement('span');
        label.className = 'reader-nav-page-label';
        label.innerHTML = renderFormalInline(this.markdown, title, this.renderOptions(page.filePath, {}));
        const titleGroup = document.createElement('span');
        titleGroup.className = 'reader-nav-page-title';
        titleGroup.append(label);
        button.append(titleGroup);
        const status = documentStatusBadge(page, this.uiLanguage);
        if (status) button.append(status);
        button.append(pageIntegrationGlyph(page, this.uiLanguage));
        readerAttribute(button, 'aria-label', () => [title,
            status && words[this.uiLanguage].documentStage + (this.uiLanguage === 'en' ? ': ' : '：') + documentStatusText(page, this.uiLanguage),
            this.uncommitted?.fileLabel(page.filePath),
            pageIntegrationTooltip(page, this.uiLanguage)].filter(Boolean).join(' — '));
        return button;
    }

    private renderFileChangeBadges(): void {
        if (!this.uncommitted) return;
        const elements = [...this.root.querySelectorAll<HTMLElement>('.reader-nav-page, [data-file-status]'), ...document.body.querySelectorAll<HTMLElement>('.reader-chapter-entry')];
        for (const element of elements) {
            element.querySelectorAll('.reader-file-change').forEach(badge => badge.remove());
            const filePath = element.dataset.pagePath || element.dataset.chapterPath || element.dataset.fileStatus || '';
            const badge = this.uncommitted.fileBadge(filePath);
            if (badge) (element.querySelector('.reader-nav-page-title') || element).append(badge);
            refreshReaderLabels(element);
        }
        if (this.pageTitle) refreshReaderLabels(this.pageTitle);
    }

    private async openPage(
        filePath: string,
        historyMode: 'push' | 'replace' | 'pop',
        anchor = '',
        preserveScroll = false,
        sourceLocation?: ReaderSourceLocation,
        keepRevisionReview = false,
        leanNavigation = false
    ): Promise<void> {
        if (this.openingSelection) return;
        if (!this.state || (!this.readingOnly && !this.state.pages.some(page => page.filePath === filePath))) return;
        if (!this.selectedPagePaths.includes(filePath)) {
            this.selectedPagePaths = [filePath];
            this.selectionAnchorPath = filePath;
        }
        const effectiveHistoryMode = this.symbolAuditReportOpen && historyMode === 'push' && filePath === this.currentPath
            ? 'replace'
            : historyMode;
        const requestId = ++this.pageRequestId;
        this.pageAnalysis?.cancel();
        this.uncommitted?.bind();
        this.formulaLayout?.invalidate();
        this.clearSourceLocationHighlight?.();
        this.leanReview.navigationStarted(filePath);
        this.createPage?.navigationStarted();
        this.toolbarMenu.close();
        if (!keepRevisionReview || !this.toolbarPanel.isActive('revision-review')) this.toolbarPanel.close();
        this.symbolAuditReportOpen = false;
        this.article.classList.remove('is-symbol-audit-report');
        const previousScroll = this.main.scrollTop;
        this.article.classList.add('is-loading');
        try {
            const page = await this.fetchJson<ReaderPagePayload>('/api/page?path=' + encodeURIComponent(filePath));
            if (requestId !== this.pageRequestId) return;
            if (this.readingOnly && page.readingPages) this.state = { ...this.state!, pages: page.readingPages, revision: page.revision };
            if (this.desktop && !this.readingOnly && (this.desktop.mode === 'manuscript' || this.desktop.mode === 'drafts')) {
                const mode = page.page.documentMode === 'draft' ? 'drafts' : 'manuscript';
                if (mode !== this.desktop.mode) {
                    this.desktop.enteredMode(mode); this.updateToolbarLabels();
                    this.selectedPagePaths = [filePath]; this.selectionAnchorPath = filePath;
                }
            }
            this.page = page;
            this.documentHistory?.update();
            this.currentPath = filePath;
            if (this.readingOnly && window.innerWidth <= 700) this.setNavigationCollapsed(true, false);
            this.fullSearch?.contextChanged();
            this.updateHistory(filePath, effectiveHistoryMode, sourceLocation, this.readingOnly ? anchor : '');
            this.renderNavigation((this.root.querySelector('#reader-page-filter') as HTMLInputElement).value);
            this.renderArticle();
            this.updateDraftToolbarAvailability();
            if (anchor) {
                window.requestAnimationFrame(() => { if (requestId === this.pageRequestId) this.scrollToAnchor(anchor); });
            } else if (sourceLocation) {
                window.requestAnimationFrame(() => {
                    if (requestId === this.pageRequestId) this.scrollToSourceLocation(sourceLocation);
                });
            } else {
                this.main.scrollTop = preserveScroll ? previousScroll : 0;
            }
            readerViewStateChanged();
            this.desktop?.sync(true);
            if (this.desktop?.mode === 'lean' && !leanNavigation && !this.main.classList.contains('is-lean-review')) void this.leanReview.openPageQueue(undefined, true);
        } catch (error) {
            if (requestId === this.pageRequestId) throw error;
        } finally {
            if (requestId === this.pageRequestId) this.article.classList.remove('is-loading');
        }
    }

    private updateHistory(filePath: string, mode: 'push' | 'replace' | 'pop', sourceLocation?: ReaderSourceLocation, anchor = ''): void {
        const query = new URLSearchParams({ path: filePath });
        if (sourceLocation) {
            query.set('line', String(sourceLocation.line));
            if (sourceLocation.column) query.set('column', String(sourceLocation.column));
        }
        const url = `?${query}${anchor ? '#' + anchor : ''}`;
        const entry = { filePath, anchor }, previous = this.pageHistory[this.historyIndex];
        if (mode === 'push' && (previous?.filePath !== filePath || previous.anchor !== anchor)) {
            this.pageHistory = this.pageHistory.slice(0, this.historyIndex + 1);
            this.pageHistory.push(entry);
            this.historyIndex = this.pageHistory.length - 1;
            readerHistory('push', { filePath, readerHistoryIndex: this.historyIndex }, url);
        } else if (mode === 'replace') {
            if (this.historyIndex < 0) {
                this.pageHistory = [entry];
                this.historyIndex = 0;
            } else {
                this.pageHistory[this.historyIndex] = entry;
            }
            readerHistory('replace', { filePath, readerHistoryIndex: this.historyIndex }, url);
        }
        (this.root.querySelector('#reader-back') as HTMLButtonElement).disabled = this.historyIndex <= 0;
        (this.root.querySelector('#reader-forward') as HTMLButtonElement).disabled = this.historyIndex >= this.pageHistory.length - 1;
    }

    private renderArticle(): void {
        if (!this.page || !this.state) return;
        this.stopFollowingAnchor?.();
        const restoreTitleFocus = this.titleNavigationHasFocus();
        if (this.toolbarPanel?.isActive('chapters')) this.toolbarPanel.close();
        this.clearSourceLocationHighlight?.();
        const frontMatter = this.page.frontMatter;
        const title = this.page.page?.displayHeading || frontMatter?.title || this.page.page?.title || this.page.filePath;
        const titleLabel = document.createElement('span');
        titleLabel.className = 'reader-page-title-label';
        if (frontMatter?.title) titleLabel.textContent = title;
        else titleLabel.innerHTML = this.readingOnly ? this.readingMarkdown.renderInline(title) : renderFormalInline(this.markdown, title, this.renderOptions(this.page.filePath, this.page.labels));
        const documentStatus = documentStatusBadge(this.page.page, this.uiLanguage, true);
        const fileStatus = document.createElement('span'); fileStatus.className = 'reader-file-status'; fileStatus.dataset.fileStatus = this.page.filePath;
        const navigation = this.titleNavigationScope();
        let titleTrigger: HTMLButtonElement | undefined;
        if (navigation) {
            this.unwrapNavigationTitleLinks(titleLabel);
            titleTrigger = document.createElement('button');
            titleTrigger.type = 'button';
            titleTrigger.className = 'reader-page-title-trigger';
            titleTrigger.dataset.titleNavigation = 'true';
            const describe = () => title + ' — ' + (this.titleNavigationScope()?.title || navigation.title);
            readerAttribute(titleTrigger, 'data-reader-tooltip', describe);
            readerAttribute(titleTrigger, 'aria-label', describe);
            titleTrigger.setAttribute('aria-haspopup', 'dialog');
            titleTrigger.setAttribute('aria-controls', 'reader-chapter-navigation');
            titleTrigger.setAttribute('aria-expanded', 'false');
            titleTrigger.append(titleLabel, fileStatus, readerIcon('chevron-down', 12));
        }
        const titleParts: Node[] = titleTrigger ? [titleTrigger] : [titleLabel, fileStatus];
        if (documentStatus) titleParts.push(documentStatus);
        if (this.readingOnly) {
            const mode = document.createElement('span'); mode.className = 'reader-reading-mode';
            readerText(mode, () => this.uiLanguage === 'en' ? 'Reading mode' : '阅读模式'); titleParts.push(mode);
        } else titleParts.push(pageIntegrationGlyph(this.page.page, this.uiLanguage));
        this.pageTitle.replaceChildren(...titleParts);
        if (restoreTitleFocus) (titleTrigger || this.pageTitle.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
        const descriptor = this.page.page?.documentMode === 'draft'
            ? (this.page.page?.documentCollectionTitle || 'Draft collection')
            : pageIntegrationTooltip(this.page.page, this.uiLanguage);
        readerAttribute(this.pageTitle, 'aria-label', () => title + ' — ' + (this.readingOnly ? (this.uiLanguage === 'en' ? 'Reading mode' : '阅读模式') : this.page?.page?.documentMode === 'draft'
            ? (this.page.page.documentCollectionTitle || 'Draft collection') : pageIntegrationTooltip(this.page?.page, this.uiLanguage))
            + (this.uncommitted.fileLabel(this.page?.filePath || '') ? ' — ' + this.uncommitted.fileLabel(this.page?.filePath || '') : ''));
        document.title = title + ' — Math Workspace';
        const rendered = (this.readingOnly ? renderReadingDocument : renderFormalDocument)(this.readingOnly ? this.readingMarkdown : this.markdown, this.page.content, {
            currentFilePath: this.page.filePath,
            labels: this.page.labels,
            pages: this.state.pages,
            language: this.state.language,
            frontMatterEnd: frontMatter?.endOffset,
            dependencyMarkers: this.page.dependencyMarkers
        });
        this.page.formulas = rendered.formulas;
        this.disposeFigures();
        this.disposeMermaid?.();
        this.disposeAssets();
        this.formulaLayout?.dispose();
        this.article.lang = frontMatter?.lang || this.state.language;
        this.article.innerHTML = rendered.html;
        this.uncommitted.bind(this.readingOnly ? undefined : { filePath: this.page.filePath, sourceHash: this.page.sourceHash, project: this.state.projectId || '', token: this.state.requestToken || '' });
        this.renderFileChangeBadges();
        bindFormalInterfaceLabels(this.article, this.page.dependencyMarkers || {}, () => this.uiLanguage);
        this.disposeFigures = mountReaderFigures(this.article, () => this.uiLanguage);
        this.disposeMermaid = mountReaderMermaid(this.article, readerPreferences, () => this.queueSourceLineNumberAlignment());
        this.disposeAssets = mountReaderAssets(this.article);
        this.mountArticleFormulaLayout();
        this.article.querySelectorAll<HTMLElement>('[data-source-start-line]').forEach(element => {
            if (!element.parentElement?.closest('[data-source-start-line]')) element.classList.add('reader-source-line-entry');
        });
        this.queueSourceLineNumberAlignment();
        this.article.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading, index) => {
            if (!heading.id) heading.id = 'reader-heading-' + index;
        });
        this.sourceActions.bind(this.article, {
            filePath: this.page.filePath,
            source: this.page.content,
            formulas: rendered.formulas
        });
        this.recallPopover.bind(this.article);
        this.dependencyPopover.bind(this.article);
        this.leanPopover.bind(this.article);
        this.leanReview.contextChanged();
        this.bindPageAnalysis();
    }

    private bindPageAnalysis(): void {
        const page = this.page, state = this.state;
        if (!page || !state?.projectId || !page.sourceHash || this.symbolAuditReportOpen
            || !(state.analysisPending || page.analysisPending)) return;
        const project = state.projectId, token = state.requestToken || '', revision = state.revision;
        this.pageAnalysis.bind({ filePath: page.filePath, sourceHash: page.sourceHash, project, token, revision }, result => {
            if (this.page !== page || this.state?.projectId !== project || this.state.requestToken !== token
                || this.state.revision !== revision || this.symbolAuditReportOpen) return;
            page.dependencyMarkers = result.dependencyMarkers; page.analysisPending = false;
            this.state.analysisPending = false; this.state.leanSummary = result.leanSummary; this.state.issues = result.issues;
            updateFormalLeanMarkers(this.article, result.dependencyMarkers, () => this.uiLanguage);
            this.queueSourceLineNumberAlignment();
            this.leanReview.contextChanged();
        });
    }

    private mountArticleFormulaLayout(): void {
        const page = this.page, state = this.state;
        if (!page || !state) return;
        this.formulaLayout?.dispose();
        const projectId = state.projectId, token = state.requestToken;
        const current = () => this.page === page && this.state?.projectId === projectId && this.state?.requestToken === token;
        this.formulaLayout = mountReaderFormulaLayout(this.article, this.uiLanguage, {
            formulas: page.formulas || [],
            request: (route, options) => {
                if (!current()) return Promise.reject(new Error('The formula page has changed.'));
                const headers = new Headers(options?.headers);
                if (token) headers.set('x-math-workspace-token', token);
                if (projectId) headers.set('x-math-workspace-project', projectId);
                return readerFetch(route, { ...options, cache: 'no-store', headers });
            },
            report: message => { if (current()) this.reportLive(message); }
        });
    }

    private openDependencyTarget(filePath: string, id: string): void {
        const anchor = 'formal-' + id;
        if (filePath === this.currentPath) {
            this.scrollToAnchor(anchor);
            return;
        }
        void this.openPage(filePath, 'push', anchor);
    }

    private scrollToAnchor(anchor: string): void {
        this.stopFollowingAnchor?.();
        let id = anchor.replace(/^#/, '');
        try { id = decodeURIComponent(id); } catch { /* Use the literal fragment if its escaping is malformed. */ }
        if (!id) return;
        const target = this.article.querySelector('#' + CSS.escape(id)) ||
            this.article.querySelector('#' + CSS.escape(readerAnchorPrefix + id)) ||
            this.article.querySelector(`[data-reader-slug="${CSS.escape(id)}"]`);
        if (!target) return;
        revealExerciseTarget(target);
        if (!this.readingOnly || typeof ResizeObserver !== 'function') {
            target.scrollIntoView({ block: 'start', behavior: 'smooth' });
            return;
        }
        // Images above a heading can acquire their dimensions after the initial jump.
        const align = () => { if (target.isConnected) target.scrollIntoView({ block: 'start' }); };
        align();
        const observer = new ResizeObserver(align);
        observer.observe(this.article);
        const input = new AbortController();
        const stop = () => {
            observer.disconnect();
            input.abort();
            window.clearTimeout(timer);
            this.stopFollowingAnchor = undefined;
        };
        const timer = window.setTimeout(stop, 2000);
        for (const event of ['wheel', 'pointerdown', 'keydown']) window.addEventListener(event, stop, { signal: input.signal, capture: true, passive: true });
        this.stopFollowingAnchor = stop;
    }

    private scrollToSourceLocation(location: ReaderSourceLocation): void {
        this.clearSourceLocationHighlight?.();
        const candidates = Array.from(this.article.querySelectorAll<HTMLElement>('[data-source-line], [data-source-start-line]'));
        const exact = this.article.querySelector<HTMLElement>(`[data-source-line="${location.line}"]`);
        const containing = candidates.find(element => {
            const start = Number(element.dataset.sourceStartLine || element.dataset.sourceLine);
            const end = Number(element.dataset.sourceEndLine || element.dataset.sourceLine);
            return Number.isFinite(start) && Number.isFinite(end) && start <= location.line && location.line <= end;
        });
        const nearest = candidates
            .map(element => ({ element, line: Number(element.dataset.sourceLine || element.dataset.sourceStartLine) }))
            .filter(item => Number.isFinite(item.line))
            .sort((left, right) => Math.abs(left.line - location.line) - Math.abs(right.line - location.line))[0]?.element;
        const target = exact || containing || nearest;
        if (!target) return;
        revealExerciseTarget(target);
        target.classList.add('is-source-location-target');
        let timer: number | undefined;
        const clearHighlight = () => {
            window.clearTimeout(timer);
            target.classList.remove('is-source-location-target');
            this.main.removeEventListener('scroll', keepHighlight);
            this.clearSourceLocationHighlight = undefined;
        };
        const keepHighlight = () => {
            window.clearTimeout(timer);
            // Leave time to recognize the target after a long smooth scroll has settled.
            timer = window.setTimeout(clearHighlight, 1800);
        };
        this.clearSourceLocationHighlight = clearHighlight;
        this.main.addEventListener('scroll', keepHighlight, { passive: true });
        keepHighlight();
        target.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }

    private navigateHistory(direction: -1 | 1): void {
        if (this.symbolAuditReportOpen && direction === -1) {
            this.closeSymbolAuditReport();
            return;
        }
        const index = this.historyIndex + direction;
        const entry = this.pageHistory[index];
        if (!entry) return;
        this.historyIndex = index;
        const { filePath, anchor } = entry;
        readerHistory('replace', { filePath, readerHistoryIndex: index }, '?path=' + encodeURIComponent(filePath) + (anchor ? '#' + anchor : ''));
        if (this.readingOnly && filePath === this.currentPath) {
            if (anchor) this.scrollToAnchor(anchor);
            else { this.stopFollowingAnchor?.(); this.main.scrollTop = 0; }
            this.updateHistory(filePath, 'pop');
        } else void this.openPage(filePath, 'pop', anchor);
    }

    private openPanel(view: string, trigger: HTMLElement): void {
        if (this.readingOnly && view !== 'contents') return;
        if (!this.state) return;
        if (this.desktop && ['revision-review', 'propositions', 'symbol-audit'].includes(view)) {
            this.desktop.selectRevision(view === 'revision-review' ? 'changes' : view === 'propositions' ? 'propositions' : 'symbols'); return;
        }
        if (this.page?.page.documentMode === 'draft'
            && ['definitions', 'symbols', 'propositions', 'symbol-audit'].includes(view)) return;
        this.prepareToolbarView('panel');
        const dictionary = this.dictionary();
        const titleKey = view === 'symbol-audit' ? 'symbolAudit' : view === 'revision-review' ? 'revisionReview' : view;
        const candidate = dictionary[titleKey as keyof typeof dictionary];
        const title = typeof candidate === 'string' ? candidate : view;
        this.toolbarPanel.open(view, trigger, () => { const label = this.dictionary()[titleKey as keyof ReturnType<ReaderApplication['dictionary']>]; return typeof label === 'string' ? label : view; }, content => {
            if (view === 'contents') this.renderContents(content);
            if (view === 'definitions') this.renderDefinitions(content);
            if (view === 'symbols') this.renderSymbols(content);
            if (view === 'relations') void this.mountManuscriptRelations(content);
            if (view === 'propositions') this.propositionReview.render(content, this.currentPropositionReviewItems());
            if (view === 'revision-review') this.revisionReview.mount(content);
            if (view === 'symbol-audit') this.renderSymbolAudit(content);
        }, this.toolbarMenu.anchorFor(trigger));
    }

    private async mountManuscriptRelations(container: HTMLElement): Promise<void> {
        const page = this.page, state = this.state, source = this.manuscriptSource;
        if (!page || !state?.requestToken || !state.projectId) return;
        const request = (route: string, init?: RequestInit) => readerFetch(route, { ...init, headers: {
            ...init?.headers, 'x-math-workspace-token': state.requestToken!, 'x-math-workspace-project': state.projectId!
        } });
        const current = () => container.isConnected && this.page === page && this.state?.projectId === state.projectId && this.state?.requestToken === state.requestToken;
        container.textContent = this.uiLanguage === 'zh' ? '正在读取…' : 'Loading…';
        try {
            const panel = await loadManuscriptRelationsPanel(() => request('/api/manuscript-relations-panel'));
            if (!current()) return;
            await panel.mountManuscriptRelations(container, {
                filePath: page.filePath, draft: page.page.documentMode === 'draft', language: this.uiLanguage, source, request, current,
                locate: location => { if (current()) void this.openPage(location.filePath, 'push', '', false, { line: location.line }); },
                saved: () => { if (this.manuscriptSource === source) this.manuscriptSource = undefined; },
                reposition: () => this.toolbarPanel.reposition()
            });
        } catch {
            if (current()) container.textContent = this.uiLanguage === 'zh' ? '请重开 Reader 加载来源与例证。' : 'Reopen the Reader to load sources and examples.';
        }
    }

    private titleNavigationScope(): { title: string; pages: ReaderPage[] } | undefined {
        if (this.readingOnly) return;
        if (!this.state || !this.page || this.symbolAuditReportOpen) return;
        const current = this.pageForPath(this.page.filePath);
        if (!current) return;
        const dictionary = this.dictionary();
        if (current.documentMode === 'draft') {
            if (typeof current.documentCollectionId !== 'string') return;
            return {
                title: dictionary.collectionPages,
                pages: this.state.pages.filter(page => page.documentMode === 'draft'
                    && page.documentCollectionId === current.documentCollectionId)
            };
        }
        if (typeof current.bookKey !== 'string') return;
        return {
            title: typeof current.volumeKey === 'string' ? dictionary.volumeChapters : dictionary.bookChapters,
            pages: this.state.pages.filter(page => page.documentMode !== 'draft'
                && page.bookKey === current.bookKey && page.volumeKey === current.volumeKey)
        };
    }

    private titleNavigationHasFocus(): boolean {
        return this.pageTitle.contains(document.activeElement)
            || Boolean(document.body.querySelector('#reader-chapter-navigation')?.contains(document.activeElement));
    }

    private unwrapNavigationTitleLinks(container: HTMLElement): void {
        container.querySelectorAll('a').forEach(link => link.replaceWith(...Array.from(link.childNodes)));
    }

    private openTitleNavigation(trigger: HTMLElement): void {
        const navigation = this.titleNavigationScope();
        if (!navigation) return;
        this.prepareToolbarView('panel');
        const content = this.toolbarPanel.open('chapters', trigger, () => this.titleNavigationScope()?.title || navigation.title, container => {
            const list = document.createElement('nav');
            list.className = 'reader-chapter-list';
            readerAttribute(list, 'aria-label', () => this.titleNavigationScope()?.title || navigation.title);
            navigation.pages.forEach(page => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'reader-chapter-entry';
                button.dataset.chapterPath = page.filePath;
                const title = page.displayHeading || page.title;
                button.innerHTML = renderFormalInline(this.markdown, title, this.renderOptions(page.filePath, {}));
                this.unwrapNavigationTitleLinks(button);
                const badge = this.uncommitted?.fileBadge(page.filePath);
                if (badge) button.append(badge);
                readerAttribute(button, 'aria-label', () => [title, this.uncommitted?.fileLabel(page.filePath)].filter(Boolean).join(' — '));
                if (page.filePath === this.page?.filePath) button.setAttribute('aria-current', 'page');
                button.addEventListener('click', () => {
                    this.toolbarPanel.close();
                    const projectId = this.state?.projectId;
                    const opened = this.openPage(page.filePath, 'push');
                    const requestId = this.pageRequestId;
                    void opened.then(() => {
                        const focused = document.activeElement;
                        const restoreTitleFocus = !focused || focused === document.body || !focused.isConnected || this.pageTitle.contains(focused);
                        if (restoreTitleFocus && requestId === this.pageRequestId && projectId === this.state?.projectId
                            && this.currentPath === page.filePath && !this.symbolAuditReportOpen) {
                            this.pageTitle.querySelector<HTMLElement>('[data-title-navigation]')?.focus({ preventScroll: true });
                        }
                    }).catch(error => this.reportLive(error instanceof Error ? error.message : String(error)));
                });
                list.append(button);
            });
            list.addEventListener('keydown', event => {
                const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('button'));
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length
                    : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
                    : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
                if (next < 0) return;
                event.preventDefault();
                buttons[next]?.focus();
            });
            container.append(list);
            this.renderFileChangeBadges();
        });
        if (content) {
            content.parentElement!.id = 'reader-chapter-navigation';
            const current = content.querySelector<HTMLElement>('[aria-current="page"]') || content.querySelector<HTMLElement>('.reader-chapter-entry');
            current?.focus({ preventScroll: true });
            current?.scrollIntoView({ block: 'nearest' });
        }
    }

    private prepareToolbarView(view: 'menu' | 'panel' | 'lean' | 'archive' | 'publication' | 'create-page' | 'search' | 'change-preview' | 'history-preview'): void {
        if (view !== 'menu') this.toolbarMenu?.close();
        if (view !== 'panel') this.toolbarPanel?.close();
        if (view !== 'lean') this.leanReview?.close(false);
        if (view !== 'archive') this.archive?.close();
        if (view !== 'publication') this.publication?.close();
        if (view !== 'create-page') this.createPage?.close(false);
        if (view !== 'search') this.fullSearch?.close(false);
        if (view !== 'change-preview') this.changeNavigation?.closePreview(false);
        if (view !== 'history-preview') this.documentHistory?.closePreview(false);
    }

    private openDocumentStage(trigger: HTMLElement): void {
        const page = this.page?.page;
        if (!page || !this.state) return;
        if (this.readingOnly || page.documentMode === 'draft') return;
        this.prepareToolbarView('panel');
        const dictionary = this.dictionary();
        this.toolbarPanel.open('document-stage', trigger, () => this.dictionary().documentStage, content => {
            const summary = document.createElement('p');
            summary.className = 'reader-document-stage-summary';
            readerText(summary, () => documentStatusText(page, this.uiLanguage));
            const hint = document.createElement('p'); hint.className = 'reader-document-stage-hint';
            readerText(hint, () => this.dictionary().documentStageHint);
            const stages = document.createElement('div');
            stages.className = 'reader-document-stage-actions';
            DOCUMENT_STAGE_OPTIONS.forEach(({ stage }) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'reader-symbol-audit-button';
                button.append(documentStageContent(stage, this.uiLanguage));
                button.addEventListener('click', () => void this.saveDocumentStage({ stage }));
                stages.append(button);
            });
            const publicationHint = document.createElement('p'); publicationHint.className = 'reader-document-stage-hint';
            readerText(publicationHint, () => this.uiLanguage === 'zh' ? '版本记录由发布流程生成；“+”表示当前稿相对发布版有修改。' : 'Version records come from publication; “+” means this manuscript differs from the published edition.');
            content.append(summary, hint, stages, publicationHint);
            this.documentHistory.mount(content);
        });
    }

    private async saveDocumentStage(update: { stage: 'draft' | 'revising' | 'stable' }): Promise<void> {
        if (!this.page) return;
        const filePath = this.page.filePath;
        try {
            await this.postJson('/api/document-state', { filePath, expectedContentHash: this.page.sourceHash, ...update });
            this.toolbarPanel.close();
            await this.refreshState();
            await this.openPage(filePath, 'replace', '', true);
            this.reportLive(this.dictionary().documentStageSaved);
        } catch (error: any) {
            this.reportLive(error instanceof Error ? error.message : String(error));
        }
    }

    private reportLive(message: string): void {
        this.liveStatus.textContent = message;
        window.setTimeout(() => {
            if (this.liveStatus.textContent === message) this.liveStatus.textContent = '';
        }, 2200);
    }

    private currentPropositionReviewItems(page = this.page): ReaderPropositionReviewItem[] {
        if (!page) return [];
        return Object.entries(page.dependencyMarkers || {})
            .filter(([, marker]) => marker.kind === 'theorem-like')
            .map(([id, marker]) => {
                const label = page.labels[id];
                return {
                    id,
                    display: label?.display || id,
                    compactDisplay: compactPropositionDisplay(label?.display || id),
                    title: label?.title || '',
                    marker
                };
            });
    }

    private openCurrentProposition(id: string): void {
        if (this.desktop && this.desktopPropositionPath && this.desktopSecondary?.dataset.desktopReview === 'propositions') {
            const path = this.desktopPropositionPath;
            void this.desktop.selectMode('manuscript', false).then(() => this.openPage(path, 'push', 'formal-' + id));
            return;
        }
        const target = this.article.querySelector<HTMLElement>('#formal-' + id);
        if (!target) return;
        this.toolbarPanel.close();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.classList.add('is-proposition-highlighted');
        window.setTimeout(() => target.classList.remove('is-proposition-highlighted'), 1800);
    }

    private renderContents(container: HTMLElement): void {
        // One selector keeps headings, definitions and formal objects in source order without duplicates.
        const targets = Array.from(this.article.querySelectorAll<HTMLElement>(
            'h1, h2, h3, h4, h5, h6, [id^="formal-"], [data-reader-definition]'
        ));
        const list = document.createElement('div');
        list.className = 'reader-panel-list reader-outline-list';
        let headingLevel = 1;
        targets.forEach(target => {
            const isHeading = /^H[1-6]$/.test(target.tagName);
            const label = this.page?.labels[target.id.slice('formal-'.length)];
            const definitionTitle = target.dataset.readerDefinition;
            if (!isHeading && !label && !definitionTitle) return;
            if (isHeading) headingLevel = Number(target.tagName.slice(1));
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'reader-outline level-' + (isHeading ? headingLevel : Math.min(headingLevel + 1, 6));
            if (isHeading) {
                const title = target.cloneNode(true) as HTMLElement;
                title.querySelectorAll('button').forEach(element => element.remove());
                title.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
                title.querySelectorAll('a').forEach(element => element.replaceWith(...Array.from(element.childNodes)));
                button.innerHTML = title.innerHTML;
            } else if (definitionTitle) {
                button.innerHTML = renderFormalInline(this.markdown,
                    definitionTitle, this.renderOptions(this.currentPath));
            } else {
                const title = label!.title
                    ? (this.state.language === 'en' ? ` (${label!.title})` : `（${label!.title}）`)
                    : '';
                button.innerHTML = renderFormalInline(this.markdown,
                    (label!.display || '') + title, this.renderOptions(this.currentPath));
            }
            button.addEventListener('click', () => {
                revealExerciseTarget(target);
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                this.toolbarPanel.close();
            });
            list.append(button);
        });
        container.append(list.childElementCount ? list : readerLabel(this.emptyState(this.dictionary().noContents), () => this.dictionary().noContents));
    }

    private renderDefinitions(container: HTMLElement): void {
        container.replaceChildren();
        let scope: 'chapter' | 'all' = 'chapter';
        const controls = document.createElement('div');
        controls.className = 'reader-definition-controls';
        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'reader-panel-search';
        readerAttribute(search, 'placeholder', () => this.dictionary().searchDefinitions);
        const scopeButton = document.createElement('button');
        scopeButton.type = 'button';
        scopeButton.className = 'reader-definition-scope';
        const results = document.createElement('div');
        results.className = 'reader-panel-list';
        const renderResults = () => {
            results.replaceChildren();
            readerText(scopeButton, () => scope === 'chapter'
                ? this.dictionary().searchAllDefinitions
                : this.dictionary().showChapterDefinitions);
            scopeButton.classList.toggle('is-active', scope === 'all');
            const matches = this.findDefinitions(search.value, 80, scope === 'chapter' ? this.chapterDefinitions() : undefined);
            if (matches.length === 0) {
                results.append(readerLabel(this.emptyState(scope === 'chapter' && !search.value.trim()
                    ? this.dictionary().noChapterDefinitions
                    : this.dictionary().noDefinitions), () => scope === 'chapter' && !search.value.trim()
                    ? this.dictionary().noChapterDefinitions
                    : this.dictionary().noDefinitions));
                return;
            }
            matches.forEach(definition => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'reader-definition-entry';
                const title = document.createElement('strong');
                title.textContent = definition.title;
                button.append(title);
                button.addEventListener('click', () => void this.showDefinition(container, definition.index));
                results.append(button);
            });
            this.toolbarPanel.reposition();
        };
        search.addEventListener('input', renderResults);
        scopeButton.addEventListener('click', () => {
            scope = scope === 'chapter' ? 'all' : 'chapter';
            renderResults();
            search.focus();
        });
        controls.append(search, scopeButton);
        container.append(controls, results);
        renderResults();
        window.requestAnimationFrame(() => search.focus());
    }

    private async showDefinition(container: HTMLElement, index: number): Promise<void> {
        const definition = await this.fetchJson<any>('/api/definition?index=' + index);
        if (!container.isConnected) return;
        container.replaceChildren();
        const header = document.createElement('div');
        header.className = 'reader-detail-header';
        const title = document.createElement('strong');
        title.className = 'reader-detail-title';
        title.textContent = definition.title;
        const actions = document.createElement('div');
        actions.className = 'reader-detail-actions';
        actions.append(
            readerLabel(this.panelIconButton('arrow-left', this.dictionary().definitions, () => this.renderDefinitions(container)), () => this.dictionary().definitions),
            readerLabel(this.panelIconButton('locate', this.dictionary().jump, () => {
                this.toolbarPanel.close();
                this.locateDefinition(definition);
            }), () => this.dictionary().jump)
        );
        const content = document.createElement('div');
        content.className = 'reader-panel-prose';
        content.innerHTML = this.renderDefinitionContent(definition);
        header.append(title, actions);
        container.append(header, content);
        this.toolbarPanel.reposition();
    }

    private chapterDefinitions(): DefinitionSummary[] {
        if (!this.state || !this.page) return [];
        const source = normalizeQuery(this.page.content);
        if (!source) return [];
        return this.state.definitions.filter(definition => (
            [definition.title, ...(definition.aliases || [])].some(name => {
                const normalized = normalizeQuery(name);
                if (!normalized) return false;
                if (/^[a-z0-9 _-]+$/i.test(normalized)) {
                    return new RegExp('(^|[^a-z0-9_])' + normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^a-z0-9_])', 'i').test(source);
                }
                return source.includes(normalized);
            })
        ));
    }

    private findDefinitions(query: string, limit = Number.POSITIVE_INFINITY, candidates = this.state?.definitions || []): DefinitionSummary[] {
        if (!this.state) return [];
        const normalized = normalizeQuery(query);
        const matches = candidates.filter(definition => (
            !normalized || [definition.title, ...(definition.aliases || [])].map(normalizeQuery).some(value => value.includes(normalized))
        ));
        if (!normalized) return matches.slice(0, limit);
        return matches.sort((left, right) => {
            const leftNames = [left.title, ...(left.aliases || [])].map(normalizeQuery);
            const rightNames = [right.title, ...(right.aliases || [])].map(normalizeQuery);
            const leftExact = leftNames.includes(normalized) ? 0 : 1;
            const rightExact = rightNames.includes(normalized) ? 0 : 1;
            if (leftExact !== rightExact) return leftExact - rightExact;
            const leftLength = Math.min(...leftNames.filter(name => name.includes(normalized)).map(name => name.length));
            const rightLength = Math.min(...rightNames.filter(name => name.includes(normalized)).map(name => name.length));
            return leftLength - rightLength || left.title.localeCompare(right.title);
        }).slice(0, limit);
    }

    private renderDefinitionContent(definition: any): string {
        return renderFormalMarkdown(this.markdown, definition.content || '', this.renderOptions(definition.filePath, definition.labels || {}));
    }

    private locateDefinition(definition: ReaderDefinitionMatch): void {
        void this.openPage(definition.filePath, 'push', '', false, { line: definition.line });
    }

    private renderSymbols(container: HTMLElement): void {
        const symbols = this.page?.symbols || [];
        if (symbols.length === 0) {
            container.append(readerLabel(this.emptyState(this.dictionary().noSymbols), () => this.dictionary().noSymbols));
            return;
        }
        const grid = document.createElement('div');
        grid.className = 'reader-symbol-grid';
        const detail = document.createElement('section');
        detail.className = 'reader-symbol-detail';
        const show = (symbol: ReaderPagePayload['symbols'][number]) => {
            detail.replaceChildren();
            const display = document.createElement('div');
            display.className = 'reader-symbol-display';
            display.innerHTML = renderFormalInline(this.markdown, symbol.display, this.renderOptions(this.currentPath));
            const meaning = document.createElement('div');
            meaning.className = 'reader-panel-prose';
            meaning.innerHTML = renderFormalMarkdown(this.markdown, symbol.meaning, this.renderOptions(this.currentPath));
            detail.append(display, meaning);
            if (symbol.sourceFilePath && symbol.sourceLine) {
                detail.append(readerLabel(this.panelIconButton('locate', this.dictionary().jump, () => {
                    this.toolbarPanel.close();
                    void this.openPage(symbol.sourceFilePath as string, 'push', '', false, { line: symbol.sourceLine as number });
                }), () => this.dictionary().jump));
            }
            this.toolbarPanel.reposition();
        };
        symbols.forEach(symbol => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'reader-symbol-chip';
            button.innerHTML = renderFormalInline(this.markdown, symbol.display, this.renderOptions(this.currentPath));
            button.addEventListener('click', () => show(symbol));
            grid.append(button);
        });
        container.append(grid, detail);
        show(symbols[0]);
    }

    private renderSymbolAudit(container: HTMLElement): void {
        const project = this.state?.projectId, token = this.state?.requestToken;
        const ensureProject = () => {
            if (this.state?.projectId !== project || this.state?.requestToken !== token) throw new Error('The audit project has changed.');
        };
        this.symbolAudit.render(container, {
            labels: () => {
                const dictionary = this.dictionary();
                return {
                    intro: dictionary.symbolAuditIntro,
                    cache: dictionary.symbolAuditCache,
                    configuredModel: dictionary.symbolAuditConfiguredModel,
                    configuredEffort: dictionary.symbolAuditConfiguredEffort,
                    codexDefault: dictionary.symbolAuditCodexDefault,
                    model: dictionary.symbolAuditModel,
                    effort: dictionary.symbolAuditEffort,
                    scope: dictionary.symbolAuditScope,
                    scopeAll: dictionary.symbolAuditScopeAll,
                    scopeVolume: dictionary.symbolAuditScopeVolume,
                    scopeChapters: dictionary.symbolAuditScopeChapters,
                    scopeVolumePicker: dictionary.symbolAuditScopeVolumePicker,
                    scopePages: dictionary.symbolAuditScopePages,
                    scopeSummary: dictionary.symbolAuditScopeSummary,
                    scopeRequired: dictionary.symbolAuditScopeRequired,
                    savingSettings: dictionary.symbolAuditSavingSettings,
                    creatingJob: dictionary.symbolAuditCreatingJob,
                    cancellingJob: dictionary.symbolAuditCancellingJob,
                    activity: dictionary.symbolAuditActivity,
                    elapsed: dictionary.symbolAuditElapsed,
                    tokenUsage: dictionary.symbolAuditTokenUsage,
                    saveSettings: dictionary.symbolAuditSaveSettings,
                    start: dictionary.symbolAuditStart,
                    force: dictionary.symbolAuditForce,
                    cancel: dictionary.symbolAuditCancel,
                    running: dictionary.symbolAuditRunning,
                    complete: dictionary.symbolAuditComplete,
                    failed: dictionary.symbolAuditFailed,
                    cancelled: dictionary.symbolAuditCancelled,
                    reportCurrent: dictionary.symbolAuditReportCurrent,
                    reportStale: dictionary.symbolAuditReportStale,
                    noReport: dictionary.symbolAuditNoReport,
                    hardConflicts: dictionary.symbolAuditHardConflicts,
                    legacyCandidates: dictionary.symbolAuditLegacyCandidates,
                    possibleConfusion: dictionary.symbolAuditPossibleConfusion,
                    noHardConflicts: dictionary.symbolAuditNoHardConflicts,
                    noAdvisories: dictionary.symbolAuditNoAdvisories,
                    openReport: dictionary.symbolAuditOpenReport,
                    locate: dictionary.symbolAuditLocate,
                    loading: dictionary.symbolAuditLoading,
                    modelLoadFailed: dictionary.symbolAuditModelLoadFailed,
                    actionFailed: dictionary.symbolAuditActionFailed
                };
            },
            getStatus: () => { ensureProject(); return this.fetchJson<ReaderSymbolAuditStatus>('/api/symbol-audit'); },
            loadModels: async () => {
                ensureProject();
                const response = await this.fetchJson<{ models: ReaderSymbolAuditModel[] }>('/api/symbol-audit/models');
                return response.models || [];
            },
            saveSettings: async settings => {
                ensureProject();
                const response = await this.postJson<{ status: ReaderSymbolAuditStatus }>('/api/symbol-audit', { action: 'settings', settings });
                return response.status;
            },
            start: async force => {
                ensureProject();
                const response = await this.postJson<{ status: ReaderSymbolAuditStatus }>('/api/symbol-audit', { action: 'run', force });
                return response.status;
            },
            cancel: async () => {
                ensureProject();
                const response = await this.postJson<{ status: ReaderSymbolAuditStatus }>('/api/symbol-audit', { action: 'cancel' });
                return response.status;
            },
            openReport: () => void this.openSymbolAuditReport('push'),
            locate: (filePath, line) => {
                this.toolbarPanel.close();
                if (this.desktop && this.desktopSecondary?.dataset.desktopReview === 'symbols') {
                    void this.desktop.selectMode('manuscript', false).then(() => this.openPage(filePath, 'push', '', false, { line }));
                } else void this.openPage(filePath, 'push', '', false, { line });
            },
            currentFilePath: () => this.page?.filePath,
            changed: () => this.toolbarPanel.reposition()
        });
    }

    private async openSymbolAuditReport(historyMode: 'push' | 'replace' | 'pop' = 'push'): Promise<void> {
        if (this.desktop && this.desktopSecondary?.dataset.desktopReview === 'symbols') {
            const container = this.desktopSecondary, project = this.state?.projectId;
            const status = await this.fetchJson<ReaderSymbolAuditStatus>('/api/symbol-audit');
            if (container !== this.desktopSecondary || project !== this.state?.projectId || !status.report) return;
            this.symbolAudit.dispose();
            this.renderAuditReport(container, status, () => this.mountDesktopSymbolAudit(container), (filePath, line) => {
                void this.desktop!.selectMode('manuscript', false).then(() => this.openPage(filePath, 'push', '', false, { line }));
            });
            this.main.scrollTop = 0;
            return;
        }
        this.formulaLayout?.invalidate();
        this.leanReview.close(false);
        if (!this.state?.available || !this.currentPath) return;
        const requestId = ++this.pageRequestId, page = this.page, projectId = this.state.projectId;
        this.article.classList.remove('is-loading');
        const status = await this.fetchJson<ReaderSymbolAuditStatus>('/api/symbol-audit');
        if (requestId !== this.pageRequestId || page !== this.page || projectId !== this.state?.projectId) return;
        if (!status.report) return;
        this.formulaLayout?.dispose();
        this.disposeMermaid?.();
        this.toolbarPanel.close();
        this.symbolAudit.dispose();
        this.symbolAuditReportOpen = true;
        this.pageAnalysis?.cancel();
        this.uncommitted?.bind();
        this.article.lang = this.uiLanguage;
        this.article.classList.add('is-symbol-audit-report');
        const title = this.dictionary().symbolAuditOpenReport;
        const titleLabel = document.createElement('span');
        titleLabel.className = 'reader-page-title-label';
        readerText(titleLabel, () => this.dictionary().symbolAuditOpenReport);
        this.pageTitle.replaceChildren(titleLabel);
        readerAttribute(this.pageTitle, 'aria-label', () => this.dictionary().symbolAuditOpenReport);
        document.title = title + ' — Math Workspace';
        if (historyMode !== 'pop') {
            const url = '?path=' + encodeURIComponent(this.currentPath) + '&view=symbol-audit-report';
            const state = { filePath: this.currentPath, view: 'symbol-audit-report' };
            if (historyMode === 'push') readerHistory('push', state, url);
            else readerHistory('replace', state, url);
        }
        this.renderAuditReport(this.article, status, () => this.closeSymbolAuditReport(), (filePath, line) => {
            void this.openPage(filePath, 'push', '', false, { line });
        });
        this.main.scrollTop = 0;
    }

    private renderAuditReport(container: HTMLElement, status: ReaderSymbolAuditStatus, close: () => void, locate: (filePath: string, line: number) => void): void {
        this.symbolAuditReport.render(container, status, {
            language: this.uiLanguage,
            uiLanguage: () => this.uiLanguage,
            sourceTitle: filePath => {
                const page = this.state?.pages.find(candidate => candidate.filePath === filePath);
                return page?.displayHeading || page?.title || filePath.split('/').pop() || filePath;
            },
            locate, close
        });
    }

    private closeSymbolAuditReport(): void {
        if (!this.page) return;
        this.symbolAuditReportOpen = false;
        readerHistory('replace', { filePath: this.currentPath }, '?path=' + encodeURIComponent(this.currentPath));
        this.article.classList.remove('is-symbol-audit-report');
        this.renderArticle();
        this.renderNavigation((this.root.querySelector('#reader-page-filter') as HTMLInputElement).value);
        this.main.scrollTop = 0;
    }

    private emptyState(value: string): HTMLElement {
        const element = document.createElement('p');
        element.className = 'reader-panel-empty';
        element.textContent = value;
        return element;
    }

    private panelIconButton(icon: ReaderIconName, label: string, action: (button: HTMLButtonElement) => void): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'reader-panel-action';
        button.append(readerIcon(icon));
        button.dataset.tooltip = label;
        button.setAttribute('aria-label', label);
        button.addEventListener('click', () => action(button));
        return button;
    }

    private renderOptions(currentFilePath: string, labels = this.page?.labels || {}) {
        return {
            currentFilePath,
            labels,
            pages: this.state?.pages || [],
            language: this.state?.language || 'zh'
        } as const;
    }

    private installHandlers(): void {
        this.root.addEventListener('click', event => {
            const target = event.target as HTMLElement | null;
            if (!target || target.closest('.desktop-agent')) return;
            if (target.closest('[data-reading-only]')) { void this.chooseProject('/api/reading/only'); return; }
            const projectPicker = target.closest<HTMLElement>('[data-project-picker]');
            const draftCollectionToggle = target.closest<HTMLButtonElement>('[data-draft-collection-toggle]');
            if (draftCollectionToggle?.dataset.draftCollectionToggle) {
                if (!draftCollectionToggle.disabled) {
                    const { draftCollectionToggle: collectionId, draftGroupId } = draftCollectionToggle.dataset;
                    this.setDraftCollectionCollapsed(collectionId, draftCollectionToggle.getAttribute('aria-expanded') !== 'false', draftGroupId);
                }
                return;
            }
            if (projectPicker) {
                void this.chooseProject('/api/projects/pick');
                return;
            }
            const removeRecentProject = target.closest<HTMLButtonElement>('[data-remove-recent-project]');
            if (removeRecentProject) { void this.removeRecentProject(removeRecentProject); return; }
            const recentProject = target.closest<HTMLElement>('[data-recent-project]');
            if (recentProject?.dataset.recentProject) {
                void this.chooseProject('/api/projects/recent', recentProject.dataset.recentProjectId ? { id: recentProject.dataset.recentProjectId } : { index: Number(recentProject.dataset.recentProject) });
                return;
            }
            const documentStatus = target.closest<HTMLElement>('[data-document-status]');
            if (documentStatus && this.page) {
                this.openDocumentStage(documentStatus);
                return;
            }
            const titleNavigation = target.closest<HTMLElement>('[data-title-navigation]');
            if (titleNavigation) {
                this.openTitleNavigation(titleNavigation);
                return;
            }
            const panelButton = target.closest<HTMLElement>('[data-panel]');
            if (panelButton?.dataset.panel && !(panelButton as HTMLButtonElement).disabled) {
                this.openPanel(panelButton.dataset.panel, panelButton);
                return;
            }
            const sourceLineNumbers = target.closest<HTMLElement>('#reader-line-numbers');
            if (sourceLineNumbers) {
                this.setSourceLineNumbers(!this.sourceLineNumbersVisible);
                return;
            }
            const navigationToggle = target.closest<HTMLElement>('#reader-navigation-toggle');
            if (navigationToggle) {
                this.setNavigationCollapsed(!this.navigationCollapsed);
                return;
            }
            const fontSizeButton = target.closest<HTMLButtonElement>('[data-font-size]');
            if (fontSizeButton?.dataset.fontSize) {
                this.updateFontSize(this.fontSize + Number(fontSizeButton.dataset.fontSize));
                return;
            }
            const link = target.closest<HTMLAnchorElement>('a[data-reader-page], a[data-formal-ref]')
                || (this.readingOnly ? target.closest<HTMLAnchorElement>('#reader-article a[href]') : null);
            if (!link) return;
            const href = link.getAttribute('href') || '';
            if (this.readingOnly && isReaderEmbedded() && /^https?:/i.test(href)) {
                event.preventDefault();
                void openReaderLink(link.href).catch(error => this.reportLive(String(error)));
                return;
            }
            const filePath = link.dataset.readerPage || (this.readingOnly && href.startsWith('#') ? this.currentPath : '');
            if (!filePath) return;
            if (!isReaderEmbedded() && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
            event.preventDefault();
            if (link.closest('.reader-lean-review')) this.leanReview.close(false);
            const anchor = link.hash.replace(/^#/, '');
            if (filePath === this.currentPath && anchor) {
                if (this.readingOnly) this.updateHistory(filePath, 'push', undefined, anchor);
                this.scrollToAnchor(anchor);
                return;
            }
            void this.openPage(filePath, 'push', anchor).catch(error => this.reportLive(String(error)));
        });
        window.addEventListener('popstate', event => {
            const filePath = queryPath();
            if (!filePath) return;
            if (queryView() === 'symbol-audit-report') {
                if (filePath !== this.currentPath) {
                    void this.openPage(filePath, 'pop').then(() => this.openSymbolAuditReport('pop'));
                } else {
                    void this.openSymbolAuditReport('pop');
                }
                return;
            }
            const index = event.state?.readerHistoryIndex;
            if (this.pageHistory[index]?.filePath === filePath) this.historyIndex = index;
            const anchor = this.readingOnly ? window.location.hash?.slice(1) : '';
            if (this.readingOnly && filePath === this.currentPath) {
                if (anchor) this.scrollToAnchor(anchor);
                else { this.stopFollowingAnchor?.(); this.main.scrollTop = 0; }
                this.updateHistory(filePath, 'pop');
            } else void this.openPage(filePath, 'pop', anchor);
        });
        (this.root.querySelector('#reader-back') as HTMLButtonElement).addEventListener('click', () => this.navigateHistory(-1));
        (this.root.querySelector('#reader-forward') as HTMLButtonElement).addEventListener('click', () => this.navigateHistory(1));
    }

    private installRealtimeUpdates(): void {
        if (this.realtimeEvents) return;
        this.realtimeEvents = readerEvents();
        this.realtimeEvents.addEventListener('reader-reconnect', event => {
            if (this.projectSelectionPending) return;
            // Refresh session metadata without replacing an in-flight navigation or its scroll position.
            this.applyState(JSON.parse(event.data) as ReaderState);
        });
        this.realtimeEvents.addEventListener('workspace-update', event => {
            if (this.projectSelectionPending) return;
            let changedPaths: string[] = [];
            let revision: number | undefined;
            let initial = false;
            let assistancePaths: string[] | undefined;
            try {
                const update = JSON.parse((event as MessageEvent<string>).data);
                changedPaths = Array.isArray(update.changedPaths) && update.changedPaths.every((value: unknown) => typeof value === 'string') ? update.changedPaths : [];
                revision = update.revision;
                initial = update.initial === true;
                assistancePaths = leanAssistanceUpdatePaths(update, this.state);
            } catch (_error) {
                // Missing event metadata falls back to a conservative page refresh.
            }
            if (initial && revision === this.state?.revision) return;
            if (assistancePaths) {
                // Candidate and AI review records have their own stores. A contiguous
                // metadata-only revision can keep the current source and editor mounted.
                this.state = { ...this.state!, revision: revision! };
                this.leanReview.contextChanged(assistancePaths);
                return;
            }
            const requestId = this.pageRequestId;
            const current = this.currentPath;
            const previousRevision = this.state?.revision;
            void this.refreshState().then(async () => {
                if (requestId !== this.pageRequestId) return;
                if (this.state?.available === false) { this.renderProjectLauncher(); return; }
                if (this.state?.revision === previousRevision) this.leanReview.metadataChanged(changedPaths);
                readerText(this.liveStatus, () => this.dictionary().live);
                window.setTimeout(() => { this.liveStatus.textContent = ''; }, 1200);
                const next = this.state?.pages.some(page => page.filePath === current) ? current : this.defaultPagePath();
                if (!next) return this.openInitialPage();
                const projectMetadataChanged = changedPaths.some(filePath => (
                    filePath === '.math-workspace/config.json'
                    || filePath === '.math-workspace/definitions.json'
                    || filePath === '.math-workspace/symbols.json'
                ));
                const reloadCurrent = changedPaths.length === 0 || changedPaths.includes(current) || projectMetadataChanged;
                if (next && (next !== current || reloadCurrent)) return this.openPage(next, 'pop', '', next === current);
                return undefined;
            }).catch(error => console.error('[math-workspace] Math Workspace update failed', error));
        });
        this.realtimeEvents.addEventListener('reader-navigate', event => {
            try {
                const location = JSON.parse((event as MessageEvent<string>).data);
                if (typeof location?.filePath !== 'string') return;
                const line = Number(location.line);
                const column = Number(location.column);
                const sourceLocation = Number.isInteger(line) && line >= 1
                    ? { line, ...(Number.isInteger(column) && column >= 1 ? { column } : {}) }
                    : undefined;
                void this.openPage(location.filePath, 'push', '', false, sourceLocation);
            } catch (error) {
                console.error('[math-workspace] Reader location event was invalid', error);
            }
        });
    }
}

function startReader(): void {
    void initializeReaderHost().then(() => new ReaderApplication().start()).catch(error => {
        const root = document.getElementById('reader-app');
        if (!root) return;
        const message = error instanceof Error ? error.message : String(error);
        root.innerHTML = '<main class="reader-failure"><h1>Math Workspace</h1><pre>' + escapeHtml(message) + '</pre></main>';
        const retry = document.createElement('button');
        retry.className = 'tool-button';
        readerText(retry, () => readerPreferences.snapshot().language === 'zh' ? '重试' : 'Retry');
        const dispose = readerPreferences.subscribe(() => refreshReaderLabels(retry));
        retry.addEventListener('click', dispose, { once: true });
        retry.addEventListener('click', startReader); root.firstElementChild?.append(retry);
    });
}
startReader();
