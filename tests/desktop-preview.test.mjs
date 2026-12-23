import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(new URL('..', import.meta.url).pathname);

async function readerProcess(bundle, project, staticRoot, recentProjectsPath, locationRegistryPath) {
    const script = `
        const { startReaderServer } = require(process.argv[1]);
        const [rootPath, staticRoot, recentProjectsPath, locationRegistryPath] = process.argv.slice(2);
        (async () => {
            const reader = await startReaderServer({ rootPath, staticRoot, recentProjectsPath, locationRegistryPath, port: 0 });
            process.stdin.resume();
            process.stdin.once('end', async () => { await reader.close(); process.exit(0); });
            console.log(JSON.stringify({ url: reader.url }));
        })().catch(error => { console.error(error); process.exit(1); });`;
    const child = spawn(process.execPath, ['-e', script, bundle, project, staticRoot, recentProjectsPath, locationRegistryPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    try {
        const [line] = await Promise.race([once(lines, 'line'), once(child, 'exit').then(() => { throw new Error('Reader fixture exited before opening'); })]);
        const { url } = JSON.parse(line);
        return { child, url, async close() { const exited = once(child, 'exit'); child.stdin.end(); await exited; } };
    } catch (error) { child.kill(); throw error; }
}

export async function testDesktopPreview() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'math-desktop-preview-'));
    const workers = [];
    try {
        const bundle = path.join(temporary, 'bundle');
        await build({ entryPoints: [path.join(root, 'src/reader/web/desktop-sessions.ts'), path.join(root, 'src/reader/web/desktop-ai.ts'), path.join(root, 'src/reader/web/desktop-passage-diff.ts'), path.join(root, 'src/desktop/conversation.ts'), path.join(root, 'src/reader/web/desktop-conversations.ts'), path.join(root, 'src/mcp/conversation-history.ts'), path.join(root, 'src/reader/server.ts')],
            outdir: bundle, entryNames: '[name]', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', tsconfig: path.join(root, 'tsconfig.cli.json') });
        const { normalizeSessionLayout } = require(path.join(bundle, 'desktop-sessions.cjs'));
        const { groupAgyModels, agyQuota, codexQuota, codexUsage } = require(path.join(bundle, 'desktop-ai.cjs'));
        const { passageDiffLines } = require(path.join(bundle, 'desktop-passage-diff.cjs'));
        const { archiveItems, buildConversationHandoff, exchangeText } = require(path.join(bundle, 'conversation.cjs'));
        const { DesktopConversations } = require(path.join(bundle, 'desktop-conversations.cjs'));
        const { readConversationHistory } = require(path.join(bundle, 'conversation-history.cjs'));
        const legacy = normalizeSessionLayout(undefined, 'legacy-thread');
        assert.equal(legacy.tabs[0].threadId, 'legacy-thread');
        const session = normalizeSessionLayout({ activeTabId: 'draft-b', tabs: [
            { id: 'draft-a' }, { id: 'draft-b', model: 'gpt-6.2-sol', effort: 'max' },
            { id: 'history', threadId: 'thread-a', scroll: 123 }, { id: 'duplicate', threadId: 'thread-a' }
        ], groups: [{ id: 'proof', name: '证明', threads: [{ id: 'thread-a', title: 'A' }] }, { id: 'edition', name: '出版', threads: [{ id: 'thread-a', title: 'A' }] }] });
        assert.deepEqual(session.tabs.map(tab => tab.id), ['draft-a', 'draft-b', 'history']);
        assert.equal(session.activeTabId, 'draft-b'); assert.equal(session.tabs[1].effort, 'max');
        assert.equal(session.tabs[2].scroll, 123); assert.equal(session.groups[1].threads.length, 0);
        const withUsage = normalizeSessionLayout({ tabs: [{ id: 'a', threadId: 'agy:session-a' }], groups: [], usage: { 'agy:session-a': { last: { input: 120, cached: 20, invalid: 1 }, total: { input: 350, output: 32 } } } });
        assert.equal(withUsage.tabs[0].runtime, 'agy');
        assert.equal(normalizeSessionLayout({ tabs: [{ id: 'a', threadId: 'agy:session-a', runtime: 'codex', provider: 'openai' }], groups: [] }).tabs[0].runtime, 'codex');
        assert.deepEqual(withUsage.usage['agy:session-a'], { last: { input: 120, cached: 20 }, total: { input: 350, output: 32 } });
        const models = groupAgyModels([{ id: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' }, { id: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' }, { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' }]);
        assert.deepEqual(models[0].variants, { xhigh: 'gemini-4-neon-xhigh', low: 'gemini-4-neon-low' });
        assert.deepEqual(models[0].supportedReasoningEfforts.map(item => item.reasoningEffort), ['low', 'xhigh']);
        assert.equal(models[1].model, 'gemini-pro-orchestrator'); assert.equal(models[1].variants, undefined);
        assert.equal(codexQuota({ rateLimits: { primary: { usedPercent: 90 } }, rateLimitsByLimitId: { codex: { limitName: 'Codex', primary: { usedPercent: 20, windowDurationMins: 300 } } } })[0].buckets[0].remaining, 0.8);
        assert.equal(agyQuota([{ name: 'Models', buckets: [{ window: 'weekly', remaining_fraction: 0.4 }, { window: '5h', remaining_fraction: null }] }])[0].buckets[1].remaining, undefined);
        assert.deepEqual(codexUsage({ last: { inputTokens: 120, cachedInputTokens: 20 }, total: { inputTokens: 350, outputTokens: 32 }, modelContextWindow: 1000 }), { last: { input: 120, cached: 20 }, total: { input: 350, output: 32 }, window: 1000, used: 120 });

        const codexLane = { id: 'native-codex', runtime: 'codex', provider: 'openai', receivedThrough: 1 };
        const agyLane = { id: 'agy:native-agy', runtime: 'agy', provider: 'agy', receivedThrough: 1 };
        const exchange = (id, lane, question, answer) => ({
            id, laneId: lane.id, runtime: lane.runtime, model: lane.runtime === 'codex' ? 'gpt-6.2-sol' : 'gemini-neon', effort: 'high', status: 'completed',
            items: [{ id: id + '-user', type: 'userMessage', content: [{ type: 'text', text: question }] },
                { id: id + '-tool', type: 'mcpToolCall', result: 'excluded TOOL TRACE' },
                { id: id + '-answer', type: 'agentMessage', text: answer }]
        });
        const history = { id: codexLane.id, title: 'Proof', updatedAt: 1, lanes: [codexLane, agyLane], exchanges: [
            exchange('a', codexLane, 'Old question', 'Old proof'),
            exchange('b', agyLane, 'Check $x=1$.', 'Assume $x\\in R$.'),
            exchange('c', codexLane, 'Follow-up', 'Use $x^2=1$.')
        ] };
        const handoff = buildConversationHandoff(history, codexLane);
        assert.deepEqual(handoff.info, { through: 3, forwarded: 1, excerpted: 0, omitted: 0 });
        assert.match(handoff.text, /Assume \$x\\in R\$/);
        assert.doesNotMatch(handoff.text, /Old proof|Use \$x\^2|TOOL TRACE/);
        assert.match(buildConversationHandoff(history, agyLane).text, /Use \$x\^2=1\$/);
        assert.equal(buildConversationHandoff(history, { ...agyLane, receivedThrough: 3 }).text, undefined);
        const longHistory = { ...history, exchanges: [...history.exchanges, exchange('d', agyLane, 'Bounded question', 'start\n' + '数学🧮'.repeat(8000) + '\nend')] };
        const bounded = buildConversationHandoff(longHistory, codexLane);
        assert.ok(bounded.text.length <= 14000);
        assert.ok(bounded.info.excerpted && bounded.info.omitted);
        assert.match(bounded.text, /omitted/);
        const archived = archiveItems([{ id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Exact prompt  ' }, { type: 'text', text: 'Source: book.md:3' }, { type: 'text', text: handoff.text }] }], handoff.text);
        assert.deepEqual(archived[0].content.map(item => item.text), ['Exact prompt  ', 'Source: book.md:3']);

        const temporaryHistory = new DesktopConversations({ request() { throw new Error('Temporary discussion must stay in memory'); } }, true);
        const tempRecord = await temporaryHistory.create(codexLane.id, 'Temporary', { ...codexLane, receivedThrough: 0 }, []);
        await temporaryHistory.link(tempRecord, { ...agyLane, receivedThrough: 0 });
        await temporaryHistory.append(tempRecord, history.exchanges[0], 0);
        await temporaryHistory.append(tempRecord, history.exchanges[1], 1);
        assert.equal(tempRecord.lanes[1].receivedThrough, 1);
        assert.doesNotMatch(buildConversationHandoff(tempRecord, tempRecord.lanes[0], true).text, /read_conversation_history/);
        temporaryHistory.reset(); assert.equal(temporaryHistory.record(codexLane.id), undefined);

        const store = path.join(temporary, 'transcripts'), boundRoot = path.join(temporary, 'project-a');
        const hash = value => createHash('sha256').update(value).digest('hex');
        await fs.mkdir(path.join(store, hash(boundRoot)), { recursive: true });
        await fs.writeFile(path.join(store, hash(boundRoot), hash(history.id) + '.json'), JSON.stringify({ ...history, root: boundRoot }));
        const expected = exchangeText(history.exchanges[1]);
        const first = await readConversationHistory(store, boundRoot, history.id, 2, 0, 16);
        const second = await readConversationHistory(store, boundRoot, history.id, 2, first.nextOffset, 1000);
        assert.equal(first.text + second.text, expected);
        await assert.rejects(readConversationHistory(store, boundRoot + '-different', history.id, 2));
        await assert.rejects(readConversationHistory(store, boundRoot, '../outside', 1));

        const old = '保留\n令 $x=0$，则结论成立。\n结束', next = '保留\n令 $x=1$，则结论成立。\n结束';
        const rows = passageDiffLines(old, next, { startLine: 2, count: 1, beforeStartLine: 2, beforeCount: 1 });
        assert.deepEqual(rows.map(row => [row.kind, row.line, row.changed?.value]), [['remove', 2, '0'], ['add', 2, '1']]);
        for (const row of rows) assert.equal(row.changed.before + row.changed.value + row.changed.after, row.text);
        assert.deepEqual(passageDiffLines(old, next, { startLine: 2, count: 0, beforeStartLine: 2, beforeCount: 1 }).map(row => row.kind), ['remove']);

        const projects = await Promise.all(['project-a', 'project-b'].map(async label => {
            const project = path.join(temporary, label); await fs.mkdir(path.join(project, '.math-workspace'), { recursive: true });
            await fs.writeFile(path.join(project, '.math-workspace/config.json'), '{}\n');
            await fs.writeFile(path.join(project, '01-page.md'), `# ${label}\n\nMath $x=1$.\n`);
            return fs.realpath(project);
        }));
        const staticRoot = path.join(temporary, 'static'); await fs.mkdir(staticRoot); await fs.writeFile(path.join(staticRoot, 'index.html'), '<title>Desktop fixture</title>');
        const recent = path.join(temporary, 'recent.json'), registry = path.join(temporary, 'instances.json');
        const started = await Promise.allSettled(projects.map(project => readerProcess(path.join(bundle, 'server.cjs'), project, staticRoot, recent, registry)));
        for (const result of started) if (result.status === 'fulfilled') workers.push(result.value); else throw result.reason;
        const state = await Promise.all(workers.map(worker => fetch(worker.url + '/api/state').then(response => response.json())));
        assert.deepEqual(state.map(item => item.rootPath), projects);
        const bindings = await Promise.all(workers.map(worker => fetch(worker.url + '/api/project-binding').then(response => response.json())));
        assert.deepEqual(bindings.map(item => item.rootPath), projects);
        const initial = JSON.parse(await fs.readFile(registry, 'utf8')).instances;
        assert.deepEqual(new Set(initial.map(item => item.rootPath)), new Set(projects));
        const recentHistory = await fetch(workers[0].url + '/api/projects/recent').then(response => response.json());
        assert.deepEqual(new Set(recentHistory.recentProjects.map(item => item.rootName)), new Set(['project-a', 'project-b']));
        const close = () => fetch(workers[0].url + '/api/projects/close', { method: 'POST', headers: { 'content-type': 'application/json', 'x-math-workspace-token': state[0].requestToken }, body: '{}' });
        assert.equal((await fetch(workers[0].url + '/api/projects/close', { method: 'POST' })).status, 403);
        assert.equal((await (await close()).json()).available, false);
        assert.equal((await fetch(workers[1].url + '/api/project-binding').then(response => response.json())).rootPath, projects[1]);
        assert.deepEqual(JSON.parse(await fs.readFile(registry, 'utf8')).instances.map(item => item.rootPath), [projects[1]]);
        const reopen = await fetch(workers[0].url + '/api/projects/recent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: recentHistory.recentProjects.find(item => item.rootName === 'project-a').id }) });
        assert.equal((await reopen.json()).rootPath, projects[0]);
        assert.equal(JSON.parse(await fs.readFile(registry, 'utf8')).instances.length, 2);
        await Promise.all(workers.splice(0).map(worker => worker.close()));
        assert.equal(JSON.parse(await fs.readFile(registry, 'utf8')).instances.length, 0);
        console.log('Desktop sessions, exact passage increments, concurrent Reader registration, independent project close and reopen passed.');
    } finally {
        await Promise.allSettled(workers.map(worker => worker.close()));
        await fs.rm(temporary, { recursive: true, force: true });
    }
}
