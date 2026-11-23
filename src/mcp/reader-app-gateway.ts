import * as path from 'node:path';
import { startReaderServer, type FormalReaderServer } from '../reader/server';
import { resolveReaderTarget } from '../reader/open-target';
import type { ReaderOpenRequest } from '../reader/open-request';

const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs/promises');

const { fetch, AbortController, TextDecoder } = globalThis as any;

interface ReaderEvent { sequence: number; type: string; data: string }
interface ReaderView {
    reader: FormalReaderServer;
    openedRoot?: string;
    pagePath?: string;
    abort: any;
    events: ReaderEvent[];
    sequence: number;
    listeners: Set<() => void>;
}
interface OpenAttempt {
    generation: number;
    request?: ReaderOpenRequest;
    target: string;
    pending?: Promise<{ ready: boolean }>;
}

/** Keeps local Reader APIs on the server side of MCP, with one lifetime per app instance. */
export class ReaderAppGateway {
    private closed = false;
    private views = new Map<string, ReaderView>();
    private attempts = new Map<string, OpenAttempt>();
    private creating = new Map<string, Set<Promise<unknown>>>();
    private readonly session = randomUUID();
    private launchSequence = 0;
    private retiring = new Set<Promise<unknown>>();
    private closedViews = new Set<string>();

    constructor(private readonly defaultRoot?: string, private readonly startReader: typeof startReaderServer = startReaderServer) {}

    issueOpenRequest(): ReaderOpenRequest {
        return { session: this.session, sequence: ++this.launchSequence, issuedAt: performance.timeOrigin + performance.now() };
    }

    async open(key: string, projectRoot?: string, launcher = false, pagePath?: string,
        request?: ReaderOpenRequest, resume = false, failed = false): Promise<{ ready: boolean }> {
        if (this.closed) throw new Error('Math Workspace panel is closed.');
        if (!/^[a-f0-9]{32}$/.test(key)) throw new Error('Invalid Reader view identity.');
        if (this.closedViews.has(key)) throw new Error('Math Workspace panel is closed.');
        // Codex can resolve the selection and run the panel in separate MCP processes.
        if (request && (!Number.isSafeInteger(request.sequence) || request.sequence < 1
            || request.session === this.session && request.sequence > this.launchSequence)) throw new Error('Invalid Reader opening request.');
        const previous = this.attempts.get(key);
        const target = JSON.stringify([projectRoot || '', launcher, pagePath || '', failed]);
        if (request && previous?.request) {
            const last = previous.request;
            const sameSession = request.session === last.session;
            const earlier = sameSession ? request.sequence < last.sequence
                : request.issuedAt !== undefined && last.issuedAt !== undefined && request.issuedAt < last.issuedAt;
            if (earlier) throw new Error('Reader opening request was superseded.');
            if (sameSession && request.sequence === last.sequence) {
                if (previous.target !== target) throw new Error('Reader opening request target changed.');
                if (previous.pending) return previous.pending;
                return { ready: !failed && this.views.has(key) };
            }
        }
        if (!request && previous?.target === target && this.views.has(key)) return { ready: true };
        // Missing-view recovery resumes the actual existing view, never an old saved target.
        if (resume && this.views.has(key)) return { ready: true };
        if (!this.views.has(key) && !this.creating.has(key) && new Set([...this.views.keys(), ...this.creating.keys()]).size >= 16) {
            throw new Error('Close an unused Math Workspace panel before opening another.');
        }
        const attempt: OpenAttempt = { generation: (previous?.generation || 0) + 1, request, target };
        this.attempts.set(key, attempt);
        if (failed) { attempt.pending = Promise.resolve({ ready: false }); return attempt.pending; }
        const pending = this.replace(key, attempt, projectRoot, launcher, pagePath);
        attempt.pending = pending;
        if (!this.creating.has(key)) this.creating.set(key, new Set());
        this.creating.get(key)!.add(pending);
        try { return await pending; }
        finally {
            this.creating.get(key)?.delete(pending);
            if (!this.creating.get(key)?.size) this.creating.delete(key);
        }
    }

