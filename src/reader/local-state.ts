import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

const os = require('node:os');
const nodeFs = require('node:fs/promises');

/**
 * Per-user state that helps a local Math Workspace session.  Nothing in this
 * directory is project source or a durable Codex conversation.
 */
export function mathWorkspaceStatePath(fileName: string): string {
    const overriddenProjectsFile = process.env.MATH_WORKSPACE_STATE;
    if (overriddenProjectsFile) return path.join(path.dirname(overriddenProjectsFile), fileName);

    const home = os.homedir();
    if (process.platform === 'darwin') {
        return path.join(home, 'Library', 'Application Support', 'math-workspace', fileName);
    }
    if (process.platform === 'win32') {
        return path.join(process.env.APPDATA || home, 'math-workspace', fileName);
    }
    return path.join(process.env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'math-workspace', fileName);
}

export function defaultProjectStateFilePath(): string {
    return mathWorkspaceStatePath('workspace-projects.json');
}

async function deadUpdateOwner(lockPath: string): Promise<boolean> {
    try {
        const owner = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        if (!Number.isInteger(owner.pid) || owner.pid < 1) return false;
        try { process.kill(owner.pid, 0); return false; }
        catch (error: any) { return error?.code === 'ESRCH'; }
    } catch { return false; }
}

/** Serialize read/modify/write of a per-user state file across Reader processes. */
export async function withReaderStateLock<T>(stateFile: string, work: () => Promise<T>): Promise<T> {
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    const lockPath = `${stateFile}.update-lock`;
    const ownerPath = `${lockPath}.${process.pid}.${randomBytes(8).toString('hex')}`;
    await fs.writeFile(ownerPath, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
    let acquired = false;
    try {
        for (let attempt = 0; attempt < 160; attempt++) {
            try { await nodeFs.link(ownerPath, lockPath); acquired = true; break; }
            catch (error: any) { if (error?.code !== 'EEXIST') throw error; }
            if (await deadUpdateOwner(lockPath)) {
                const recovery = `${lockPath}.recovery`;
                try {
                    await fs.mkdir(recovery);
                    try { if (await deadUpdateOwner(lockPath)) await fs.rm(lockPath, { force: true }); }
                    finally { await nodeFs.rmdir(recovery); }
                } catch (error: any) { if (error?.code !== 'EEXIST' && error?.code !== 'ENOENT') throw error; }
            }
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (!acquired) throw new Error('Another Reader is updating local workspace state. Retry shortly.');
        await fs.rm(ownerPath, { force: true });
        return await work();
    } finally {
        if (acquired) await fs.rm(lockPath, { force: true });
        await fs.rm(ownerPath, { force: true });
    }
}

export async function writeReaderState(stateFile: string, value: unknown): Promise<void> {
    const temporary = `${stateFile}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    try {
        await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', encoding: 'utf8', mode: 0o600 });
        await nodeFs.rename(temporary, stateFile);
    } finally { await fs.rm(temporary, { force: true }); }
}
