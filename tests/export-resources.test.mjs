import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { publicationFixture, buildPublicationFixture } from './publications.test.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repo, 'out/cli/math-workspace.js');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const exists = file => fs.access(file).then(() => true, () => false);
export async function testExportResources() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'math-export-resources-'));
    let passed = 0;
    const fixture = async (name, body) => {
        const root = path.join(temporary, name); await fs.mkdir(root);
        const put = async (file, bytes) => { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), bytes); };
        await put('.math-workspace/config.json', JSON.stringify({ language: 'en' }));
        const run = (args, options = {}) => spawnSync(process.execPath, [cli, ...args, '--read-only'], { cwd: root, encoding: 'utf8', ...options });
        const read = (file, encoding = 'utf8') => fs.readFile(path.join(root, file), encoding);
        await body({ root, put, run, read }); passed++;
    };
    try {
        await fixture('complete', async ({ root, put, run, read }) => {
            const image = Buffer.from([137,80,78,71,13,10,26,10,0,255,7]);
            await put('part/a.md', '# First\n\n![inline](figures/a.png?size=1#view)\n\n![reference][poster]\n\n[poster]: <figures/a.png> "Title"\n\n<img src="figures/a.png" poster=figures/a.png>\n\n[attachment](files/table.csv)\n\n[![Static](figures/a.png)](figures/demo.html "Interactive figure")\n');
            await put('part/next/b.md', '# Next\n\n![nested](figures/a.png)\n\n![shared](../figures/a.png)\n\n[omitted](../../elsewhere/private.md)\n');
            await put('part/figures/a.png', image); await put('part/next/figures/a.png', Buffer.from('SECOND IMAGE'));
            await put('part/files/table.csv', 'x,y\n1,2\n');
            await put('part/figures/demo.html', '<script>throw Error("must never run")</script>');
            await put('part/private.txt', 'UNREFERENCED PRIVATE BYTES'); await put('elsewhere/private.md', 'OMITTED PRIVATE MANUSCRIPT');
            const source = await read('part/a.md');
            for (const command of ['export-md-split', 'export-md']) {
                const out = command === 'export-md' ? 'merged/book.md' : 'split';
                const result = run([command, 'part', '--out', out]); assert.equal(result.status, 0, result.stdout + result.stderr);
                const repeated = run([command, 'part', '--out', out]); assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
                const prefix = command === 'export-md' ? 'merged/' : 'split/';
                assert.equal(hash(await read(prefix + 'part/figures/a.png', null)), hash(image));
                assert.equal(await read(prefix + 'part/next/figures/a.png'), 'SECOND IMAGE');
                assert.equal(await read(prefix + 'part/files/table.csv'), 'x,y\n1,2\n');
                for (const file of ['part/private.txt', 'elsewhere/private.md', 'part/figures/demo.html']) assert.equal(await exists(path.join(root, prefix, file)), false);
                const output = await read(command === 'export-md' ? 'merged/book.md' : 'split/part/a.md');
                assert(!output.includes('demo.html')); assert(output.includes('?size=1#view'));
                assert.match(output, command === 'export-md' ? /\[poster\]: <part\/figures\/a.png>/ : /\[poster\]: <figures\/a.png>/);
            }
            assert.equal(await read('part/a.md'), source);
            assert.equal(await exists(path.join(root, '.math-workspace/index.json')), false);
        });
        await fixture('syntax', async ({ put, run, read }) => {
            await put('chap/a.md', '# Chapter\n\n![multiline](\nimages/a(b).png\n)\n\n> ![quoted][quote]\n>\n> [quote]: images/a(b).png\n\n![space](<images/a b.png>)\n\n![paren](images/a(b).png)\n\n<img src="images/a%20b.png" alt="One"/><video src="images/movie.mp4" poster="images/a%20b.png"></video>\n');
            await put('chap/images/a b.png', 'SPACE'); await put('chap/images/a(b).png', 'PAREN'); await put('chap/images/movie.mp4', 'MOVIE');
            const result = run(['export-md', 'chap', '--out', 'dist/book.md']); assert.equal(result.status, 0, result.stdout + result.stderr);
            const output = await read('dist/book.md'); assert.match(output, /chap\/images\/a%20b.png/); assert.match(output, /chap\/images\/a%28b%29.png/);
            assert.equal(await read('dist/chap/images/a b.png'), 'SPACE');
        });
        await fixture('math', async ({ put, run, read }) => {
            const tex = '\\begin{aligned}\nf(x)&=x^2+\\text{exact  spaces}\\\\\ng(x)&=\\frac{1}{x}\n\\end{aligned}';
            const literal = '````md\n```\n$$ literal\ncontent $$\n![missing](literal.png)\n```\n````\n\n`$$ inline code $$`\n\nA ``![missing](literal.png)`` B.\n\n    [![code](absent.png)](absent.html "Interactive figure")\n\n\\$\\$ escaped';
            await put('chap/a.md', '# Math\n\nBefore $$' + tex + '$$ after.\n\n' + literal + '\n');
            const result = run(['export-md-split', 'chap', '--out', 'out']); assert.equal(result.status, 0, result.stdout + result.stderr);
            const output = await read('out/chap/a.md'); assert(output.includes('Before \n$$\n' + tex + '\n$$\n after.')); assert(output.includes(literal));
            assert.equal(output.split('$$\n')[1].split('\n$$')[0].replace(/\n$/, ''), tex);
        });
        await fixture('tex', async ({ put, run, read }) => {
            await put('chap/a.md', '# LaTeX\n\n\\input{tex/fragment}\n'); await put('tex/fragment.tex', '\\includegraphics{images/plot}\n'); await put('images/plot.png', 'TEX RESOURCE');
            const result = run(['export-md', 'chap', '--out', 'out/book.md']); assert.equal(result.status, 0, result.stdout + result.stderr);
            assert.equal(await read('out/tex/fragment.tex'), '\\includegraphics{images/plot}\n'); assert.equal(await read('out/images/plot.png'), 'TEX RESOURCE');
        });
        for (const [name, reference, prepare, expected] of [
            ['undefined-reference', '![absent][missing]', null, /image reference/],
            ['missing', '![absent](missing.png)', null, /a.md:3.*missing.png/],
            ['escape', '![escape](../../outside.png)', null, /inside|normalized/],
            ['encoded-escape', '![escape](%2e%2e/%2e%2e/outside.png)', null, /inside|normalized/],
            ['absolute', '![escape](/etc/passwd)', null, /inside/],
            ['secret', '[secret](../.env)', f => f.put('.env', 'SECRET'), /eligible/],
            ['script', '[script](run.js)', f => f.put('chap/run.js', 'throw 0'), /Executable/],
            ['remote', '![remote](https://example.invalid/a.png)', null, /Unfrozen/],
            ['srcset', '<img src="ok.png" srcset="missing.png 2x">', f => f.put('chap/ok.png', 'OK'), /srcset/],
            ['unclosed-math', '$$x\ny', null, /Unclosed/],
            ['active-html', '<script src="a.js"></script>', null, /executable/],
            ['svg-unquoted-dependency', '![static](plot.svg)', f => f.put('chap/plot.svg', '<svg><image href=missing.png /></svg>'), /self-contained/],
            ['fallback-missing', '[![static](missing.png)](demo.html "Interactive figure")', f => f.put('chap/demo.html', '<script>let ready=true</script>'), /missing.png/],
            ['svg-dependency', '![static](plot.svg)', f => f.put('chap/plot.svg', '<svg><image href="missing.png"/></svg>'), /self-contained/],
            ['collision', '![a](A.png) ![b](a.png)', async f => { await f.put('chap/A.png', 'ONE'); await f.put('chap/a.png', 'TWO'); }, /Conflicting/]
        ]) await fixture(name, async f => {
            await f.put('chap/a.md', '# Selected\n\n' + reference + '\n'); if (prepare) await prepare(f);
            for (const command of ['export-md', 'export-md-split']) {
                const output = command === 'export-md' ? 'out/book.md' : 'out';
                const result = f.run([command, 'chap', '--out', output]); assert.notEqual(result.status, 0, name + result.stdout); assert.match(result.stdout + result.stderr, expected); assert.doesNotMatch(result.stdout, /OK export-md/);
                assert.equal(await exists(path.join(f.root, 'out')), false, name + ' must not leave a partial output');
            }
        });
        await fixture('symlink', async f => {
            await f.put('outside.png', 'OUTSIDE'); await f.put('chap/a.md', '# Selected\n\n![poster](link.png)\n'); await fs.symlink('../outside.png', path.join(f.root, 'chap/link.png'));
            let result = f.run(['export-md-split', 'chap', '--out', 'out']); assert.notEqual(result.status, 0); assert.match(result.stderr, /symbolic/); assert.equal(await exists(path.join(f.root, 'out')), false);
            await fs.rm(path.join(f.root, 'chap/link.png')); await f.put('chap/link.png', 'POSTER');
            await fs.mkdir(path.join(f.root, 'real')); await fs.symlink('real', path.join(f.root, 'linked'));
            result = f.run(['export-md', 'chap', '--out', 'linked/book.md']); assert.notEqual(result.status, 0); assert.match(result.stderr, /symbolic/); assert.equal(await exists(path.join(f.root, 'real/book.md')), false);
        });
        await fixture('existing', async f => {
            await f.put('chap/a.md', '# Selected\n\n![poster](poster.png)\n'); await f.put('chap/poster.png', 'NEW');
            await f.put('out/chap/poster.png', 'OLD'); await f.put('out/book.md', 'PREVIOUS SUCCESS');
            const result = f.run(['export-md', 'chap', '--out', 'out/book.md']); assert.notEqual(result.status, 0); assert.match(result.stderr, /Conflicting/);
            assert.equal(await f.read('out/book.md'), 'PREVIOUS SUCCESS'); assert.equal(await f.read('out/chap/poster.png'), 'OLD');
            const overwrite = f.run(['export-md', 'chap/a.md', '--out', 'chap/a.md']); assert.notEqual(overwrite.status, 0); assert.match(overwrite.stderr, /overwrite a source/);
        });
        await fixture('reference-conflict', async f => {
            for (const part of ['one', 'two']) { await f.put(part + '/a.md', '# ' + part + '\n\n![poster][shared]\n\n[shared]: image.png\n'); await f.put(part + '/image.png', part); }
            const result = f.run(['export-md', 'one', 'two', '--out', 'out/book.md']); assert.notEqual(result.status, 0); assert.match(result.stderr, /Conflicting reference/); assert.equal(await exists(path.join(f.root, 'out')), false);
        });
        const f = await publicationFixture();
        try {
            f.profile.delivery = {}; f.profile.frontMatter = []; f.profile.backMatter = []; await f.service.save(f.profile, null); await f.put('book1/01-one.md', '# #h-1111111111111111 One\n\n[![Poster](images/plot.png)](images/demo.html "Interactive figure")\n\n$$x+\ny$$\n');
            await f.put('book1/images/demo.html', '<html><script>const immutable=true;</script></html>');
            const build = await buildPublicationFixture(f), archive = (await f.service.readArtifact('book', build.id, 'source.zip')).bytes;
            const out = path.join(temporary, 'publication'); await fs.mkdir(out); await fs.writeFile(path.join(out, 'source.zip'), archive);
            const extracted = spawnSync('unzip', ['-qq', 'source.zip', '-d', 'files'], { cwd: out, encoding: 'utf8' }); assert.equal(extracted.status, 0, extracted.stderr);
            assert.equal(await fs.readFile(path.join(out, 'files/book1/images/plot.png'), 'utf8'), 'TEST PNG BYTES'); assert.match(await fs.readFile(path.join(out, 'files/book1/images/demo.html'), 'utf8'), /immutable=true/);
            const compiled = await fs.readFile(path.join(out, 'files/compiled.md'), 'utf8'); assert(!compiled.includes('demo.html')); assert(compiled.includes('$$\nx+\ny\n$$'));
            await f.put('book1/images/plot.png', ''); await assert.rejects(buildPublicationFixture(f), /book1\/01-one.md:3.*Empty resource/);
            assert.equal((await f.service.status('book')).builds.length, 1); assert.deepEqual(await fs.readdir(path.join(f.store, 'pending')), []);
        } finally { await fs.rm(f.root, { recursive: true, force: true }); }
        const tampered = await publicationFixture({ serviceOptions: { runCli: async (args, runtime) => {
            if (args[0] === 'render-pdf') {
                await fs.appendFile(path.resolve(runtime.cwd, args[1]), '\n![damaged](missing.png)\n');
                await fs.writeFile(path.resolve(runtime.cwd, args.find(arg => arg.startsWith('--out=')).slice(6)), '%PDF-1.7\nTEST\n');
                return { stdout: '', stderr: '' };
            }
            const result = spawnSync(process.execPath, [cli, ...args], { cwd: runtime.cwd, encoding: 'utf8' });
            if (result.status !== 0) throw new Error(result.stderr || result.stdout); return result;
        } } });
        try {
            tampered.profile.delivery = {}; await tampered.service.save(tampered.profile, null);
            await assert.rejects(buildPublicationFixture(tampered), /compiled publication Markdown changed/);
            assert.equal((await tampered.service.status('book')).builds.length, 0);
            assert.deepEqual(await fs.readdir(path.join(tampered.store, 'pending')), []);
        } finally { await fs.rm(tampered.root, { recursive: true, force: true }); }
        console.log(`Resource export: ${passed} scenarios plus frozen publication, fallback bytes, formula fidelity, scope/path conflicts and failure atomicity passed.`);
    } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testExportResources();
