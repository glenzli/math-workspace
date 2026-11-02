import * as path from 'node:path';
import type { ReaderSourceContext } from './source-context-types';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');

function git(cwd: string, args: string[]): Promise<{ code: number; text: string; error: string }> {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
        GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
    return new Promise(resolve => {
        const child = execFile('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
            { cwd, env, encoding: 'utf8', timeout: 1500, maxBuffer: 65536, windowsHide: true },
            (error: any, stdout: string, stderr: string) => resolve({ code: error ? typeof error.code === 'number' ? error.code : -1 : 0,
                text: (stdout || '').replace(/\r?\n$/, ''), error: stderr || '' }));
        child.stdin?.on('error', () => {}); child.stdin?.end();
    });
}

/** Read only the repository owning the selected folder; Git failures never prevent reading. */
export async function readReaderSourceContext(projectRoot: string): Promise<ReaderSourceContext> {
    const fallback: ReaderSourceContext = { projectRoot, status: 'unavailable' };
    try {
        const top = await git(projectRoot, ['rev-parse', '--show-toplevel']);
        if (top.code !== 0) return { ...fallback, status: /not a git repository/i.test(top.error) ? 'not-git' : 'unavailable' };
        const [directory, common, branch, head] = await Promise.all([
            git(projectRoot, ['rev-parse', '--absolute-git-dir']),
            git(projectRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
            git(projectRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
            git(projectRoot, ['rev-parse', '--verify', 'HEAD'])
        ]);
        if (directory.code || common.code || !top.text || !directory.text || !common.text
            || branch.code !== 0 && branch.code !== 1 || !branch.text && !/^[a-f0-9]{40,64}$/.test(head.text)) return fallback;
        const [gitDir, commonDir] = await Promise.all([fs.realpath(directory.text), fs.realpath(common.text)]);
        // The displayed repository root is this checkout's reported top level.
        // A separate admin directory cannot identify the user's primary checkout path.
        const repositoryRoot = top.text;
        return { projectRoot, status: 'ready', repositoryName: path.basename(repositoryRoot), repositoryRoot,
            worktreeRoot: top.text, worktree: gitDir === commonDir ? 'main' : 'linked',
            ...(branch.code === 0 && branch.text ? { branch: branch.text } : {}),
            ...(/^[a-f0-9]{40,64}$/.test(head.text) ? { commit: head.text } : {}) };
    } catch { return fallback; }
}
