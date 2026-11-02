type ReaderState = { projectRoot?: string; pagePath?: string; scrollTop?: number; uiPreferences?: string };
import type { ReaderReferenceContent } from './reader-references';
import type { ReaderOpenRequest } from '../open-request';
type HostWindow = Window & { openai?: {
    widgetState?: ReaderState; toolOutput?: unknown; toolResponseMetadata?: unknown;
    setWidgetState?: (state: ReaderState) => void; requestDisplayMode?: (request: { mode: string }) => Promise<unknown>;
    openExternal?: (request: { href: string }) => Promise<unknown>;
    displayMode?: 'inline' | 'fullscreen' | 'pip';
    theme?: 'light' | 'dark'; locale?: string;
} };
const host = typeof window === 'undefined' ? undefined : window as HostWindow;
const embedded = typeof document !== 'undefined' && Boolean(document.documentElement?.hasAttribute?.('data-math-workspace-app'));
const pending = new Map<number, { method: string; resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
let sequence = 0, parentOrigin = '*', stopped = false;
let closing: Promise<unknown> | undefined;
let recovering: Promise<void> | undefined;
let viewGeneration = 0;
let selectionGeneration = 0;
let hostInitialized = false;
let seedVersion = 0;
let initialRequest: ReaderOpenRequest | undefined;
let currentSession: string | undefined;
const seenRequests = new Map<string, number>();
const retiredSessions = new Set<string>();
const opening = new Map<string, Promise<void>>();
const selectionWaiters = new Set<() => void>();
let pendingProjectSelection: { root?: string } | undefined;
export interface ReaderLaunchEvent { phase: 'opening' | 'ready' | 'error'; state?: any; message?: string }
const launchListeners = new Set<(event: ReaderLaunchEvent) => void>();
export function subscribeReaderLaunch(listener: (event: ReaderLaunchEvent) => void): () => void {
    launchListeners.add(listener); return () => launchListeners.delete(listener);
}
function launchEvent(event: ReaderLaunchEvent): void {
    selectionWaiters.forEach(listener => listener());
    launchListeners.forEach(listener => listener(event));
}

async function waitForCurrentOpening(): Promise<void> {
    while (currentSession && opening.has(currentSession)) {
        const work = opening.get(currentSession)!;
        await new Promise<void>(resolve => {
            const done = () => { selectionWaiters.delete(done); resolve(); };
            selectionWaiters.add(done); void work.then(done, done);
        });
    }
}
let requestToken: string | undefined;
const reconnectListeners = new Set<(state: string) => void>();
let search = '';
let restoredPage = false;
let referenceDraftAvailable = false;
let saved: ReaderState = host?.openai?.widgetState || {};
let initial: ReaderState & { launcher?: boolean } | undefined;
let initialError: Error | undefined;
let receiveSeed: (() => void) | undefined;
const viewKey = embedded ? crypto.randomUUID().replaceAll('-', '') : '';

export interface ReaderHostContext { theme?: 'light' | 'dark'; locale?: string; displayMode?: 'inline' | 'fullscreen' | 'pip'; availableDisplayModes?: string[]; }
const hostContextListeners = new Set<(context: ReaderHostContext) => void>();
const standardHostContext: ReaderHostContext = {};
const legacyHostContext: ReaderHostContext = {};
function patchHostContext(target: ReaderHostContext, context: unknown): void {
    if (!context || typeof context !== 'object' || Array.isArray(context)) return;
    const patch = context as Record<string, unknown>;
    const previous = { ...legacyHostContext, ...standardHostContext };
    if (typeof patch.locale === 'string' && patch.locale.trim()) target.locale = patch.locale;
    if (patch.theme === 'light' || patch.theme === 'dark') target.theme = patch.theme;
    if (patch.displayMode === 'inline' || patch.displayMode === 'fullscreen' || patch.displayMode === 'pip') target.displayMode = patch.displayMode;
    if (Array.isArray(patch.availableDisplayModes) && patch.availableDisplayModes.every(mode => typeof mode === 'string')) target.availableDisplayModes = [...patch.availableDisplayModes];
    const current = { ...legacyHostContext, ...standardHostContext };
    if (current.locale !== previous.locale || current.theme !== previous.theme || current.displayMode !== previous.displayMode
        || JSON.stringify(current.availableDisplayModes) !== JSON.stringify(previous.availableDisplayModes)) {
        hostContextListeners.forEach(listener => listener({ ...current }));
    }
}
export function subscribeReaderHostContext(listener: (context: ReaderHostContext) => void): () => void {
    hostContextListeners.add(listener);
    listener({ ...legacyHostContext, ...standardHostContext });
    return () => hostContextListeners.delete(listener);
}
export function readerHostPreferenceStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
    if (!embedded || !host?.openai?.setWidgetState) return;
    return { getItem: () => typeof saved.uiPreferences === 'string' ? saved.uiPreferences : null,
        setItem: (_key, value) => {
            const next = { ...saved, uiPreferences: value };
            host.openai!.setWidgetState!(next);
            saved = next;
        } };
}
if (embedded) {
    patchHostContext(legacyHostContext, host?.openai);
    addEventListener('openai:set_globals', (event: Event) => {
        if (!stopped) {
            const globals = (event as CustomEvent)?.detail?.globals;
            patchHostContext(legacyHostContext, globals);
            acceptLegacyLaunch(globals);
        }
    });
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function launchState(value: unknown): typeof initial {
    const state = objectValue(value);
    if (!state || state.projectRoot !== undefined && (typeof state.projectRoot !== 'string' || !state.projectRoot.trim())
        || state.pagePath !== undefined && (typeof state.pagePath !== 'string' || !state.pagePath.trim())
        || !state.projectRoot && state.launcher !== true) return;
    return { ...(typeof state.projectRoot === 'string' ? { projectRoot: state.projectRoot } : {}),
        ...(typeof state.pagePath === 'string' ? { pagePath: state.pagePath } : {}), launcher: state.launcher === true };
}

function acceptLaunchResult(value: unknown): void {
    const result = objectValue(value);
    if (!result) return;
    const metadata = objectValue(result._meta);
    const rawRequest = objectValue(metadata?.readerOpenRequest) || objectValue(result.readerOpenRequest);
    const openRequest = typeof rawRequest?.session === 'string' && Number.isSafeInteger(rawRequest.sequence) && Number(rawRequest.sequence) > 0
        ? { session: rawRequest.session, sequence: Number(rawRequest.sequence) } : undefined;
    const next = [metadata?.reader, objectValue(result.structuredContent)?.reader, result.reader].map(launchState).find(Boolean);
    const failed = result.isError === true || result.status === 'error';
    if (!next && !failed) return;
    if (openRequest) {
        if (retiredSessions.has(openRequest.session) || openRequest.sequence <= (seenRequests.get(openRequest.session) || 0)) return;
        seenRequests.set(openRequest.session, openRequest.sequence);
    } else if (initial || initialError || hostInitialized) return; // Legacy restoration has no replay ordering.
    const text = Array.isArray(result.content) ? result.content.map(objectValue).find(item => item?.type === 'text')?.text : undefined;
    const error = failed ? new Error(typeof text === 'string' ? text : 'The selected document could not be opened.') : undefined;
    if (hostInitialized && openRequest) {
        let work: Promise<void>;
        work = reopenReader(next, error, openRequest).finally(() => {
            if (opening.get(openRequest.session) === work) opening.delete(openRequest.session);
        });
        opening.set(openRequest.session, work); return;
    }
    seedVersion++;
    initialRequest = openRequest;
    initialError = error;
    if (result.isError === true || result.status === 'error') {
        initial = undefined;
    } else {
        initial = next;
    }
    receiveSeed?.();
}

function acceptLegacyLaunch(value: unknown): void {
    const globals = objectValue(value), metadata = objectValue(globals?.toolResponseMetadata);
    for (const result of [metadata?.mcp_tool_result, metadata?.call_tool_result, metadata, globals?.toolOutput]) acceptLaunchResult(result);
}

export function isReaderApp(): boolean { return embedded; }
export function isReaderPageRestored(): boolean { return restoredPage; }
export function canReferenceReaderInConversation(): boolean { return embedded && referenceDraftAvailable && !stopped; }
function send(message: object): void { parent.postMessage({ jsonrpc: '2.0', ...message }, parentOrigin); }
function request(method: string, params: object = {}, allowStopped = false): Promise<any> {
    if (stopped && !allowStopped) return Promise.reject(new Error('Math Workspace panel is closed.'));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Math Workspace host did not respond.')); }, 25000);
        pending.set(id, { method, resolve, reject, timer }); send({ id, method, params });
    });
}
async function call(name: string, arguments_: object, allowStopped = false): Promise<any> {
    const result = await request('tools/call', { name, arguments: arguments_ }, allowStopped);
    if (result.isError) throw new Error(result.content?.find((item: any) => item.type === 'text')?.text || 'Reader is unavailable.');
    return result.structuredContent;
}
if (embedded) addEventListener('message', event => {
    const message = event.data;
    if (event.source !== parent || message?.jsonrpc !== '2.0' || (parentOrigin !== '*' && event.origin !== parentOrigin)) return;
    if (message.method === 'ui/resource-teardown') {
        if (!closing) {
            stopped = true;
            pending.forEach(work => { clearTimeout(work.timer); work.reject(new Error('Math Workspace panel is closed.')); });
            pending.clear();
            closing = call('close_reader_view', { viewKey }, true).catch(() => {});
        }
        void closing.finally(() => {
            if (message.id !== undefined) send({ id: message.id, result: {} });
        });
    } else if (message.method === 'ui/notifications/host-context-changed') {
        // Context notifications follow initialization, which pins the parent's origin.
        if (!stopped && parentOrigin !== '*') patchHostContext(standardHostContext, message.params);
    } else if (message.method === 'ui/notifications/tool-result') {
        if (!stopped) acceptLaunchResult(message.params);
    } else if (message.id !== undefined && pending.has(message.id)) {
        const work = pending.get(message.id)!; pending.delete(message.id); clearTimeout(work.timer);
        if (parentOrigin === '*') parentOrigin = event.origin;
        if (!stopped && !message.error && work.method === 'ui/initialize') patchHostContext(standardHostContext, message.result?.hostContext);
        message.error ? work.reject(new Error(message.error.message)) : work.resolve(message.result);
    }
});

