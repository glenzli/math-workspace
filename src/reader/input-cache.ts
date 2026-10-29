import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

const MAX_INPUTS = 40000;
const nodeFs = require('node:fs/promises');
async function identity(file: string): Promise<string> {
    try {
        const stat = await nodeFs.lstat(file, { bigint: true });
        // Never cache through a link: its target has an independent mutation identity.
        if (stat.isSymbolicLink()) return 'symlink';
        return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    } catch (error: any) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'missing'; throw error; }
}

/** A bounded read's exact file/directory identities, including absent optional inputs. */
export class ReadInputs {
    private readonly inputs = new Map<string, Promise<string>>();
    private reusable = true;
    private retainedBytes = 0;
    constructor(private readonly maximumFiles = MAX_INPUTS, private readonly maximumBytes = 16 * 1024 * 1024) {}
    disable(): void { this.reusable = false; }
    get bytes(): number { return this.retainedBytes; }
    async track(file: string): Promise<string> {
        if (!this.inputs.has(file)) {
            const cost = file.length * 2 + 320;
            if (this.inputs.size >= this.maximumFiles || this.retainedBytes + cost > this.maximumBytes) { this.reusable = false; return identity(file); }
            this.retainedBytes += cost;
            this.inputs.set(file, identity(file));
        }
        const value = await this.inputs.get(file)!;
        if (value === 'symlink') this.reusable = false;
        return value;
    }
    async current(): Promise<boolean> {
        if (!this.reusable) return false;
        const entries = [...this.inputs]; let next = 0, same = true;
        await Promise.all(Array.from({ length: Math.min(32, entries.length) }, async () => {
            while (same && next < entries.length) {
                const [file, previous] = entries[next++];
                try { if (await previous !== await identity(file)) same = false; }
                catch { same = false; }
            }
        }));
        return same;
    }
    async fingerprint(): Promise<string | undefined> {
        if (!await this.current()) return undefined;
        const values = await Promise.all([...this.inputs].map(async ([file, stamp]) => [file, await stamp]));
        values.sort(([a], [b]) => a.localeCompare(b));
        return createHash('sha256').update(JSON.stringify(values)).digest('hex');
    }
}

/** Stores hashes, never source payloads; changed files alone are reread on a cache miss. */
export class FileHashCache {
    private readonly values = new Map<string, { identity: string; hash: string; length: number }>();
    private bytes = 0;
    constructor(private readonly maximum = 30000) {}
    clear(): void { this.values.clear(); this.bytes = 0; }
    private drop(key: string): void {
        const previous = this.values.get(key); if (previous) this.bytes -= key.length * 2 + previous.identity.length * 2 + 256;
        this.values.delete(key);
    }
    async read(file: string, text = false, inputs?: ReadInputs): Promise<{ hash: string; length: number }> {
        const key = JSON.stringify([file, text]), before = inputs ? await inputs.track(file) : await identity(file);
        const cached = this.values.get(key);
        if (cached?.identity === before && before !== 'symlink' && before !== 'missing') {
            this.values.delete(key); this.values.set(key, cached); return cached;
        }
        const data = text ? await fs.readFile(file, 'utf8') : await fs.readFile(file);
        const value = { identity: before, hash: createHash('sha256').update(data).digest('hex'), length: data.length };
        if (before !== 'symlink' && before === await identity(file)) {
            this.drop(key); this.values.set(key, value); this.bytes += key.length * 2 + before.length * 2 + 256;
            while (this.values.size > this.maximum || this.bytes > 16 * 1024 * 1024) this.drop(this.values.keys().next().value!);
        }
        return value;
    }
}

/** No TTL: completed reads are reusable only after every observed input still matches. */
export class ValidatedReadCache<T> {
    private readonly entries = new Map<string, { value: T; inputs: ReadInputs; bytes: number }>();
    private readonly pending = new Map<string, Promise<T>>();
    private generation = 0;
    constructor(private readonly weigh: (value: T) => number = () => 256,
        private readonly maxBytes = 64 * 1024 * 1024, private readonly maxEntries = 4,
        private readonly inputFiles = MAX_INPUTS, private readonly inputBytes = 16 * 1024 * 1024) {}
    clear(): void { this.generation++; this.entries.clear(); this.pending.clear(); }
    get(key: string, read: (inputs: ReadInputs) => Promise<T>): Promise<T> {
        const running = this.pending.get(key); if (running) return running;
        const generation = this.generation;
        const pending = (async () => {
            const previous = this.entries.get(key);
            if (previous && await previous.inputs.current()) {
                this.entries.delete(key); this.entries.set(key, previous); return previous.value;
            }
            this.entries.delete(key);
            const inputs = new ReadInputs(this.inputFiles, this.inputBytes), value = await read(inputs);
            const bytes = this.weigh(value) + inputs.bytes;
            if (generation === this.generation && bytes <= this.maxBytes && await inputs.current()) {
                this.entries.set(key, { value, inputs, bytes });
                while (this.entries.size > this.maxEntries || [...this.entries.values()].reduce((n, item) => n + item.bytes, 0) > this.maxBytes) {
                    this.entries.delete(this.entries.keys().next().value!);
                }
            }
            return value;
        })();
        this.pending.set(key, pending);
        void pending.finally(() => { if (this.pending.get(key) === pending) this.pending.delete(key); }).catch(() => {});
        return pending;
    }
}
