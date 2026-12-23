const { execFileSync } = require('node:child_process');
const { chmod, copyFile, mkdir, stat } = require('node:fs/promises');
const { join, resolve } = require('node:path');

async function main() {
    const root = resolve(__dirname, '..');
    const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).split('\n').find(line => line.startsWith('host: '))?.slice(6);
    if (!host) throw new Error('Could not determine the Tauri target architecture.');
    const directory = join(root, 'src-tauri', 'binaries');
    const binary = join(directory, 'math-workspace-node-' + host + (process.platform === 'win32' ? '.exe' : ''));
    await mkdir(directory, { recursive: true });
    const source = process.execPath;
    let exists = false;
    try { exists = (await stat(binary)).isFile() && execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim() === process.version; }
    catch { /* The first desktop build prepares its pinned local runtime. */ }
    if (!exists) {
        if (process.platform === 'darwin') {
            const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64';
            const architectures = execFileSync('lipo', ['-archs', source], { encoding: 'utf8' }).trim().split(/\s+/);
            if (architectures.length > 1) execFileSync('lipo', [source, '-thin', architecture, '-output', binary]);
            else await copyFile(source, binary);
            await chmod(binary, 0o755);
            execFileSync('codesign', ['--force', '--sign', '-', binary], { stdio: 'ignore' });
        } else { await copyFile(source, binary); await chmod(binary, 0o755); }
    }
    console.log('Desktop Node runtime', execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), host);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
