import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { build } from 'esbuild';

const require = createRequire(import.meta.url), repo = path.resolve(new URL('..', import.meta.url).pathname);
const until = async check => {
    const deadline = Date.now() + 5000;
    while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(check(), 'Source changes must recover without a native callback or warm-up write.');
};

export async function testReaderWatchStartup() {
    const directory = await fs.mkdtemp('/private/tmp/reader-watch-startup-'), root = directory + '/project';
    const native = require('node:fs'), promises = require('node:fs/promises');
    const watch = native.watch, read = promises.readFile;
    let workspace, injected = false, stopped = false;
    try {
        await fs.mkdir(root + '/.math-workspace', { recursive: true });
        await fs.mkdir(root + '/book'); await fs.mkdir(root + '/ignored');
        await fs.writeFile(root + '/.math-workspace/config.json', JSON.stringify({ scan: { exclude: ['.math-workspace/**', 'ignored/**'] } }));
        await fs.writeFile(root + '/book/chapter.md', '# Original\n');
        await fs.writeFile(root + '/book/deleted.md', '# Deleted\n');
        await fs.writeFile(root + '/ignored/notes.md', '# Ignored\n');
        await build({ entryPoints: [repo + '/src/reader/workspace.ts'], outfile: directory + '/workspace.cjs',
            bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', tsconfig: repo + '/tsconfig.cli.json' });
        // Reproduce the backend blind window deterministically: no native events at all,
        // including the first write after bytes were read but before watch() attaches.
        native.watch = () => Object.assign(new EventEmitter(), { close() { stopped = true; } });
        promises.readFile = async function (file, ...args) {
            const result = await read.call(this, file, ...args);
            if (String(file) === root + '/book/chapter.md' && !injected) {
                injected = true; await fs.writeFile(file, '# During cold start\n');
            }
            return result;
        };
        const { ReaderWorkspace } = require(directory + '/workspace.cjs');
        workspace = new ReaderWorkspace(root, { deferLean: true });
        await workspace.start();
        assert.equal(workspace.current().documents.get('book/chapter.md'), '# Original\n');
        promises.readFile = read;
        const events = []; workspace.onChange(event => events.push(event));
        await until(() => workspace.current().documents.get('book/chapter.md') === '# During cold start\n');
        assert.deepEqual(events.at(-1).changedPaths, ['book/chapter.md']);

        await fs.mkdir(root + '/book/new');
        await fs.writeFile(root + '/book/new/added.md', '# Added\n');
        await fs.rename(root + '/book/chapter.md', root + '/book/renamed.md');
        await fs.unlink(root + '/book/deleted.md');
        await until(() => workspace.current().documents.has('book/new/added.md') && !workspace.current().documents.has('book/deleted.md'));
        assert.deepEqual(events.at(-1).changedPaths, ['book/chapter.md', 'book/deleted.md', 'book/new/added.md', 'book/renamed.md']);
        const stable = workspace.current();
        await fs.writeFile(root + '/ignored/notes.md', '# Still ignored\n');
        await fs.writeFile(root + '/.math-workspace/documents.json', '{}');
        await new Promise(resolve => setTimeout(resolve, 1200));
        assert.equal(workspace.current(), stable, 'Unchanged source and separate document metadata never force a source reparse.');
        const count = events.length;
        await workspace.close();
        assert.equal(stopped, true); assert.equal(workspace.sourceCheckTimer, undefined);
        await fs.writeFile(root + '/book/renamed.md', '# After close\n');
        assert.equal(events.length, count);
        console.log('Reader source reconciliation: lost cold-start events, edits, nested additions, renames, deletion, unchanged inputs and close cleanup passed.');
    } finally {
        promises.readFile = read; native.watch = watch;
        await workspace?.close(); await fs.rm(directory, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) await testReaderWatchStartup();