    private async replace(key: string, attempt: OpenAttempt, projectRoot?: string, launcher = false, pagePath?: string): Promise<{ ready: true }> {
        const requested = projectRoot || (launcher ? undefined : this.defaultRoot);
        const target = requested ? await resolveReaderTarget(path.resolve(requested)) : undefined;
        if (pagePath) {
            if (!target || path.isAbsolute(pagePath) || pagePath.includes('\\') || path.extname(pagePath).toLowerCase() !== '.md') throw new Error('Choose a Markdown page inside the selected folder.');
            const page = await fs.realpath(path.resolve(target.rootPath, pagePath));
            const relative = path.relative(target.rootPath, page);
            if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)
                || !(await fs.stat(page)).isFile()) throw new Error('Choose a Markdown page inside the selected folder.');
        }
        const reader = await this.startReader({ rootPath: target?.rootPath, initialPagePath: pagePath || target?.pagePath });
        if (this.closed || this.attempts.get(key) !== attempt) {
            await reader.close(); throw new Error('Reader opening request was superseded.');
        }
        const selectedPage = pagePath || target?.pagePath;
        if (selectedPage && !target?.configurationError) {
            try {
                const response = await fetch(reader.url + '/api/page?path=' + encodeURIComponent(selectedPage));
                if (!response.ok) throw new Error('The selected Markdown page is unavailable in this Reader.');
                await response.body?.cancel();
            } catch (error) { await reader.close(); throw error; }
        }
        if (this.closed || this.attempts.get(key) !== attempt) { await reader.close(); throw new Error('Reader opening request was superseded.'); }
        const view: ReaderView = { reader, openedRoot: reader.rootPath, pagePath: selectedPage, abort: new AbortController(), events: [], sequence: 0, listeners: new Set() };
        const previous = this.views.get(key);
        this.views.set(key, view);
        void this.watch(view);
        if (previous) {
            previous.abort.abort(); previous.listeners.forEach(notify => notify());
            const retiring = previous.reader.close().catch(error => console.warn('[math-workspace] Previous Reader close failed', error));
            this.retiring.add(retiring); void retiring.finally(() => this.retiring.delete(retiring));
        }
        return { ready: true };
    }

    private async watch(view: ReaderView): Promise<void> {
        while (!view.abort.signal.aborted) {
            try {
                const response = await fetch(view.reader.url + '/api/events', { signal: view.abort.signal });
                if (!response.ok || !response.body) throw new Error('Reader updates are unavailable.');
                const stream = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                while (!view.abort.signal.aborted) {
                    const chunk = await stream.read();
                    if (chunk.done) break;
                    buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r/g, '');
                    let end: number;
                    while ((end = buffer.indexOf('\n\n')) >= 0) {
                        const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
                        const type = block.match(/^event: (.+)$/m)?.[1];
                        const data = block.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
                        if (!type || !['workspace-update', 'reader-navigate'].includes(type)) continue;
                        view.events.push({ sequence: ++view.sequence, type, data });
                        if (view.events.length > 32) view.events.shift();
                        view.listeners.forEach(notify => notify());
                    }
                }
            } catch { if (view.abort.signal.aborted) return; }
            if (!view.abort.signal.aborted) await new Promise<void>(resolve => {
                const timer = setTimeout(done, 1000);
                function done() { clearTimeout(timer); view.abort.signal.removeEventListener('abort', done); resolve(); }
                view.abort.signal.addEventListener('abort', done, { once: true });
            });
        }
    }

    async request(key: string, route: string, method = 'GET', headers: Record<string, string> = {}, body?: string) {
        const view = this.views.get(key);
        if (!view) throw new Error('Reader view not found.');
        const rawPath = route.split('?')[0];
        if (!/^\/api\/[a-z0-9/-]+$/.test(rawPath) || rawPath === '/api/events' || /(?:^|\/)\.\.(?:\/|$)|%2e|%2f|%5c/i.test(rawPath)) {
            throw new Error('Invalid Reader API path.');
        }
        if (rawPath === '/api/plugin-context') {
            if (method !== 'GET') throw new Error('Reader context supports GET only.');
            return { status: 200, headers: { 'content-type': 'application/json' },
                body: Buffer.from(JSON.stringify({ projectRoot: view.reader.rootPath,
                    ...(view.openedRoot === view.reader.rootPath && view.pagePath ? { pagePath: view.pagePath } : {}) })).toString('base64') };
        }
        const allowedHeaders: Record<string, string> = {};
        for (const [name, value] of Object.entries(headers)) {
            if (['content-type', 'x-math-workspace-token', 'x-math-workspace-project'].includes(name.toLowerCase())) allowedHeaders[name.toLowerCase()] = value;
        }
        const response = await fetch(view.reader.url + route, { method, headers: allowedHeaders, body, signal: view.abort.signal });
        const bytes = Buffer.from(await response.arrayBuffer());
        if (this.views.get(key) !== view) throw new Error('Reader opening request was superseded.');
        if (bytes.length > 16 * 1024 * 1024) throw new Error('Reader response is too large.');
        const responseHeaders: Record<string, string> = {};
        for (const name of ['content-type', 'content-security-policy']) {
            const value = response.headers.get(name); if (value) responseHeaders[name] = value;
        }
        return { status: response.status, headers: responseHeaders, body: bytes.toString('base64') };
    }

    async updates(key: string, cursor: number, waitMs: number) {
        const view = this.views.get(key);
        if (!view) throw new Error('Reader view not found.');
        if (view.sequence <= cursor && !view.abort.signal.aborted) await new Promise<void>(resolve => {
            const timer = setTimeout(done, waitMs);
            function done() { clearTimeout(timer); view.listeners.delete(done); resolve(); }
            view.listeners.add(done);
        });
        const missed = view.events.length && cursor < view.events[0].sequence - 1;
        const events = view.events.filter(event => event.sequence > cursor);
        if (missed) events.unshift({ sequence: view.sequence, type: 'workspace-update', data: '{"changedPaths":[]}' });
        return { cursor: view.sequence, events };
    }

    async closeView(key: string): Promise<void> {
        this.closedViews.add(key);
        this.attempts.delete(key);
        const view = this.views.get(key);
        this.views.delete(key);
        if (view) {
            view.abort.abort(); view.listeners.forEach(notify => notify());
            await view.reader.close();
        }
        await Promise.allSettled([...(this.creating.get(key) || [])]);
    }

    async close(): Promise<void> {
        this.closed = true;
        await Promise.allSettled([...this.creating.values()].flatMap(pending => [...pending]));
        await Promise.allSettled([...this.views.keys()].map(key => this.closeView(key)));
        await Promise.allSettled([...this.retiring]);
    }
}
