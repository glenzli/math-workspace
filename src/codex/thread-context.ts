import * as path from 'node:path';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { homedir } = require('node:os');
const THREAD_KEYS = ['openai/threadId', 'openai/thread_id', 'codexThreadId', 'codex_thread_id', 'threadId', 'thread_id'];
const MAX_RESPONSE_BYTES = 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function threadIdentity(value: unknown): { present: boolean; id?: string } {
    const metadata = record(value) || {};
    let turn = metadata['x-codex-turn-metadata'];
    if (typeof turn === 'string' && turn.length <= 32768) {
        try { turn = JSON.parse(turn); } catch { turn = undefined; }
    }
    const candidates = THREAD_KEYS.filter(key => key in metadata).map(key => metadata[key]);
    const turnMetadata = record(turn), thread = record(metadata.thread);
    if (turnMetadata && 'thread_id' in turnMetadata) candidates.push(turnMetadata.thread_id);
    if (thread && 'id' in thread) candidates.push(thread.id);
    const valid = candidates.every(item => typeof item === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(item));
    const unique = new Set(candidates);
    return { present: candidates.length > 0, ...(valid && unique.size === 1 ? { id: candidates[0] as string } : {}) };
}

async function codexCommand(): Promise<string> {
    if (process.env.CODEX_CLI_PATH) return process.env.CODEX_CLI_PATH;
    const executable = process.platform === 'win32' ? 'codex.exe' : 'codex';
    const candidates = [
        ...(process.env.CODEX_ELECTRON_RESOURCES_PATH ? [path.join(process.env.CODEX_ELECTRON_RESOURCES_PATH, 'codex-cli', 'bin', executable)] : []),
        path.resolve(path.dirname(process.execPath), '..', '..', 'codex-cli', 'bin', executable),
        path.join(homedir(), '.local', 'bin', executable)
    ];
    for (const candidate of candidates) { try { await fs.access(candidate); return candidate; } catch {} }
    return 'codex';
}

/** Read one existing thread's metadata through Codex's app-server API; never resume a thread or start a turn. */
export async function readCodexThreadDirectory(metadata: unknown, options: { signal?: any; timeoutMs?: number } = {}): Promise<{ present: boolean; directory?: string }> {
    const identity = threadIdentity(metadata);
    if (!identity.id || options.signal?.aborted) return { present: identity.present };
    const command = await codexCommand();
    if (options.signal?.aborted) return { present: true };
    const directory = await new Promise<string | undefined>(resolve => {
        let child: any, settled = false, requested = false, buffer = '', bytes = 0;
        let timer: any;
        const finish = (result?: string) => {
            if (settled) return;
            settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
            if (child?.pid && child.exitCode === null && child.signalCode === null) {
                child.stdin.end(); child.kill();
                const force = setTimeout(() => child.kill('SIGKILL'), 1000);
                force.unref?.(); child.once('close', () => clearTimeout(force));
            }
            resolve(result);
        };
        const abort = () => finish();
        try {
            child = spawn(command, ['app-server', '--stdio'], { cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false });
            child.on('error', () => finish()); child.on('close', () => finish()); child.stdin.on('error', () => finish());
            timer = setTimeout(() => finish(), options.timeoutMs ?? 3000);
            options.signal?.addEventListener('abort', abort, { once: true });
            if (options.signal?.aborted) { finish(); return; }
            const send = (message: unknown) => { if (!settled) child.stdin.write(JSON.stringify(message) + '\n'); };
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (chunk: string) => {
                if (settled) return;
                bytes += Buffer.byteLength(chunk);
                if (bytes > MAX_RESPONSE_BYTES) { finish(); return; }
                buffer += chunk;
                let newline: number;
                while (!settled && (newline = buffer.indexOf('\n')) !== -1) {
                    const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
                    if (!line.trim()) continue;
                    let message: any;
                    try { message = JSON.parse(line); } catch { finish(); return; }
                    if (message?.id === 0 && !requested) {
                        if (message.error || !record(message.result)) { finish(); return; }
                        requested = true;
                        send({ method: 'initialized', params: {} });
                        send({ id: 1, method: 'thread/read', params: { threadId: identity.id, includeTurns: false } });
                    } else if (message?.id === 1 && requested) {
                        const thread = message.result?.thread, cwd = thread?.cwd;
                        finish(!message.error && thread?.id === identity.id && typeof cwd === 'string'
                            && cwd.length <= 4096 && !/[\x00-\x1f]/.test(cwd) && path.isAbsolute(cwd) ? cwd : undefined);
                    }
                }
            });
            send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'math_workspace_reader', title: 'Math Workspace directory context', version: '1.0.0' } } });
        } catch { finish(); }
    });
    if (!directory || options.signal?.aborted) return { present: true };
    try { return { present: true, ...((await fs.stat(directory)).isDirectory() ? { directory } : {}) }; }
    catch { return { present: true }; }
}