export async function initializeReaderHost(): Promise<void> {
    if (!embedded) return;
    const initialized = await request('ui/initialize', { appInfo: { name: 'math-workspace', version: '0.5.7' }, appCapabilities: {}, protocolVersion: '2026-01-26' });
    referenceDraftAvailable = Boolean(initialized.hostCapabilities?.message
        && initialized.hostCapabilities?.experimental?.['openai/message']?.draft);
    send({ method: 'ui/notifications/initialized' });
    if (!initial) acceptLegacyLaunch(host?.openai);
    if (!initial && !initialError) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { receiveSeed = undefined; reject(new Error('Math Workspace launch context did not arrive.')); }, 25000);
        receiveSeed = () => { clearTimeout(timer); receiveSeed = undefined; resolve(); };
    });
    while (true) {
        const version = seedVersion, selected = initial, openRequest = initialRequest;
        if (initialError) throw initialError;
        if (!selected) throw new Error('Math Workspace launch context did not arrive.');
        const state = selectedState(selected);
        try { await call('reader_view', { viewKey, launcher: selected.launcher === true,
            ...(state.projectRoot ? { projectRoot: state.projectRoot } : {}), ...(state.pagePath ? { pagePath: state.pagePath } : {}),
            ...(openRequest ? { openRequest } : {}) }); }
        catch (error) { if (version !== seedVersion) continue; throw error; }
        if (version !== seedVersion) continue;
        currentSession = openRequest?.session;
        commitSelectedState(state);
        hostInitialized = true; break;
    }
    document.documentElement.classList.add('reader-embedded');
}

