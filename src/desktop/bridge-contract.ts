export type RpcId = number | string;
export type AgentRuntime = 'codex' | 'agy';

export interface SessionTokenCounts {
    input?: number;
    output?: number;
    cached?: number;
    cachedWrite?: number;
    reasoning?: number;
    tokens?: number;
}

export interface DesktopSessionUsage {
    last: SessionTokenCounts;
    total?: SessionTokenCounts;
    used?: number;
    window?: number;
}

export type AgentEvent = (
    | { kind: 'connection'; state: 'connecting' | 'ready' | 'disconnected'; message?: string }
    | { kind: 'notification'; method: string; params: any }
    | { kind: 'request'; id: RpcId; method: string; params: any }
) & { projectRoot?: string; runtime?: AgentRuntime };

export interface DesktopSessionTab {
    id: string;
    threadId?: string;
    title?: string;
    scroll?: number;
    provider?: string;
    model?: string;
    effort?: string;
    runtime?: AgentRuntime;
}

export type DesktopModelPreference = Pick<DesktopSessionTab, 'runtime' | 'provider' | 'model' | 'effort'>;

export interface DesktopSessionGroup {
    id: string;
    name: string;
    threads: Array<{ id: string; title: string }>;
}

export interface DesktopSessionLayout {
    tabs: DesktopSessionTab[];
    activeTabId?: string;
    groups: DesktopSessionGroup[];
    usage?: Record<string, DesktopSessionUsage>;
}

export interface DesktopTab {
    path: string;
    title: string;
    scroll: number;
}

export type DesktopMode = 'manuscript' | 'drafts' | 'lean' | 'revision' | 'publication' | 'seminar';

export interface DesktopProjectView {
    tabs: DesktopTab[];
    activePath?: string;
    draftPath?: string;
    collapsedDraftGroups?: string[];
    mode?: DesktopMode;
    threadId?: string;
    sessions?: DesktopSessionLayout;
    chatOpen?: boolean;
    chatWidth?: number;
    leanId?: string;
    leanPath?: string;
    editionView?: 'archive' | 'publication';
    revisionView?: 'changes' | 'propositions' | 'symbols';
    revisionPath?: string;
}

export interface DesktopLayoutPatch {
    project?: { root: string; view: DesktopProjectView };
    lastProject?: string;
    closedProject?: string;
    chatOpen?: boolean;
    chatWidth?: number;
    preferences?: DesktopLayout['preferences'];
    temporaryModel?: DesktopModelPreference;
    leanReviewModel?: DesktopModelPreference;
}

export interface DesktopLayout {
    lastProject?: string;
    chatOpen?: boolean;
    chatWidth?: number;
    preferences?: { language: 'auto' | 'zh' | 'en'; theme: 'auto' | 'light' | 'dark' };
    temporaryModel?: DesktopModelPreference;
    leanReviewModel?: DesktopModelPreference;
    projects: Record<string, DesktopProjectView>;
}

export interface DesktopBridge {
    platform: string;
    request(method: string, params?: Record<string, unknown>): Promise<any>;
    respond(id: RpcId, result?: unknown, error?: string): Promise<void>;
    onAgentEvent(listener: (event: AgentEvent) => void): () => void;
    onWindowCloseBlocked(listener: () => void): () => void;
    pendingRequests(): Promise<AgentEvent[]>;
    beginProjectChange(): Promise<void>;
    endProjectChange(): Promise<void>;
    newProjectWindow(): Promise<void>;
    loadLayout(): Promise<DesktopLayout>;
    saveLayout(layout: DesktopLayoutPatch): Promise<void>;
    openExternal(url: string): Promise<void>;
}
