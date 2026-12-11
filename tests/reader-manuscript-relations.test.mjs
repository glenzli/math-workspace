import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const draft = 'draft/network.md';
const chapter = 'book1/01-results.md';
const examples = 'book1/02-examples.md';
const targetId = 'h-2222222222222222';
const irrelevant = 'h-7777777777777777';
const exampleId = 'h-4444444444444444';
const counterexampleId = 'h-5555555555555555';
const draftSource = '# 研究笔记\n\n这是后来采用的草稿片段。\n\n另一段探索。\n';
const theorem = `**命题 #${targetId}（判据）**：这是正文结论。\n`;
const chapterContent = `# #h-1111111111111111 第一章\n\n${theorem}\n**命题 #${irrelevant}（其他结果）**：另一条结论。\n`;
const exampleContent = [
    '# #h-3333333333333333 第二章', '',
    `**例 #${exampleId}（边界例）**：这里用到 @${targetId} 的 (i)。`, '',
    `同一例里再引用 @${targetId}。`,
    '<!-- /example -->', '',
    `离开例子之后的 @${irrelevant} 只是正文引用。`, '',
    `**反例 #${counterexampleId}（假设检验）**：去掉 @${targetId} 的关键条件。`,
    '<!-- /counterexample -->', ''
].join('\n');

function hash(text) { return createHash('sha256').update(text).digest('hex'); }
function git(root, ...args) {
    return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export async function testReaderManuscriptRelations() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-manuscript-relations-'));
    const root = path.join(temporary, 'writing');
    let server;
    try {
        const bundle = path.join(temporary, 'server.cjs');
        await build({
            entryPoints: [path.join(repo, 'src/reader/server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
            alias: { '@math-workspace/core': path.join(repo, 'packages/core/src/formal-core.ts') }, logLevel: 'silent'
        });
        await Promise.all(['.math-workspace', 'book1', 'draft'].map(folder => fs.mkdir(path.join(root, folder), { recursive: true })));
        const write = (name, contents) => fs.writeFile(path.join(root, name), contents);
        await write('.math-workspace/config.json', JSON.stringify({
            language: 'zh',
            scan: { exclude: ['.math-workspace/**', 'draft/**'] },
            documents: { collections: [{ id: 'exploration', title: 'Exploration', mode: 'draft', include: ['draft/**'] }] }
        }));
        await write(draft, draftSource);
        await write(chapter, chapterContent);
        await write(examples, exampleContent);
        git(root, 'init', '-q');
        git(root, 'config', 'user.name', 'Reader fixture');
        git(root, 'config', 'user.email', 'reader@example.invalid');
        git(root, 'add', '.');
        git(root, 'commit', '-qm', 'Draft and example references');
        const commit = git(root, 'rev-parse', 'HEAD');

        const { startReaderServer } = require(bundle);
        let state;
        async function start(project = root) {
            server = await startReaderServer({ rootPath: project, port: 0, staticRoot: path.join(repo, 'out/reader'),
                recentProjectsPath: path.join(temporary, 'projects.json'), locationRegistryPath: path.join(temporary, 'locations.json') });
            state = await (await fetch(server.url + '/api/state')).json();
        }
        const route = file => '/api/manuscript-relations?path=' + encodeURIComponent(file);
        async function request(url, body) {
            return fetch(server.url + url, {
                method: body === undefined ? 'GET' : 'POST',
                headers: { 'content-type': 'application/json', 'x-math-workspace-token': state.requestToken, 'x-math-workspace-project': state.projectId },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
        }
        async function read(url, body) {
            const result = await request(url, body);
            if (!result.ok) assert.fail(`${result.status} ${await result.text()}`);
            return result.json();
        }
        async function restart() { await server.close(); server = undefined; await start(); }

        await start();
        const targetRelations = await read(route(chapter)), exampleRelations = await read(route(examples));
        const projection = relation => [relation.example.id, relation.example.kind, relation.target.id];
        assert.deepEqual(targetRelations.examples.map(projection), [[exampleId, 'example', targetId], [counterexampleId, 'counterexample', targetId]]);
        assert.deepEqual(exampleRelations.examples.map(projection), targetRelations.examples.map(projection));
        assert.equal(targetRelations.examples[0].referenceLine, 3);
        assert.ok(targetRelations.examples[0].context.includes('的 (i)'));
        assert.deepEqual(targetRelations.sources, []);
        assert.deepEqual(await fs.readdir(path.join(root, '.math-workspace')), ['config.json'], 'Opening relations does not create project metadata.');

        const panel = await request('/api/manuscript-relations-panel');
        assert.equal(panel.status, 200); assert.match(panel.headers.get('content-type'), /^text\/javascript/);
        assert.match(await panel.text(), /mountManuscriptRelations/);
        assert.equal((await fetch(server.url + '/api/manuscript-relations-panel')).status, 403);
        assert.equal((await fetch(server.url + '/manuscript-relations/panel.mjs')).status, 404);

        const source = { filePath: draft, startLine: 3, endLine: 3, sourceHash: hash(draftSource) };
        assert.equal((await request('/api/manuscript-relations', { source: { ...source, filePath: chapter }, targetId })).status, 409);
        const [one, two] = await Promise.all([1, 2].map(() => read('/api/manuscript-relations', { source, targetId })));
        assert.deepEqual(one, two, 'Concurrent attempts record one origin for the same selection and target.');
        assert.equal(one.source.commit, commit);
        assert.equal(one.source.excerpt, '这是后来采用的草稿片段。');
        assert.equal((await read(route(chapter))).sources[0].currentSource.line, 3);
        assert.equal((await read(route(draft))).sources[0].target.id, targetId);

        const revised = draftSource.replace('这是后来采用的草稿片段。', '尚未提交的新探索。');
        await write(draft, revised);
        await write(chapter, chapterContent.replace(theorem + '\n', ''));
        await write(examples, exampleContent + '\n' + theorem);
        await restart();
        const reverse = (await read(route(draft))).sources[0];
        assert.equal(reverse.currentSource, undefined, 'A changed range does not link to the wrong current text.');
        assert.equal(reverse.source.excerpt, one.source.excerpt, 'The recorded excerpt survives edits.');
        assert.equal(reverse.target.filePath, examples, 'The target follows its stable ID across files.');
        assert.equal((await request('/api/manuscript-relations', { source, targetId })).status, 409, 'A stale selection cannot be saved.');
        const fallback = await read('/api/manuscript-relations', { source: { ...source, sourceHash: hash(revised) }, targetId });
        assert.equal(fallback.source.commit, undefined, 'A working-tree excerpt does not claim a committed source.');
        assert.equal(fallback.source.excerpt, '尚未提交的新探索。');
        assert.equal((await read(route(draft))).sources.length, 2);
        assert.equal(await fs.readFile(path.join(root, draft), 'utf8'), revised);
        assert.equal(git(root, 'rev-parse', 'HEAD'), commit);

        await server.close(); server = undefined;
        const plain = path.join(temporary, 'plain.md');
        await fs.writeFile(plain, '# Reading without a workspace');
        await start(plain);
        assert.equal((await request(route(chapter))).status, 403);
        assert.equal((await request('/api/manuscript-relations', { source, targetId })).status, 403);
    } finally {
        await server?.close();
        await fs.rm(temporary, { recursive: true, force: true });
    }
    console.log('Manuscript relations: explicit examples in both directions, exact Git and working-copy excerpts, stable targets, idempotence, and project capability boundaries passed.');
}