function selectedState(selected: NonNullable<typeof initial>): ReaderState {
    const resume = selected.projectRoot && saved.projectRoot === selected.projectRoot ? saved : {};
    restoredPage = !selected.pagePath && Boolean(resume.pagePath);
    return { ...resume, ...selected, ...(selected.pagePath ? { scrollTop: undefined } : {}) };
}

function commitSelectedState(state: ReaderState): void {
    saved = { projectRoot: state.projectRoot, pagePath: state.pagePath, scrollTop: state.scrollTop,
        ...(saved.uiPreferences ? { uiPreferences: saved.uiPreferences } : {}) };
    const query = new URLSearchParams();
    if (state.pagePath) query.set('path', state.pagePath);
    if (state.scrollTop) query.set('readerScroll', String(state.scrollTop));
    search = query.size ? '?' + query : '';
}

async function reopenReader(selected: typeof initial, error: Error | undefined, openRequest: ReaderOpenRequest): Promise<void> {
    const current = () => !stopped && !retiredSessions.has(openRequest.session) && seenRequests.get(openRequest.session) === openRequest.sequence;
    const known = currentSession === openRequest.session;
    if (known) { selectionGeneration++; viewGeneration++; launchEvent({ phase: 'opening' }); }
    const state = selected ? selectedState(selected) : undefined;
    try {
        await call('reader_view', { viewKey, launcher: selected?.launcher === true,
            ...(state?.projectRoot ? { projectRoot: state.projectRoot } : {}), ...(state?.pagePath ? { pagePath: state.pagePath } : {}),
            openRequest, ...(error ? { failed: true } : {}) });
        if (!current()) return;
        if (currentSession && currentSession !== openRequest.session) retiredSessions.add(currentSession);
        currentSession = openRequest.session;
        if (!known) { selectionGeneration++; viewGeneration++; launchEvent({ phase: 'opening' }); }
        if (error) throw error;
        const response = readerResponse(await call('reader_request', { viewKey, route: '/api/state' }));
        if (!response.ok) throw new Error(await response.text());
        const snapshot = await response.json();
        if (!current()) return;
        requestToken = snapshot.requestToken;
        commitSelectedState(state!);
        pendingProjectSelection = { root: state?.projectRoot };
        reconnectListeners.forEach(listener => listener(JSON.stringify(snapshot)));
        launchEvent({ phase: 'ready', state: snapshot });
    } catch (failure) {
        if (!current()) return;
        const message = failure instanceof Error ? failure.message : String(failure);
        if (message.includes('request expired')) {
            retiredSessions.add(openRequest.session);
            if (known) launchEvent({ phase: 'error', message });
            return;
        }
        if (message.includes('request was superseded')) return;
        // Another successful selection may have committed just before this failed attempt.
        // Reconcile the actual retained view instead of presenting stale source identity.
        try {
            const response = readerResponse(await call('reader_request', { viewKey, route: '/api/state' }));
            const snapshot = response.ok ? await response.json() : undefined;
            if (current() && snapshot && (snapshot.rootPath !== saved.projectRoot || requestToken && snapshot.requestToken !== requestToken)) {
                const contextResponse = readerResponse(await call('reader_request', { viewKey, route: '/api/plugin-context' }));
                const context = await contextResponse.json();
                if (current()) {
                    commitSelectedState({ projectRoot: context.projectRoot, pagePath: context.pagePath });
                    pendingProjectSelection = { root: context.projectRoot };
                    requestToken = snapshot.requestToken;
                    reconnectListeners.forEach(listener => listener(JSON.stringify(snapshot)));
                    launchEvent({ phase: 'ready', state: snapshot });
                }
            }
        } catch { /* The original opening error remains visible; never claim a different target is ready. */ }
        if (!current()) return;
        launchEvent({ phase: 'error', message });
    }
}

