import { assertPortablePaths, validatePublicationMedia } from '../publication/resources';
const path = require('node:path');
const fs = require('node:fs/promises');

/** All destinations are checked before staging, including every existing symlink component. */
async function outputPath(absolute: string): Promise<void> {
    const root = path.parse(absolute).root; let current = root;
    for (const component of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
        current = path.join(current, component);
        try {
            if ((await fs.lstat(current)).isSymbolicLink()) {
                // macOS exposes these filesystem roots as system aliases.
                if (process.platform === 'darwin' && path.dirname(current) === '/' && ['tmp', 'var'].includes(component) && await fs.realpath(current) === `/private/${component}`) continue;
                throw new Error(`Export output cannot follow symbolic links: ${current}`);
            }
        } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    }
}
/** Own the complete file-set commit: failed validation/writes retain previous files and no new Markdown. */
export async function writeMarkdownExport(root: string, files: Map<string, any>, manuscripts: string[], resources: Set<string>, protectedSources: string[]): Promise<void> {
    assertPortablePaths(files.keys());
    validatePublicationMedia(files, manuscripts, { normalizedMath: true });
    root = path.resolve(root); await outputPath(root);
    const key = (name: string) => path.resolve(name).normalize('NFC').toLowerCase();
    const writes = new Map<string, any>(), protectedPaths = new Set(await Promise.all(protectedSources.map(async name => key(await fs.realpath(name)))));
    for (const [name, bytes] of files) {
        const destination = path.join(root, name); await outputPath(destination);
        const identity = await fs.realpath(destination).catch((error: any) => { if (error.code !== 'ENOENT') throw error; return destination; });
        if (manuscripts.includes(name) && protectedPaths.has(key(identity))) throw new Error(`Export would overwrite a source manuscript: ${destination}`);
        let existing: any;
        try {
            const stat = await fs.lstat(destination);
            if (!stat.isFile()) throw new Error(`Conflicting output path: ${destination}`);
            existing = await fs.readFile(destination);
        } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
        if (existing?.equals(bytes)) continue;
        if (existing && resources.has(name)) throw new Error(`Conflicting resource at output path: ${destination}; use a fresh output directory.`);
        writes.set(name, bytes);
    }
    if (!writes.size) return;
    await fs.mkdir(path.dirname(root), { recursive: true });
    const stage = await fs.mkdtemp(path.join(path.dirname(root), '.math-workspace-export-'));
    const installed: string[] = [], backups = new Map<string, string>();
    try {
        for (const [name, bytes] of writes) {
            const staged = path.join(stage, 'files', name); await fs.mkdir(path.dirname(staged), { recursive: true });
            await fs.writeFile(staged, bytes, { flag: 'wx' });
        }
        try {
            await fs.lstat(root);
        } catch (error: any) {
            if (error.code !== 'ENOENT') throw error;
            await outputPath(root);
            await fs.rename(path.join(stage, 'files'), root);
            return;
        }
        // Resources precede Markdown. A successful command is emitted only after the whole set commits.
        for (const name of [...writes.keys()].sort((a, b) => Number(manuscripts.includes(a)) - Number(manuscripts.includes(b)) || a.localeCompare(b))) {
            const destination = path.join(root, name); await outputPath(destination);
            await fs.mkdir(path.dirname(destination), { recursive: true });
            if (resources.has(name)) {
                const current = await fs.readFile(destination).catch((error: any) => { if (error.code !== 'ENOENT') throw error; return undefined; });
                if (current && !current.equals(writes.get(name))) throw new Error(`Conflicting resource at output path: ${destination}`);
            }
            try {
                const backup = path.join(stage, 'previous', name); await fs.mkdir(path.dirname(backup), { recursive: true });
                await fs.rename(destination, backup); backups.set(destination, backup);
            } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
            await fs.rename(path.join(stage, 'files', name), destination); installed.push(destination);
        }
    } catch (error) {
        for (const destination of installed.reverse()) await fs.rm(destination, { force: true });
        for (const [destination, backup] of backups) await fs.rename(backup, destination);
        throw error;
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
}
