import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prefix = 'MW_LEAN_DEPENDENCY\t', separator = '\u001f';
const toolchain = 'leanprover/lean4:v4.29.1';
const project = { key: 'scale', root: 'lean', target: 'DependencyScale', module: 'DependencyScale' };
const id = i => `h-${i.toString(16).padStart(16, '0')}`;
function indexFor(names) {
    return { projects: [project], projectSources: { scale: { fingerprint: 'fixture-v1' } },
        anchors: Object.fromEntries(names.map((name, i) => [id(i), { declarations: [{ projectKey: 'scale', name, qualifiedName: name }] }])) };
}
function records(names, edges = []) {
    return names.flatMap(source => ['type', 'proof'].map(where =>
        `info: ${prefix}${source}\t${where}\t${edges.filter(e => e.source === source && e.where === where).map(e => e.target).join(separator)}`)).join('\n');
}

export async function testLeanDependencies() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-workspace-dependency-scale-')));
    try {
        const bundle = await build({ stdin: { contents: `export { collectLeanDependencies } from './src/lean/lean-dependencies'; export { applyLeanWorkspaceStatus } from './src/lean/lean-state';`, resolveDir: repoRoot },
            bundle: true, platform: 'node', format: 'cjs', write: false,
            alias: { '@math-workspace/core': path.join(repoRoot, 'packages/core/src/formal-core.ts') } });
        const load = spawn => {
            const module = { exports: {} };
            vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports, Buffer, process,
                require: name => name === 'node:child_process' ? { spawnSync: spawn } : require(name) });
            const api = module.exports, collect = api.collectLeanDependencies;
            return { ...api, collectLeanDependencies: (root, index, graph, options = { cache: false }) => collect(root, index, graph, options) };
        };
        await fs.mkdir(path.join(root, 'lean'), { recursive: true });
        await fs.writeFile(path.join(root, 'lean/lean-toolchain'), `${toolchain}\n`);
        await fs.writeFile(path.join(root, 'lean/lakefile.toml'), 'name = "dependency-scale"\n[[lean_lib]]\nname = "DependencyScale"\n');
        const count = 5000, name = i => `DependencyScale.node${i.toString().padStart(5, '0')}`;
        const alias = 'DependencyScale.TypeAlias';
        const source = ['namespace DependencyScale', 'def TypeAlias := Nat',
            `def node04999 : TypeAlias := Nat.zero`, `def node00000 : TypeAlias := node04999`,
            ...Array.from({ length: count - 2 }, (_, i) => `def node${(i + 1).toString().padStart(5, '0')} : TypeAlias := node00000`),
            'end DependencyScale', ''].join('\n');
        await fs.writeFile(path.join(root, 'lean/DependencyScale.lean'), source);
        const pinnedEnv = { ...process.env, ELAN_TOOLCHAIN: toolchain, LEAN: undefined, LEAN_SYSROOT: undefined, LEAN_PATH: undefined, LEAN_SRC_PATH: undefined };
        const built = spawnSync('lake', ['build', 'DependencyScale'], { cwd: path.join(root, 'lean'), encoding: 'utf8', env: pinnedEnv });
        assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}\n${built.error || ''}`);
        let realProbes = 0;
        const real = load((command, args, options) => { if (args.at(-1)?.endsWith('.lean')) realProbes++; return spawnSync(command, args, { ...options, env: pinnedEnv }); });
        const names = [alias, ...Array.from({ length: count }, (_, i) => name(i))], index = indexFor(names);
        const markdown = { edges: [{ from: id(1), to: id(count), where: 'proof' }] };
        const graph = await real.collectLeanDependencies(root, index, markdown);
        assert.equal(graph.diagnostics.length, 0, JSON.stringify(graph.diagnostics));
        const actual = new Set(graph.edges.map(e => `${e.declaration}|${e.where}|${e.to}`));
        const expected = new Set();
        for (let i = 0; i < count; i++) {
            expected.add(`${name(i)}|type|${id(0)}`);
            if (i < count - 1) expected.add(`${name(i)}|proof|${id(i === 0 ? count : 1)}`);
        }
        assert.deepEqual(actual, expected, 'Every type and proof edge survives, including forward and backward edges across distant name ranges.');
        assert.equal(graph.edges.length, 9999);
        assert.equal(graph.summary.sharedEdges, 1);
        const cacheIndex = indexFor([name(0), name(count - 1)]);
        const cacheGraph = { edges: [{ from: id(0), to: id(1), where: 'proof' }] };
        const cached = await real.collectLeanDependencies(root, cacheIndex, cacheGraph, { cache: true });
        assert.equal(cached.diagnostics.length, 0, JSON.stringify(cached.diagnostics));
        const afterFirst = realProbes;
        const writtenCache = JSON.parse(await fs.readFile(path.join(root, '.math-workspace/lean-dependency-cache.json'), 'utf8'));
        assert(writtenCache.projects.scale, 'A valid complete query must produce a reusable cache identity.');
        const reused = await real.collectLeanDependencies(root, cacheIndex, {}, { cache: true });
        assert.equal(realProbes, afterFirst, 'Markdown-only comparisons reuse the complete declaration records.');
        assert.equal(JSON.stringify(reused.edges), JSON.stringify(cached.edges));
        assert.equal(reused.summary.sharedEdges, 0);
        const olean = path.join(root, 'lean/.lake/build/lib/lean/DependencyScale.olean');
        await fs.utimes(olean, new Date(), new Date(Date.now() + 1000));
        await real.collectLeanDependencies(root, cacheIndex, cacheGraph, { cache: true });
        assert.equal(realProbes, afterFirst + 1, 'A changed compiled module invalidates cached graph records.');
        const cacheFile = path.join(root, '.math-workspace/lean-dependency-cache.json');
        const invalid = JSON.parse(await fs.readFile(cacheFile, 'utf8')); invalid.projects.scale.records.pop();
        await fs.writeFile(cacheFile, JSON.stringify(invalid));
        await real.collectLeanDependencies(root, cacheIndex, cacheGraph, { cache: true });
        assert.equal(realProbes, afterFirst + 2, 'Truncated cache data cannot stand in for complete successful output.');
        // A missing environment declaration must fail rather than quietly disappear from the graph.
        const missing = await real.collectLeanDependencies(root, indexFor([name(0), name(count - 1), 'DependencyScale.missing']), markdown);
        assert(missing.diagnostics.some(d => /could not resolve DependencyScale.missing/.test(d.message)));
        assert.equal(missing.edges.length, 0);

        const small = ['DependencyScale.a', 'DependencyScale.b'];
        const smallIndex = indexFor(small), smallMarkdown = { edges: [{ from: id(0), to: id(1), where: 'proof' }] };
        const goodOutput = records(small, [{ source: small[0], where: 'proof', target: small[1] }]);
        let calls = 0;
        const fake = result => load((_command, args, options) => {
            calls++;
            assert.equal(options.timeout, 120000);
            assert.equal(options.maxBuffer, 32 * 1024 * 1024);
            assert.equal(options.killSignal, 'SIGKILL');
            assert.equal(args[0], 'env');
            return result;
        });
        const succeeded = fake({ status: 0, stdout: goodOutput });
        const valid = await succeeded.collectLeanDependencies(root, smallIndex, smallMarkdown);
        assert.equal(valid.edges.length, 1);
        assert.equal(valid.diagnostics.length, 0);
        const failures = [
            [{ status: 1, stdout: goodOutput, stderr: 'elaboration failed' }, /Lake exited with 1/],
            [{ status: null, signal: 'SIGKILL', stdout: goodOutput }, /SIGKILL/],
            [{ status: null, error: { code: 'ETIMEDOUT' }, stdout: goodOutput }, /exceeded 120000 ms/],
            [{ status: null, error: { code: 'ENOBUFS' }, stdout: goodOutput }, /output limit/],
            [{ status: 0, stdout: '' }, /received 0 of 4 records/],
            [{ status: 0, stdout: goodOutput.split('\n').slice(0, -1).join('\n') }, /received 3 of 4 records/],
            [{ status: 0, stdout: goodOutput + '\n' + goodOutput.split('\n')[0] }, /duplicate/],
            [{ status: 0, stdout: goodOutput.replace('a\ttype', 'unknown\ttype') }, /unexpected/],
            [{ status: 0, stdout: goodOutput.replace('a\ttype', 'a\tother') }, /malformed/],
            [{ status: 0, stdout: goodOutput.replace('a\ttype\t', 'a\ttype\tDependencyScale.outside') }, /unexpected/]
        ];
        for (const [result, diagnostic] of failures) {
            const service = fake(result), failed = await service.collectLeanDependencies(root, smallIndex, smallMarkdown);
            assert.equal(failed.edges.length, 0, 'A partial/failed query contributes no edges.');
            assert.match(failed.diagnostics[0].message, diagnostic);
            assert.equal(failed.summary.markdownOnlyEdges, 0, 'Failed queries are not mathematical review gaps.');
            assert.equal(Object.keys(failed.comparisons).length, 0);
            await service.applyLeanWorkspaceStatus(root, smallIndex, {}, smallMarkdown);
            assert.equal(smallIndex.anchors[id(0)].status.dependencies, 'unavailable');
            assert.equal(smallIndex.anchors[id(1)].status.dependencies, 'unavailable');
            assert.match(await fs.readFile(path.join(root, '.math-workspace/lean-dependency-report.md'), 'utf8'), /Query incomplete/);
        }
        const zero = fake({ status: 0, stdout: records(small) });
        assert.equal((await zero.collectLeanDependencies(root, smallIndex, {})).diagnostics.length, 0, 'Complete zero-edge output remains valid.');
        await zero.applyLeanWorkspaceStatus(root, smallIndex, {}, {});
        assert.equal(smallIndex.anchors[id(0)].status.dependencies, 'matched');
        // Per-project diagnostics do not invalidate a successfully queried independent project.
        smallIndex.anchors[id(2)] = { declarations: [{ projectKey: 'other', name: 'Other.ok', qualifiedName: 'Other.ok' }] };
        smallIndex.projects.push({ key: 'other', root: 'other', module: 'Other' });
        smallIndex.projectSources.other = { fingerprint: 'other-v1' };
        const independent = load((_command, _args, options) => options.cwd === path.join(root, 'other')
            ? { status: 0, stdout: records(['Other.ok']) } : { status: 1, stderr: 'failure' });
        await independent.collectLeanDependencies(root, smallIndex, {});
        await independent.applyLeanWorkspaceStatus(root, smallIndex, {}, {});
        assert.equal(smallIndex.anchors[id(0)].status.dependencies, 'unavailable');
        assert.equal(smallIndex.anchors[id(2)].status.dependencies, 'matched');

        const callsBefore = calls, guarded = fake({ status: 0 });
        const oversizedIndex = { ...indexFor([]), anchors: { [id(0)]: { declarations: Array.from({ length: 100001 }, (_, i) => ({ projectKey: 'scale', qualifiedName: `Q.n${i}` })) } } };
        assert.match((await guarded.collectLeanDependencies(root, oversizedIndex, {})).diagnostics[0].message, /100000 declaration limit/);
        assert.match((await guarded.collectLeanDependencies(root, indexFor(['Q.' + 'n'.repeat(8 * 1024 * 1024)]), {})).diagnostics[0].message, /byte input limit/);
        assert.match((await guarded.collectLeanDependencies(root, indexFor(['Q.bad\nname']), {})).diagnostics[0].message, /unsupported declaration name/);
        assert.equal(calls, callsBefore, 'Inputs over resource limits fail explicitly before spawning Lean.');
        assert(!(await fs.readdir(path.join(root, '.math-workspace'))).some(file => /^lean-dependencies-.*\.lean$/.test(file)), 'Every temporary probe is removed.');
        console.log('Lean dependency probes: 5001 real declarations, 9999 exact cross-range type/proof edges, complete records, resource limits, missing names and unavailable failure states passed.');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testLeanDependencies();