// Plugin resources may have opaque origins. Keep their navigation in view state.
export function readerSearch(): string { return embedded ? search : location.search; }
export function readerHistory(mode: 'push' | 'replace', state: object, url: string): void {
    if (embedded) { search = url.startsWith('?') ? url.split('#')[0] : ''; return; }
    if (mode === 'push') history.pushState(state, '', url);
    else history.replaceState(state, '', url);
}

function readerResponse(result: any): Response {
    const bytes = Uint8Array.from(atob(result.body), character => character.charCodeAt(0));
    return new Response(bytes, { status: result.status, headers: result.headers });
}

function isMissingView(error: unknown): boolean {
    return error instanceof Error && error.message === 'Reader view not found.';
}

async function recoverReaderView(generation: number): Promise<void> {
    if (stopped) throw new Error('Math Workspace panel is closed.');
    while (true) {
        if (generation !== viewGeneration) return;
        const candidates = [...opening].filter(([session]) => !retiredSessions.has(session)).map(([, work]) => work);
        if (!candidates.length) break;
        if (currentSession && opening.has(currentSession)) await waitForCurrentOpening();
        else await Promise.race(candidates);
    }
    if (generation !== viewGeneration) return;
    if (!recovering) recovering = (async () => {
        const selection = selectionGeneration;
        await call('reader_view', { viewKey, launcher: true, resume: true,
            ...(saved.projectRoot ? { projectRoot: saved.projectRoot } : {}), ...(saved.pagePath ? { pagePath: saved.pagePath } : {}) });
        // The restarted Reader has a new request token even when its revision is unchanged.
        const response = readerResponse(await call('reader_request', { viewKey, route: '/api/state' }));
        if (!response.ok) throw new Error(await response.text());
        const state = await response.json();
        if (stopped) throw new Error('Math Workspace panel is closed.');
        if (selection !== selectionGeneration) return;
        requestToken = state.requestToken;
        viewGeneration++;
        reconnectListeners.forEach(listener => listener(JSON.stringify(state)));
    })().finally(() => { recovering = undefined; });
    await recovering;
}

