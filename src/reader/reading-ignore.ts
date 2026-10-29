import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import ignore, { type Ignore } from 'ignore';
const nodeFs = require('node:fs');

/** Read only the ignore files on an already validated directory's ancestor chain. */
export async function readingDirectoryFilter(root: string, directory: string): Promise<(name: string, isDirectory: boolean) => boolean> {
    const scopes: Array<{ prefix: string; rules: Ignore }> = [];
    const ignored = (entry: string): boolean => {
        let excluded = false;
        for (const scope of scopes) {
            const result = scope.rules.test(entry.slice(scope.prefix.length));
            if (result.ignored || result.unignored) excluded = result.ignored;
        }
        return excluded;
    };
    const parts = directory.split('/').filter(Boolean);
    for (let depth = 0; depth <= parts.length; depth++) {
        const ancestor = parts.slice(0, depth).join('/');
        // An excluded parent cannot be re-included by its own .gitignore.
        if (ancestor && ignored(ancestor + '/')) throw new Error('This folder is excluded by .gitignore.');
        const file = path.join(root, ancestor, '.gitignore');
        try {
            const stat = await nodeFs.promises.lstat(file);
            if (!stat.isFile() || stat.isSymbolicLink()) continue;
            if (stat.size > 1024 * 1024) throw new Error('The .gitignore file exceeds the 1 MiB reading limit.');
            const content = await fs.readFile(file, 'utf8');
            if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('The .gitignore file exceeds the 1 MiB reading limit.');
            scopes.push({ prefix: ancestor ? ancestor + '/' : '', rules: ignore({ ignorecase: false }).add(content) });
        } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    }
    return (name, isDirectory) => !ignored([directory, name].filter(Boolean).join('/') + (isDirectory ? '/' : ''));
}
