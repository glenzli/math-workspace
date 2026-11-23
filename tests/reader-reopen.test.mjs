import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { sourceFixture } from './reader-source-context.test.mjs';
import { readerRecoveryFixture } from './reader-app.test.mjs';
import { readerToolbarHarness } from './reader-toolbar-menu.test.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), require = createRequire(import.meta.url);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

export async function testReaderReopen() {
    await testHostReopen();
    await testApplicationReopen();
    const fixture = await sourceFixture('reopen');
    let gateway;
    const starts = new Map(), closes = new Map(), barriers = [];
    try {
        const directory = path.join(fixture.root, 'bundle');
        await build({ entryPoints: { gateway: path.join(repo, 'src/mcp/reader-app-gateway.ts'), server: path.join(repo, 'src/reader/server.ts') },
            outdir: directory, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', tsconfig: path.join(repo, 'tsconfig.cli.json') });
        const { ReaderAppGateway } = require(path.join(directory, 'gateway.cjs'));
        const { startReaderServer } = require(path.join(directory, 'server.cjs'));
        let started = 0;
        const start = async options => {
            const opening = starts.get(options.rootPath); starts.delete(options.rootPath);
            if (opening) await opening.promise;
            const reader = await startReaderServer({ ...options, staticRoot: path.join(repo, 'out/reader'), recentProjectsPath: path.join(fixture.root, 'recent.json'), locationRegistryPath: path.join(fixture.root, 'locations.json') });
            started++;
            return { get rootPath() { return reader.rootPath; }, port: reader.port, url: reader.url,
                async close() { const closing = closes.get(options.rootPath); closes.delete(options.rootPath); if (closing) await closing.promise; await reader.close(); } };
        };
        gateway = new ReaderAppGateway(fixture.linked, start);
        const request = () => gateway.issueOpenRequest();
        const key = 'a'.repeat(32);
        const json = async (view, route = '/api/state') => JSON.parse(Buffer.from((await gateway.request(view, route)).body, 'base64').toString());
        const first = request();
        assert.equal((await gateway.open(key, fixture.main, false, 'book/01-first.md', first)).ready, true);
        assert.equal((await json(key)).rootPath, fixture.main, 'Fresh explicit roots override defaults.');
        const count = started;
        await gateway.open(key, fixture.main, false, 'book/01-first.md', first);
        assert.equal(started, count, 'The same invocation delivered twice is idempotent.');
        const second = request(); await gateway.open(key, fixture.linked, false, 'book/01-first.md', second);
        assert.equal((await json(key, '/api/source-context')).worktree, 'linked');
        assert.equal((await json(key)).rootPath, fixture.linked);
        const third = request(); await gateway.open(key, fixture.main, false, 'book/01-first.md', third);
        assert.equal((await json(key, '/api/source-context')).branch, 'main', 'A reused panel really switches from linked worktree to main checkout.');
        const token = (await json(key)).requestToken;
        const page = request(); await gateway.open(key, fixture.main, false, 'book/02-second.md', page);
        assert.notEqual((await json(key)).requestToken, token);
        assert.equal((await json(key, '/api/plugin-context')).pagePath, 'book/02-second.md', 'Same-root page selection is applied.');
        await assert.rejects(gateway.open(key, fixture.linked, false, undefined, second), /superseded/);
        await assert.rejects(gateway.open(key, fixture.main, false, 'book/01-first.md', page), /target changed/);
        const retained = (await json(key)).requestToken;
        await assert.rejects(gateway.open(key, path.join(fixture.root, 'missing'), false, undefined, request()));
        await assert.rejects(gateway.open(key, fixture.linked, false, '../project/book/01-first.md', request()), /inside the selected/);
        assert.equal((await json(key)).rootPath, fixture.main); assert.equal((await json(key)).requestToken, retained);

        const slow = deferred(); barriers.push(slow); starts.set(fixture.linked, slow);
        const oldRequest = request(), newerRequest = request();
        const older = gateway.open(key, fixture.linked, false, 'book/01-first.md', oldRequest); older.catch(() => {});
        await gateway.open(key, fixture.main, false, 'book/02-second.md', newerRequest);
        slow.resolve(); await assert.rejects(older, /superseded/);
        assert.equal((await json(key)).rootPath, fixture.main, 'A slow earlier startup cannot replace a newer successful selection.');
        const cancelled = deferred(); barriers.push(cancelled); starts.set(fixture.linked, cancelled);
        const pending = gateway.open(key, fixture.linked, false, undefined, request()); pending.catch(() => {});
        const failed = request();
        assert.equal((await gateway.open(key, undefined, false, undefined, failed, false, true)).ready, false);
        cancelled.resolve(); await assert.rejects(pending, /superseded/);
        assert.equal((await json(key)).rootPath, fixture.main, 'A failed later invocation also supersedes an earlier in-flight selection.');
        const beforeResume = started;
        await gateway.open(key, fixture.linked, true, 'book/01-first.md', undefined, true);
        assert.equal(started, beforeResume); assert.equal((await json(key)).rootPath, fixture.main, 'Recovery cannot restore an obsolete saved root over an existing view.');

        const closing = deferred(); barriers.push(closing); closes.set(fixture.main, closing);
        const late = request();
        const close = gateway.closeView(key);
        await assert.rejects(gateway.open(key, fixture.linked, false, undefined, late), /panel is closed/);
        await assert.rejects(gateway.open(key, fixture.main, false, 'book/02-second.md', page), /panel is closed/);
        closing.resolve(); await close;
        await assert.rejects(gateway.request(key, '/api/state'), /view not found/);
        await assert.rejects(gateway.open(key, fixture.linked, false, undefined, late), /panel is closed/, 'A retired key never revives after teardown.');
        const freshKey = 'b'.repeat(32); await gateway.open(freshKey, fixture.main, false, undefined, request());
        assert.equal((await json(freshKey)).rootPath, fixture.main, 'A new panel uses a new identity.');
        const restarted = new ReaderAppGateway(undefined, start);
        try {
            const view = 'c'.repeat(32);
            const context = async () => JSON.parse(Buffer.from((await restarted.request(view, '/api/plugin-context')).body, 'base64'));
            const selected = request();
            assert.equal((await restarted.open(view, fixture.linked, false, 'book/01-first.md', selected)).ready, true,
                'The panel can open an explicit selection issued by another MCP process.');
            assert.deepEqual(await context(), { projectRoot: fixture.linked, pagePath: 'book/01-first.md' });
            const delayed = request(), local = restarted.issueOpenRequest();
            await restarted.open(view, fixture.main, false, 'book/02-second.md', local);
            await assert.rejects(restarted.open(view, fixture.linked, false, 'book/01-first.md', delayed), /superseded/);
            assert.deepEqual(await context(), { projectRoot: fixture.main, pagePath: 'book/02-second.md' });
            await restarted.open(view, fixture.linked, true, 'book/01-first.md', undefined, true);
            assert.deepEqual(await context(), { projectRoot: fixture.main, pagePath: 'book/02-second.md' });
            await restarted.open(view, fixture.linked, false, 'book/02-second.md', request());
            assert.deepEqual(await context(), { projectRoot: fixture.linked, pagePath: 'book/02-second.md' });
        } finally { await restarted.close(); }
    } finally { barriers.forEach(barrier => barrier.resolve()); await gateway?.close(); await fixture.close(); }
}

async function testHostReopen() {
    const session = randomUUID(), f = await readerRecoveryFixture({ projectRoot: '/old-worktree', pagePath: 'book/one.md' }, { session, sequence: 1, issuedAt: 1 });
    const events = [];
    f.exports.subscribeReaderLaunch(event => events.push(event));
    const seed = (sequence, root, pagePath, error, issuer = session, issuedAt = sequence) => ({ ...(error ? { isError: true, content: [{ type: 'text', text: error }] } : {}),
        _meta: { ...(root ? { reader: { projectRoot: root, ...(pagePath ? { pagePath } : {}) } } : {}), readerOpenRequest: { session: issuer, sequence, issuedAt } } });
    const send = value => f.receive({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: value });
    const flush = async () => { await f.flush(); await f.flush(); };
    const complete = async (call, root, token) => {
        f.reply(call, { structuredContent: { ready: true } }); await flush();
        const state = f.calls('reader_request').at(-1); assert.equal(state.params.arguments.route, '/api/state');
        f.json(state, { available: true, rootPath: root, requestToken: token, revision: 1, pages: [] }); await flush();
    };
    try {
        const prime = f.exports.readerHostFetch('/api/state'); prime.catch(() => {});
        f.json(f.calls('reader_request').at(-1), { rootPath: '/old-worktree', requestToken: 'old-token' }); await prime;
        const delayed = f.exports.readerHostFetch('/api/page?path=book/one.md'); delayed.catch(() => {});
        const delayedCall = f.calls('reader_request').at(-1);
        const main = seed(2, '/main', 'book/two.md'); send(main);
        const mainCall = f.calls('reader_view').at(-1);
        const newer = seed(3, '/newest', 'book/three.md'); send(newer);
        const newestCall = f.calls('reader_view').at(-1);
        await complete(newestCall, '/newest', 'newest-token');
        const currentPage = f.exports.readerHostFetch('/api/page?path=book/three.md'); currentPage.catch(() => {}); await flush();
        const currentCall = f.calls('reader_request').at(-1);
        assert.equal(currentCall.params.arguments.route, '/api/page?path=book/three.md', 'The newest ready selection reads immediately while the superseded operation is still pending.');
        f.json(currentCall, { filePath: 'book/three.md' }); await currentPage;
        f.reply(mainCall, { structuredContent: { ready: true } }); await flush();
        f.json(delayedCall, { filePath: 'book/one.md' }); await assert.rejects(delayed, /superseded/);
        assert.equal(f.exports.readerSearch(), '?path=book%2Fthree.md');
        assert.equal(events.filter(event => event.phase === 'ready').length, 1);
        const count = f.calls('reader_view').length;
        send(main); send(newer); f.globals({ toolResponseMetadata: { mcp_tool_result: newer } }); await flush();
        assert.equal(f.calls('reader_view').length, count, 'Duplicate globals/notifications and out-of-order notifications cannot replay selections.');
        f.exports.persistReaderState({ projectRoot: '/newest', pagePath: 'book/three.md', scrollTop: 678 });
        send(seed(4, '/newest', 'book/four.md'));
        await complete(f.calls('reader_view').at(-1), '/newest', 'four-token');
        assert.equal(f.exports.readerSearch(), '?path=book%2Ffour.md', 'Explicit same-root page resets saved scroll.');
        f.exports.persistReaderState({ projectRoot: '/newest', pagePath: 'book/four.md', scrollTop: 789 });
        send(seed(5, '/newest'));
        await complete(f.calls('reader_view').at(-1), '/newest', 'resume-token');
        assert.equal(f.exports.readerSearch(), '?path=book%2Ffour.md&readerScroll=789');
        send(seed(6, '/missing'));
        f.reply(f.calls('reader_view').at(-1), { isError: true, content: [{ type: 'text', text: 'The selected folder is unavailable.' }] }); await flush();
        f.json(f.calls('reader_request').at(-1), { rootPath: '/newest', requestToken: 'resume-token' }); await flush();
        assert.equal(events.at(-1).phase, 'error'); assert.match(events.at(-1).message, /unavailable/);
        assert.equal(f.exports.readerSearch(), '?path=book%2Ffour.md&readerScroll=789', 'Failed reopening retains the previous target and position.');
        send(seed(7, '/slow', 'book/one.md')); const pending = f.calls('reader_view').at(-1);
        send(seed(8, undefined, undefined, 'The selected file no longer exists.'));
        const failed = f.calls('reader_view').at(-1); assert.equal(failed.params.arguments.failed, true);
        f.reply(failed, { structuredContent: { ready: false } }); await flush();
        f.json(f.calls('reader_request').at(-1), { rootPath: '/newest', requestToken: 'resume-token' }); await flush();
        f.reply(pending, { structuredContent: { ready: true } }); await flush();
        assert.equal(events.at(-1).phase, 'error'); assert.equal(f.exports.readerSearch(), '?path=book%2Ffour.md&readerScroll=789');
        send(seed(9, '/main', 'book/two.md')); await complete(f.calls('reader_view').at(-1), '/main', 'main-token');
        assert.equal(f.exports.readerSearch(), '?path=book%2Ftwo.md', 'An error does not freeze later valid reopening.');
        const canonicalGlobals = seed(10, '/main', 'book/globals.md');
        f.globals({ toolResponseMetadata: canonicalGlobals._meta });
        assert.equal(f.calls('reader_view').at(-1).params.arguments.pagePath, 'book/globals.md', 'Legacy hosts can deliver canonical toolResponseMetadata directly.');
        await complete(f.calls('reader_view').at(-1), '/main', 'globals-token');
        assert.equal(f.exports.readerSearch(), '?path=book%2Fglobals.md');
        const nextSession = randomUUID();
        const restarted = seed(1, '/restarted', 'book/new.md', undefined, nextSession, 13);
        send(restarted); await complete(f.calls('reader_view').at(-1), '/restarted', 'restart-token');
        const restartCount = f.calls('reader_view').length;
        send(seed(11, '/old-worktree', undefined, undefined, session, 12)); await flush();
        assert.equal(f.calls('reader_view').length, restartCount, 'Delayed notifications from another launcher cannot reopen an old selection.');
        send(seed(12, '/older', 'book/old.md', undefined, session, 14));
        const earlier = f.calls('reader_view').at(-1);
        send(seed(2, '/newer', 'book/newer.md', undefined, nextSession, 15));
        await complete(f.calls('reader_view').at(-1), '/newer', 'newer-token');
        f.reply(earlier, { structuredContent: { ready: true } }); await flush();
        assert.equal(f.exports.readerSearch(), '?path=book%2Fnewer.md');
        send(seed(13, '/main', 'book/later.md', undefined, session, 16));
        await complete(f.calls('reader_view').at(-1), '/main', 'later-token');
        assert.equal(f.exports.readerSearch(), '?path=book%2Flater.md', 'Earlier launchers can still send fresh selections.');
    } finally { await f.dispose(); }
}

async function testApplicationReopen() {
    const h = await readerToolbarHarness();
    try {
        h.app.pageAnalysis = { cancel() {} };
        let opened = 0; h.app.openInitialPage = async () => { opened++; }; h.app.installRealtimeUpdates = () => {};
        h.app.article.textContent = 'Old checkout content';
        const id = h.app.pageRequestId;
        await h.app.readerLaunchChanged({ phase: 'opening' });
        assert.equal(h.app.root.getAttribute('aria-busy'), 'true'); assert(h.app.pageRequestId > id);
        await h.app.readerLaunchChanged({ phase: 'ready', state: { available: true, projectId: 'new-project', rootPath: '/main', language: 'zh', revision: 1, pages: [], definitions: [] } });
        assert.equal(h.app.state.rootPath, '/main'); assert.equal(opened, 1); assert.equal(h.app.article.textContent, '');
        assert.equal(h.app.root.getAttribute('aria-busy'), null);
        await h.app.readerLaunchChanged({ phase: 'error', message: 'Unavailable' });
        assert.equal(h.app.state.rootPath, '/main'); assert.equal(opened, 1); assert.match(h.app.liveStatus.textContent, /未能打开/);
    } finally { h.restore(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testReaderReopen();