export async function readerHostFetch(route: string, options: RequestInit = {}): Promise<Response> {
    if (currentSession && opening.has(currentSession)) await waitForCurrentOpening();
    if (recovering) await recovering;
    const generation = viewGeneration;
    const selection = selectionGeneration;
    const headers = Object.fromEntries(new Headers(options.headers).entries());
    const method = (options.method || 'GET').toUpperCase();
    const read = () => {
        const currentHeaders = requestToken && headers['x-math-workspace-token']
            ? { ...headers, 'x-math-workspace-token': requestToken } : headers;
        return call('reader_request', { viewKey, route, method, headers: currentHeaders,
            ...(typeof options.body === 'string' ? { body: options.body } : {}) });
    };
    let result;
    try { result = await read(); }
    catch (error) {
        if (!isMissingView(error)) throw error;
        await recoverReaderView(generation);
        // Preserve mutation outcomes: only a failed read is automatically replayed, once.
        if (method !== 'GET') throw error;
        if (selection !== selectionGeneration) {
            if (['/api/state', '/api/source-context', '/api/plugin-context'].includes(route)) return readerHostFetch(route, options);
            throw new Error('Reader opening request was superseded.');
        }
        result = await read();
    }
    if (selection !== selectionGeneration) {
        if (method === 'GET' && ['/api/state', '/api/source-context', '/api/plugin-context'].includes(route)) return readerHostFetch(route, options);
        throw new Error('Reader opening request was superseded.');
    }
    const response = readerResponse(result);
    if (method === 'GET' && route === '/api/state' && response.ok) {
        const snapshot = await response.clone().json(); requestToken = snapshot.requestToken;
    }
    return response;
}

