import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const repo = path.resolve(new URL('..', import.meta.url).pathname);
const primary = { runtime: 'codex', provider: 'openai', model: 'gpt-6.2-sol', effort: 'max', label: 'GPT-6.2 Sol' };
const auxiliary = { runtime: 'agy', provider: 'agy', model: 'gemini-4-helium-high', effort: 'high', label: 'Gemini Helium' };
const models = { primary, auxiliary };
const answer = (message, details = {}) => ({ messages: [JSON.stringify({ message, handoff: message, ...details })], status: 'completed', usage: { last: { input: 10, output: 5 } } });
const decision = (action, question = '') => answer(`Decision ${action}`, { action, question, rationale: 'A mathematical reason.' });
const wait = async condition => { for (let attempt = 0; attempt < 300 && !condition(); attempt++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(condition(), 'Expected seminar activity'); };

export async function testSeminar() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'math-workspace-seminar-'));
    const root = await fs.realpath(directory);
    let reader;
    try {
        const bundle = path.join(root, 'test.cjs');
        await build({ stdin: { contents: ['src/desktop/seminar.ts', 'src/reader/seminars.ts', 'src/reader/web/desktop-readonly-agent.ts', 'src/reader/web/reader-references.ts', 'src/reader/server.ts']
            .map(file => 'export * from ' + JSON.stringify(path.join(repo, file))).join('\n'), resolveDir: repo }, bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
            tsconfig: path.join(repo, 'tsconfig.cli.json'), logLevel: 'silent' });
        const h = require(bundle);
        const project = path.join(root, 'project'); await fs.mkdir(path.join(project, '.math-workspace'), { recursive: true });
        await fs.writeFile(path.join(project, '.math-workspace/config.json'), '{}');
        await fs.writeFile(path.join(project, 'book.md'), '# Demo\n\nSource untouched.\n');
        assert.equal(h.distinctSeminarModels(primary, auxiliary), true);
        assert.equal(h.distinctSeminarModels(primary, { ...primary, runtime: 'agy', provider: 'agy', model: 'gpt-6.2-luna' }), false);
        assert.equal(h.distinctSeminarModels(primary, { ...primary, model: 'o3', label: 'o3' }), false);
        assert.equal(h.seminarBudget(7), true); assert.equal(h.seminarBudget(31), false);
        assert.equal(h.seminarBudget(3, 4), false);
        assert.deepEqual(h.parseSeminarAnswer(['{"message":"Short answer","handoff":""}'], false), { text: 'Short answer', handoff: 'Short answer' });
        const longMarkdown = '定理 $\\mathbb{N}$ 与证明。'.repeat(240);
        assert.ok(longMarkdown.length > 4000 && longMarkdown.length < 6000);
        assert.equal(h.parseSeminarAnswer([JSON.stringify({ message: longMarkdown, handoff: '' })], false).text, longMarkdown);
        assert.equal(h.parseSeminarAnswer(['Markdown $n+1$'], false, true).text, 'Markdown $n+1$');
        assert.equal(h.parseSeminarAnswer(['{"message":"Full message","handoff":'], false).text, 'Full message');
        assert.throws(() => h.parseSeminarAnswer(['Markdown without a decision'], true, true), /structured seminar response/);
        assert.deepEqual(h.inferSeminarMention('@Gemini 请检查反例', models), { recipient: 'auxiliary', text: '请检查反例' });
        assert.deepEqual(h.inferSeminarMention('@GPT-6.2 Sol Check.', models), { recipient: 'primary', text: 'Check.' });
        assert.equal(h.inferSeminarMention('Use @h-abcdef', models), undefined);
        assert.equal(h.readerReferenceMarkdown('line 1\n$\\alpha$ and beta\nline 3', { filePath: 'book.md', startLine: 2, endLine: 2 }, '$\\alpha$'), '$\\alpha$');
        assert.deepEqual(await h.listSeminars(project), { seminars: [], unavailable: [] });
        await assert.rejects(fs.access(path.join(project, '.math-workspace/seminars')));

        function fixture(script, initial = h.newSeminar(randomUUID(), models)) {
            const calls = [], lanes = [], claimed = new Set();
            const records = [];
            const runner = new h.SeminarRunner(initial, {
                id: randomUUID, language: 'en', changed: record => records.push(record),
                claim: async id => { assert.ok(!claimed.has(id)); claimed.add(id); },
                release: async id => { assert.ok(claimed.delete(id)); },
                load: id => h.getSeminar(project, id), save: record => h.saveSeminar(project, record),
                lane(model, role) {
                    const lane = { model, role, cancelled: false, closed: false, pending: undefined,
                        turn(prompt, outputSchema) {
                            assert.ok(!lane.closed && !lane.cancelled);
                            const n = calls.filter(call => call.lane === lane).length;
                            calls.push({ role, prompt, outputSchema, lane, n });
                            const raw = script(lane, n, prompt);
                            if (raw !== 'defer') return Promise.resolve(raw);
                            return new Promise(resolve => { lane.pending = value => { lane.pending = undefined; resolve(value); }; });
                        },
                        cancel() { lane.cancelled = true; lane.pending?.({ messages: ['UNFINISHED AUXILIARY'], status: 'cancelled' }); },
                        async close() { lane.closed = true; }
                    };
                    lanes.push(lane); return lane;
                }
            });
            return { runner, calls, lanes, claimed, records };
        }

        const first = fixture((lane, n) => n === 0 ? 'defer' : lane.role === 'auxiliary' ? answer('Peer follow-up: counterexample.') : n === 1 ? decision('consult', 'Does the boundary case hold?') : decision('conclude'));
        const firstTask = first.runner.submit('Conjecture α: $n+0=n$.', 7);
        await wait(() => first.calls.length === 2);
        const [lead, peer] = first.calls;
        assert.equal(lead.role, 'primary'); assert.equal(peer.role, 'auxiliary');
        const context = prompt => JSON.parse(prompt.split('Shared material: ')[1]);
        assert.deepEqual(context(lead.prompt), context(peer.prompt));
        assert.equal(context(lead.prompt).currentUserInput, 'Conjecture α: $n+0=n$.');
        assert.doesNotMatch(peer.prompt, /lead opening/);
        lead.lane.pending(answer('The lead opening proves the identity.'));
        await wait(() => first.runner.record.messages.some(item => item.role === 'primary' && item.status === 'completed'));
        assert.equal(first.calls.length, 2, 'Lead cannot see or respond until both opening calls finish.');
        peer.lane.pending(answer('Peer opening: use induction.'));
        await firstTask;
        const saved = first.runner.record;
        assert.equal(saved.status, 'concluded'); assert.equal(h.seminarCalls(saved), 5); assert.equal(saved.budget, 7);
        assert.deepEqual(first.calls.map(call => [call.role, call.n]), [['primary', 0], ['auxiliary', 0], ['primary', 1], ['auxiliary', 1], ['primary', 2]]);
        assert.match(first.calls[2].prompt, /Peer opening/); assert.doesNotMatch(first.calls[2].prompt, /The lead opening proves/);
        assert.match(first.calls[3].prompt, /Does the boundary case hold/); assert.doesNotMatch(first.calls[3].prompt, /Peer opening/);
        assert.match(first.calls[4].prompt, /Peer follow-up/); assert.equal(first.lanes.length, 2);
        assert.ok(first.lanes.every(lane => lane.closed)); assert.equal(first.claimed.size, 0);
        assert.deepEqual(h.seminarUsage(saved), { totals: { input: 50, output: 25 }, reported: 5 });
        assert.deepEqual(await h.getSeminar(project, saved.id), saved);

        const maxed = fixture((lane, n) => n === 0 ? answer('Independent work') : lane.role === 'primary' ? decision('consult', 'Another test?') : answer('Checked.'));
        await maxed.runner.submit('A hypothesis needing further checks.', 7);
        assert.equal(maxed.runner.record.status, 'budget'); assert.equal(maxed.calls.length, 7);
        assert.match(maxed.calls.at(-1).prompt, /No further two-call exchange fits/);
        assert.ok(!maxed.runner.record.messages.some(item => item.decision?.action === 'conclude'));
        await assert.rejects(maxed.runner.submit('Add a condition.', 7), /remaining model calls/);

        // The lead can answer a new input while the peer is still computing its older opening.
        const asynchronous = fixture((lane, n) => lane.role === 'auxiliary' ? 'defer' : n === 0 ? answer('Lead independent opening.')
            : n === 1 ? answer('Lead follows the new hypothesis.') : decision('conclude'));
        const prior = asynchronous.runner.submit('Original problem.', 7);
        await wait(() => asynchronous.calls.length === 2 && asynchronous.runner.record.messages.some(item => item.role === 'primary' && item.status === 'completed'));
        const peerLane = asynchronous.calls[1].lane;
        await asynchronous.runner.submit('Assume now that k is positive.', 7);
        await wait(() => asynchronous.runner.record.messages.some(item => item.phase === 'intervention' && item.status === 'completed'));
        assert.equal(asynchronous.calls.length, 3);
        assert.equal(asynchronous.calls[2].role, 'primary'); assert.equal(asynchronous.calls[2].lane, asynchronous.calls[0].lane);
        assert.equal(peerLane.cancelled, false); assert.ok(peerLane.pending, 'The slower original analysis must keep running.');
        assert.match(asynchronous.calls[2].prompt, /still working on an earlier input/);
        assert.match(asynchronous.calls[2].prompt, /Assume now that k is positive/);
        peerLane.pending(answer('Peer independent analysis on the original problem.'));
        await prior;
        assert.equal(asynchronous.runner.record.status, 'concluded'); assert.equal(h.seminarCalls(asynchronous.runner.record), 4);
        assert.equal(asynchronous.lanes.length, 2);
        assert.match(asynchronous.calls[3].prompt, /latest user input is version 2/);
        assert.match(asynchronous.calls[3].prompt, /finished answer addressed input 1/);
        assert.match(asynchronous.calls[3].prompt, /Peer independent analysis/);
        assert.equal(asynchronous.runner.record.messages.find(item => item.role === 'auxiliary').cycle, 1);

        // A busy lane receives accumulated user inputs once, and an explicitly addressed peer waits for its current turn.
        const coalesced = fixture((lane, n) => n === 0 ? 'defer' : lane.role === 'auxiliary' ? { messages: ['Peer direct Markdown $n+1$.'], status: 'completed' }
            : n === 1 ? answer('Lead answers both supplements.') : decision('conclude'));
        const running = coalesced.runner.submit('First idea from a manuscript.', 7, { source: { filePath: 'book.md', startLine: 2, endLine: 2, title: 'Demo theorem', text: 'Exact $\\alpha$ source.' } });
        await wait(() => coalesced.calls.length === 2);
        assert.deepEqual(context(coalesced.calls[0].prompt), context(coalesced.calls[1].prompt));
        assert.equal(context(coalesced.calls[0].prompt).currentSource.text, 'Exact $\\alpha$ source.');
        await coalesced.runner.submit('First supplement.', 7);
        await coalesced.runner.submit('Second supplement.', 7);
        await coalesced.runner.submit('Please check a boundary case.', 7, { recipient: 'auxiliary' });
        assert.equal(coalesced.calls.length, 2);
        coalesced.calls[0].lane.pending(answer('Lead opening.'));
        await wait(() => coalesced.runner.record.messages.some(item => item.phase === 'intervention' && item.status === 'completed'));
        assert.equal(coalesced.calls.length, 3); assert.match(coalesced.calls[2].prompt, /First supplement/); assert.match(coalesced.calls[2].prompt, /Second supplement/);
        assert.deepEqual(coalesced.runner.record.messages.find(item => item.phase === 'intervention').respondsTo, [2, 3]);
        coalesced.calls[1].lane.pending(answer('Peer earlier opening.'));
        await running;
        assert.equal(coalesced.runner.record.status, 'concluded'); assert.equal(coalesced.calls.length, 5);
        assert.equal(coalesced.calls[3].role, 'auxiliary'); assert.match(coalesced.calls[3].prompt, /Please check a boundary case/);
        assert.equal(coalesced.runner.record.messages.find(item => item.phase === 'direct').text, 'Peer direct Markdown $n+1$.');
        const direct = fixture((lane, n) => { assert.equal(lane.role, 'auxiliary'); return { messages: ['An explicitly addressed Markdown reply.'], status: 'completed' }; }, coalesced.runner.record);
        await direct.runner.submit('One additional question for Gemini.', 7, { recipient: 'auxiliary' });
        assert.equal(direct.calls.length, 1); assert.equal(direct.runner.record.status, 'awaiting-user'); assert.equal(h.seminarCalls(direct.runner.record), 6);

        // A decision made before a new user input cannot automatically send an obsolete question.
        const staleDecision = fixture((lane, n) => lane.role === 'auxiliary' ? answer('Peer opening') : n === 0 ? answer('Lead opening')
            : n === 1 ? 'defer' : n === 2 ? answer('Lead addresses changed assumptions') : decision('conclude'));
        const staleTask = staleDecision.runner.submit('Original assumption.', 7);
        await wait(() => staleDecision.calls.length === 3);
        await staleDecision.runner.submit('Replace the original assumption.', 7);
        staleDecision.calls[2].lane.pending(decision('consult', 'OBSOLETE PEER QUESTION'));
        await staleTask;
        assert.equal(staleDecision.runner.record.status, 'concluded'); assert.equal(staleDecision.calls.length, 5);
        assert.equal(staleDecision.calls.filter(call => call.role === 'auxiliary').length, 1);
        assert.match(staleDecision.calls[3].prompt, /Replace the original assumption/);

        // Explicit pause interrupts both lanes without retroactively losing their reserved calls.
        const paused = fixture(() => 'defer');
        const pausedTask = paused.runner.submit('Pause test.', 7);
        await wait(() => paused.calls.length === 2); paused.runner.stop(); await pausedTask;
        assert.equal(paused.runner.record.status, 'stopped'); assert.equal(h.seminarCalls(paused.runner.record), 2);
        assert.ok(paused.lanes.every(lane => lane.cancelled));

        // A provider's valid long JSON with an empty handoff was historically misclassified. Recover it, then spend only the remaining moderator call.
        const historical = h.newSeminar(randomUUID(), models, 3), now = new Date().toISOString();
        historical.title = 'Recover the earlier analysis'; historical.status = 'failed'; historical.error = 'Both independent analyses must complete before discussion starts.';
        historical.messages = [{ id: randomUUID(), cycle: 1, at: now, text: 'Earlier question.', role: 'user', status: 'completed' },
            { id: randomUUID(), cycle: 1, at: now, text: 'Earlier GPT analysis.', role: 'primary', round: 0, phase: 'opening', model: primary, status: 'completed', handoff: 'Earlier GPT analysis.' },
            { id: randomUUID(), cycle: 1, at: now, text: JSON.stringify({ message: longMarkdown, handoff: '' }), role: 'auxiliary', round: 0, phase: 'opening', model: auxiliary, status: 'failed', error: h.SEMINAR_FORMAT_ERROR }];
        const historicRecord = await h.saveSeminar(project, historical);
        assert.equal(h.seminarRecoverableOpenings(historicRecord).auxiliary.text, longMarkdown);
        const recovered = fixture((lane, n) => { assert.equal(lane.role, 'primary'); return decision('conclude'); }, historicRecord);
        await recovered.runner.recover(3);
        assert.equal(recovered.calls.length, 1); assert.equal(recovered.runner.record.status, 'concluded');
        assert.equal(h.seminarCalls(recovered.runner.record), 3);
        assert.equal(recovered.runner.record.messages[2].text, longMarkdown);
        assert.equal(recovered.runner.record.messages[2].rawResponse, historical.messages[2].text);
        assert.match(recovered.calls[0].prompt, /Earlier GPT analysis/);

        const invalid = fixture((lane, n) => n === 0 ? answer('Opening') : { messages: ['Unstructured moderator answer'], status: 'completed' });
        await invalid.runner.submit('Malformed response check.', 7);
        assert.equal(invalid.runner.record.status, 'failed'); assert.equal(invalid.calls.length, 3);
        assert.equal(invalid.runner.record.messages.at(-1).text, 'Unstructured moderator answer');
        const restored = fixture((lane, n) => n === 0 ? answer('Independent retry') : decision('conclude'), await h.getSeminar(project, invalid.runner.record.id));
        await restored.runner.submit('Please try again with an explicit domain.', 7);
        assert.equal(restored.runner.record.status, 'concluded'); assert.equal(h.seminarCalls(restored.runner.record), 6);
        const stale = { ...saved, revision: saved.revision - 1 };
        await assert.rejects(h.saveSeminar(project, stale), /changed in another window/);
        const tampered = structuredClone(saved); tampered.messages[0].text = 'Overwritten topic';
        await assert.rejects(h.saveSeminar(project, tampered), /cannot be overwritten/);
        const listed = await h.listSeminars(project);
        assert.equal(listed.seminars.length, 8); assert.equal(listed.seminars.find(item => item.id === saved.id).used, 5);
        const corrupt = path.join(project, '.math-workspace/seminars', saved.id + '.json');
        await fs.rename(corrupt, corrupt + '.old'); await fs.symlink(path.join(project, 'book.md'), corrupt);
        await assert.rejects(h.getSeminar(project, saved.id), /regular file/);
        await assert.rejects(h.saveSeminar(project, saved), /regular file/);
        assert.equal((await h.listSeminars(project)).unavailable[0], saved.id);
        await fs.unlink(corrupt); await fs.rename(corrupt + '.old', corrupt);

        // A native lane reuses one ephemeral thread but never collects an earlier turn's output.
        const nativeCalls = [], listeners = new Set(), hidden = new Set();
        let turnCounter = 0;
        const bridge = { onAgentEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
            async request(method, params) {
                nativeCalls.push({ method, params }); assert.equal(params.reviewProject, project);
                if (method === 'thread/start') return { thread: { id: 'native-seminar' }, model: primary.model, modelProvider: primary.provider };
                if (method === 'turn/start') {
                    assert.ok(hidden.has(params.threadId)); const n = ++turnCounter, id = `native-turn-${n}`;
                    const emit = (method, payload) => { for (const listener of listeners) listener({ kind: 'notification', runtime: 'codex', projectRoot: project, method, params: { threadId: params.threadId, ...payload } }); };
                    emit('turn/started', { turn: { id } });
                    if (n === 2) emit('item/completed', { turnId: 'native-turn-1', item: { id: 'old-message', type: 'agentMessage', text: 'old' } });
                    emit('thread/tokenUsage/updated', { turnId: id, tokenUsage: { last: { inputTokens: 10 * n }, total: { inputTokens: 10 * n } } });
                    emit('turn/completed', { turn: { id, status: 'completed', items: [{ id, type: 'agentMessage', text: `answer ${n}` }] } });
                    return { turn: { id, status: 'inProgress' } };
                }
                return {};
            }
        };
        const lane = new h.DesktopReadOnlyAgentLane(bridge, hidden, project, primary, 'seminar');
        const one = await lane.turn('First', h.seminarAnswerSchema), two = await lane.turn('Follow-up', h.seminarDecisionSchema);
        assert.deepEqual(one.messages, ['answer 1']); assert.deepEqual(two.messages, ['answer 2']); assert.equal(two.usage.last.input, 20);
        await lane.close(); assert.equal(listeners.size, 0);
        assert.equal(nativeCalls.filter(call => call.method === 'thread/start').length, 1);
        assert.equal(nativeCalls[0].params.analysisPurpose, 'seminar'); assert.equal(nativeCalls[0].params.reviewOnly, true);
        assert.equal(nativeCalls.at(-1).method, 'thread/unsubscribe');

        // Readers serve only token-protected records bound to the chosen project.
        const staticRoot = path.join(root, 'static'); await fs.mkdir(staticRoot); await fs.writeFile(path.join(staticRoot, 'index.html'), '<title>Seminar fixture</title>');
        reader = await h.startReaderServer({ rootPath: project, staticRoot, recentProjectsPath: path.join(root, 'recent.json'), locationRegistryPath: path.join(root, 'instances.json'), port: 0 });
        const state = await fetch(reader.url + '/api/state').then(response => response.json());
        const url = reader.url + '/api/seminars';
        assert.equal((await fetch(url)).status, 403);
        assert.equal((await fetch(url, { headers: { 'x-math-workspace-token': state.requestToken, 'x-math-workspace-project': 'wrong' } })).status, 409);
        const headers = { 'x-math-workspace-token': state.requestToken, 'x-math-workspace-project': state.projectId, 'content-type': 'application/json' };
        assert.equal((await fetch(url, { headers }).then(r => r.json())).seminars.length, 8);
        assert.deepEqual((await fetch(url + '?id=' + saved.id, { headers }).then(r => r.json())).record, saved);
        const chinese = h.newSeminar(randomUUID(), models);
        chinese.title = '数学研讨'; chinese.status = 'stopped'; chinese.messages.push({ id: randomUUID(), cycle: 1, at: new Date().toISOString(), role: 'user', status: 'completed', text: '汉字与公式 $\\alpha$'.repeat(300) });
        const posted = await fetch(url, { method: 'POST', headers, body: JSON.stringify(chinese) });
        assert.equal(posted.status, 200); assert.equal((await posted.json()).messages[0].text, chinese.messages[0].text);
        assert.equal(await fs.readFile(path.join(project, 'book.md'), 'utf8'), '# Demo\n\nSource untouched.\n');
        console.log('Seminar independent openings, bounded moderation, intervention, native lane reuse, usage, and project persistence passed.');
    } finally { if (reader) await reader.close(); await fs.rm(root, { recursive: true, force: true }); }
}
