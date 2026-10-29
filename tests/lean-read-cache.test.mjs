import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
export async function testLeanReadCache() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lean-read-cache-'));
    try {
        await build({ entryPoints: ['src/reader/input-cache.ts'], outfile: path.join(root, 'cache.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
        const { ValidatedReadCache, FileHashCache, ReadInputs } = require(path.join(root, 'cache.cjs'));
        const file = path.join(root, 'source.lean'), optional = path.join(root, 'optional.json');
        await fs.writeFile(file, 'def first := 1\n');
        let calls = 0;
        const cache = new ValidatedReadCache(), hashes = new FileHashCache();
        const load = async inputs => {
            calls++; await inputs.track(file); await inputs.track(optional);
            return fs.readFile(file, 'utf8');
        };
        const first = await cache.get('project-a', load);
        assert.equal(await cache.get('project-a', load), first); assert.equal(calls, 1);
        const previous = await fs.stat(file);
        await fs.writeFile(file, 'def first := 2\n');
        await fs.utimes(file, previous.atime, previous.mtime);
        assert.match(await cache.get('project-a', load), /:= 2/); assert.equal(calls, 2, 'Restoring mtime and retaining size cannot hide ctime/inode changes.');
        await fs.writeFile(optional, '{}'); await cache.get('project-a', load); assert.equal(calls, 3);
        await fs.rm(optional); await cache.get('project-a', load); assert.equal(calls, 4);
        const replacement = path.join(root, 'replacement'); await fs.writeFile(replacement, first); await fs.rename(replacement, file);
        assert.equal(await cache.get('project-a', load), first); assert.equal(calls, 5, 'Atomic replacement invalidates the old inode.');
        let reject = true;
        await assert.rejects(cache.get('failure', async () => { if (reject) throw new Error('read failure'); return 'ok'; }), /read failure/);
        reject = false; assert.equal(await cache.get('failure', async () => 'recovered'), 'recovered');
        const dir = path.join(root, 'inputs'); await fs.mkdir(dir);
        let listings = 0;
        const list = async inputs => { listings++; await inputs.track(dir); return fs.readdir(dir); };
        assert.deepEqual(await cache.get('directory', list), []);
        await fs.writeFile(path.join(dir, 'added.lean'), first);
        assert.deepEqual(await cache.get('directory', list), ['added.lean']); assert.equal(listings, 2);
        const link = path.join(root, 'linked'); await fs.symlink(file, link); let links = 0;
        const linked = async inputs => { links++; await inputs.track(link); return fs.readFile(link, 'utf8'); };
        await cache.get('link', linked); await cache.get('link', linked); assert.equal(links, 2, 'Symlink targets are not reused under a link identity.');
        const beforeHash = await hashes.read(file, true);
        await fs.writeFile(file, 'def first := 3\n');
        assert.notEqual((await hashes.read(file, true)).hash, beforeHash.hash);
        const inputs = new ReadInputs(); await hashes.read(file, true, inputs); assert.equal(await inputs.current(), true);
        await fs.writeFile(file, 'def first := 4\n'); assert.equal(await inputs.current(), false);
        let largeReads = 0;
        const bounded = new ValidatedReadCache(() => 4096, 256);
        await bounded.get('large', async () => ++largeReads); await bounded.get('large', async () => ++largeReads);
        assert.equal(largeReads, 2, 'Payloads over the memory budget are returned without retaining them.');
        cache.clear(); await cache.get('project-a', load); assert.equal(calls, 6);
        console.log('Validated read caches: unchanged reuse, edits with restored mtime, replacements, additions/deletions, symlinks, recovery, hashes and bounded residency passed.');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
}