export function persistReaderState(value: ReaderState): void {
    if (currentSession && opening.has(currentSession) || pendingProjectSelection && value.projectRoot !== pendingProjectSelection.root) return;
    pendingProjectSelection = undefined;
    // Scroll can be saved before the asynchronous project context lookup finishes.
    saved = { ...saved, ...value, projectRoot: value.projectRoot ?? saved.projectRoot };
    host?.openai?.setWidgetState?.(saved);
}

export function readerExpansionTarget(): 'fullscreen' | 'browser' {
    const context = { ...legacyHostContext, ...standardHostContext };
    // Desktop's fullscreen MCP mode is the side panel itself, not a larger window.
    return context.displayMode === 'fullscreen' || context.availableDisplayModes && !context.availableDisplayModes.includes('fullscreen') ? 'browser' : 'fullscreen';
}

export async function expandReader(position: { pagePath?: string; scrollTop?: number } = {}): Promise<'fullscreen' | 'browser'> {
    if (readerExpansionTarget() === 'fullscreen') {
        const result = host?.openai?.requestDisplayMode
            ? await host.openai.requestDisplayMode({ mode: 'fullscreen' })
            : await request('ui/request-display-mode', { mode: 'fullscreen' });
        if ((result as { mode?: string })?.mode === 'fullscreen') {
            patchHostContext(standardHostContext, { displayMode: 'fullscreen' });
            return 'fullscreen';
        }
    }
    const response = await readerHostFetch('/api/plugin-context');
    if (!response.ok) throw new Error('Reader context is unavailable.');
    const context = await response.json();
    // Use the independent browser service: closing the embedded view must not close it.
    const launch = await call('open', { ...(context.projectRoot ? { projectRoot: context.projectRoot } : {}),
        ...(position.pagePath || saved.pagePath ? { pagePath: position.pagePath || saved.pagePath } : {}) });
    const url = new URL(launch.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) throw new Error('Invalid local Reader URL.');
    const scroll = position.scrollTop ?? saved.scrollTop;
    if (scroll && scroll > 0) url.searchParams.set('readerScroll', String(scroll));
    if (host?.openai?.openExternal) await host.openai.openExternal({ href: url.href });
    else await request('ui/open-link', { url: url.href });
    return 'browser';
}

export async function referenceReaderInConversation(content: ReaderReferenceContent[]): Promise<void> {
    if (!canReferenceReaderInConversation()) throw new Error('This panel cannot add references to the conversation input.');
    if (!content.length) throw new Error('Select source material before adding a reference.');
    await request('ui/message', { role: 'user', content, _meta: { 'openai/message': { target: 'active', send: false } } });
}

export interface ReaderEvents {
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
    close(): void;
}
export function readerHostEvents(): ReaderEvents {
    let closed = false, cursor = 0;
    const listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();
    const reconnect = (state: string) => {
        cursor = 0;
        if (!closed && !stopped) listeners.get('reader-reconnect')?.forEach(listener => listener(new MessageEvent('reader-reconnect', { data: state })));
    };
    reconnectListeners.add(reconnect);
    const poll = async () => {
        while (!closed && !stopped) {
            const generation = viewGeneration;
            try {
                const result = await call('reader_updates', { viewKey, cursor, waitMs: 15000 });
                if (closed || stopped) return;
                if (generation !== viewGeneration) continue;
                cursor = result.cursor;
                for (const event of result.events) listeners.get(event.type)?.forEach(listener => listener(new MessageEvent(event.type, { data: event.data })));
            } catch (error) {
                if (closed || stopped) return;
                if (isMissingView(error)) {
                    try { await recoverReaderView(generation); continue; }
                    catch (recoveryError) { error = recoveryError; }
                }
                if (closed || stopped) return;
                console.warn('[math-workspace] Reader updates will reconnect', error);
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
    };
    void poll();
    return { addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
    }, close() { closed = true; listeners.clear(); reconnectListeners.delete(reconnect); } };
}
