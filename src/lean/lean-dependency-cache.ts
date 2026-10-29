import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { ReadInputs } from '../reader/input-cache';
import type { LeanProjectConfig } from './lean-index';
const { spawnSync } = require('node:child_process');
const nodeFs = require('node:fs/promises');
const MAX_CACHE_BYTES = 48 * 1024 * 1024;
export interface DependencyRecord { source: string; where: 'type' | 'proof'; targets: string[] }
export type DependencyQueryCache = Record<string, { key: string; records: DependencyRecord[] }>;

export function completeDependencyRecords(records: unknown, names: string[]): records is DependencyRecord[] {
    if (!Array.isArray(records) || records.length !== names.length * 2) return false;
    const requested = new Set(names), seen = new Set<string>();
    for (const record of records) {
        if (!record || !requested.has(record.source) || !['type', 'proof'].includes(record.where) || !Array.isArray(record.targets)
            || record.targets.some(target => typeof target !== 'string' || !requested.has(target) || target === record.source)) return false;
        const key = JSON.stringify([record.source, record.where]); if (seen.has(key)) return false; seen.add(key);
    }
    return true;
}

export async function dependencyQueryKey(root: string, project: LeanProjectConfig, names: string[]): Promise<string | undefined> {
    try {
        // Deferred loading keeps graph status reads independent of review tooling initialization.
        const { inputFingerprint, trackLeanBuildOutputs, installedToolchainRoot } = await import('./lean-evidence');
        const input = await inputFingerprint(root, project); if (input.diagnostic) return undefined;
        const cwd = path.resolve(root, project.root);
        const environment = spawnSync('lake', ['env', process.execPath, '-e', 'console.log(JSON.stringify(process.env.LEAN_PATH || ""))'],
            { cwd, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
        if (environment.error || environment.status !== 0) return undefined;
        const paths: string[] = JSON.parse(environment.stdout.trim().split(/\r?\n/).at(-1) || '').split(require('node:path').delimiter).filter(Boolean).map(file => path.resolve(cwd, file));
        if (!paths.length) return undefined;
        const inputs = new ReadInputs(120000, 64 * 1024 * 1024); await trackLeanBuildOutputs(root, paths, inputs, installedToolchainRoot(input.toolchain));
        const compiled = await inputs.fingerprint(); if (!compiled) return undefined;
        return createHash('sha256').update(JSON.stringify({ version: 1, root, project, input: input.fingerprint, compiled, names })).digest('hex');
    } catch { return undefined; } // A cache miss always falls back to the full, checked query.
}

export async function readDependencyQueryCache(root: string): Promise<DependencyQueryCache> {
    const file = path.join(root, '.math-workspace/lean-dependency-cache.json');
    try {
        const stat = await fs.stat(file); if (!stat.isFile() || stat.size > MAX_CACHE_BYTES) return {};
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        return value?.version === 1 && value.projects && typeof value.projects === 'object' && !Array.isArray(value.projects) ? value.projects : {};
    } catch { return {}; }
}
export async function writeDependencyQueryCache(root: string, projects: DependencyQueryCache): Promise<void> {
    const bytes = JSON.stringify({ version: 1, projects }) + '\n'; if (Buffer.byteLength(bytes) > MAX_CACHE_BYTES) return;
    const directory = path.join(root, '.math-workspace'), file = path.join(directory, 'lean-dependency-cache.json');
    const temporary = file + '.' + randomBytes(8).toString('hex');
    try { await fs.mkdir(directory, { recursive: true }); await fs.writeFile(temporary, bytes); await nodeFs.rename(temporary, file); }
    catch { /* The optional cache never changes success/failure of the authoritative graph. */ }
    finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}
