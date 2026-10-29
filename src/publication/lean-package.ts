import * as path from 'node:path';
import { safePath, sha256 } from './store';
import type { PublicationLeanScope } from './types';
const fs = require('node:fs/promises');
const modulePattern = /^[\p{L}_][\p{L}\p{N}_']*(?:\.[\p{L}_][\p{L}\p{N}_']*)*$/u;
export function normalizeLeanScopes(value: any): Record<string, PublicationLeanScope> | undefined {
    if (value === undefined) return;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 100) throw new Error('Invalid Lean publication scopes.');
    const result: Record<string, PublicationLeanScope> = Object.create(null);
    for (const [key, raw] of Object.entries(value) as [string, any][]) {
        if (!/^[A-Za-z0-9._-]+$/.test(key) || !raw || typeof raw !== 'object') throw new Error('Invalid Lean publication scope key.');
        const array = (items: any, name: string) => {
            if (!Array.isArray(items) || !items.length || items.length > 1000 || items.some(x => typeof x !== 'string' || !x || x.length > 1000)) throw new Error(`Provide explicit Lean publication ${name}.`);
            return [...new Set<string>(items)];
        };
        const modules = array(raw.modules, 'entry modules'), allowedPaths = array(raw.allowedPaths, 'approved workspace paths');
        const externalModules = raw.externalModules === undefined || raw.externalModules.length === 0 ? [] : array(raw.externalModules, 'external module prefixes');
        if ([...modules, ...externalModules].some(x => !modulePattern.test(x))) throw new Error('Lean publication modules must be explicit qualified module names.');
        result[key] = { modules, allowedPaths, externalModules };
    }
    return result;
}
/** Comments are nested in Lean; preserve newlines so ambiguous import headers can fail closed. */
function uncomment(source: string): string {
    let out = '', depth = 0, string = false, lineStarted = false;
    for (let i = 0; i < source.length; i++) {
        const a = source[i], b = source[i + 1];
        if (a === '\n') lineStarted = false;
        if (!depth && !string && !lineStarted && !/\s/.test(a) && !(a === '/' && b === '-') && !(a === '-' && b === '-')) {
            // Imports precede commands: never attempt to lex arbitrary proof/string syntax below the header.
            if (/^(?:#|@\[|(?:(?:public|private|protected|unsafe|noncomputable)\s+)*(?:open|namespace|section|end|set_option|universe|variable|def|theorem|lemma|instance|class|structure|inductive|abbrev|opaque|axiom|attribute|export|example|syntax|macro|elab|notation|infix|prefix|postfix)\b)/.test(source.slice(i,i+200))) return out;
            lineStarted = true;
        }
        if (!string && a === '/' && b === '-') { depth++; out += '  '; i++; }
        else if (depth && a === '-' && b === '/') { depth--; out += '  '; i++; }
        else if (depth) out += a === '\n' ? '\n' : ' ';
        else if (!string && a === '-' && b === '-') { while (i < source.length && source[i] !== '\n') { out += ' '; i++; } out += '\n'; }
        else if (a === '"') { string = !string; out += ' '; }
        else if (string && a === '\\') { out += '  '; i++; }
        else out += string && a !== '\n' ? ' ' : a;
    }
    if (depth || string) throw new Error('Unterminated Lean comment/string in publication source.'); return out;
}
export function publicationImports(source: string): string[] {
    const imports: string[] = []; let continuation = false;
    for (const line of uncomment(source).split(/\r?\n/)) {
        const text = line.trim(); if (!text || text === 'prelude' || text === 'module') continue;
        const match = /^(?:(?:public|private|meta)\s+)*import(?:\s+all)?(?:\s+(.*))?$/.exec(text);
        if (/^(?:public|private|meta)(?:\s+(?:public|private|meta))*$/.test(text)) throw new Error('Put Lean import modifiers and import on the same line for scoped publication.');
        if (match) {
            if (!match[1]) { continuation = true; continue; }
            const names = match[1].trim().split(/\s+/); if (names.some(x => !modulePattern.test(x))) throw new Error(`Unsupported Lean import header: ${text}`);
            imports.push(...names); continuation = true; continue;
        }
        if (continuation && text.split(/\s+/).every(x => modulePattern.test(x)) && !/^(?:open|namespace|section|end|set_option|noncomputable|universe|variable|def|theorem|lemma|instance|class|structure|inductive|abbrev|opaque|axiom|attribute|export)\b/.test(text)) {
            // Multi-line import syntax is accepted only while the header is still unambiguous.
            imports.push(...text.split(/\s+/)); continue;
        }
        break;
    }
    return [...new Set(imports)];
}
interface Package { root: string; config: string; sourceDir: string; manifest: any }
/** Conservative TOML projection retains package options/dependency declarations and narrows only the library entry. */
function packageConfig(text: string): { sourceDir: string; base: string } {
    if (/'''|"""/.test(text)) throw new Error('Scoped Lean publication requires a simple declarative TOML configuration (no multiline strings).');
    const sections = text.split(/(?=^\s*\[)/m); const keep: string[] = []; const dirs = new Set<string>();
    for (const section of sections) {
        const head = /^\s*(\[+[^\]\n]+\]+)/.exec(section)?.[1] || '';
        if (head.startsWith('[[lean_lib')) {
            const src = /^\s*srcDir\s*=\s*["']([^"']+)["']/m.exec(section); if (src && src[1] !== '.') dirs.add(src[1]);
            if (/^\s*(?:leanOptions|moreLeanArgs|plugins|dynlibs|needs|extraDepTargets)\b/m.test(section)) throw new Error('Scoped Lean publication cannot discard library-specific build options.');
            continue;
        }
        if (head && head !== '[leanOptions]' && head !== '[[require]]' && !/^\[require\./.test(head)) throw new Error(`Unsupported scoped Lake TOML section: ${head}`);
        keep.push(section);
    }
    if (dirs.size) throw new Error('Scoped Lean publication currently requires library srcDir = "."; use whole-project mode for custom library layouts.');
    let base = keep.join('');
    const src = /^\s*srcDir\s*=\s*["']([^"']+)["']/m.exec(sections[0]);
    if (/^\s*defaultTargets\s*=/m.test(base) && !/^\s*defaultTargets\s*=\s*\[[^\n]*\]\s*(?:#.*)?$/m.test(base)) throw new Error('Use a single-line Lake defaultTargets list for scoped publication.');
    base = base.replace(/^\s*defaultTargets\s*=.*$/gm, '');
    return { sourceDir: src?.[1] || '.', base };
}
export async function scopedLeanFiles(root: string, projectRoot: string, scope: PublicationLeanScope, approve: (name: string) => string): Promise<{ files: Map<string, any>; localDependencies: string[]; modules: string[]; externalImports: string[]; derivedConfigSha256: string }> {
    const packages = new Map<string, Package>(), files = new Map<string, any>(), index = new Map<string, string>(), owners = new Map<string, string>();
    const relative = (base: string, value: string) => {
        const name = path.posix.normalize(path.posix.join(base || '.', value)); return name === '.' ? '' : approve(name);
    };
    let readBytes = 0;
    const read = async (name: string) => { const file = await safePath(root, approve(name)), stat = await fs.stat(file); if (!stat.isFile() || readBytes + stat.size > 160 * 1024 * 1024) throw new Error('Scoped Lean inputs exceed publication limits.'); const bytes = await fs.readFile(file); readBytes += bytes.length; return bytes; };
    const discover = async (directory: string) => {
        if (packages.has(directory)) return;
        const configPath = relative(directory, 'lakefile.toml');
        let config: string; try { config = (await read(configPath)).toString('utf8'); } catch { throw new Error(`Scoped Lean publication needs lakefile.toml: ${directory || '.'}`); }
        try { await fs.access(await safePath(root, relative(directory, 'lakefile.lean'))); throw new Error('Scoped Lean publication refuses ambiguous TOML/Lean build configurations.'); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
        const parsed = packageConfig(config), manifestPath = relative(directory, 'lake-manifest.json'), manifest = JSON.parse((await read(manifestPath)).toString('utf8'));
        if (!Array.isArray(manifest.packages)) throw new Error('A scoped Lean package needs a locked dependency manifest.');
        const sourceDir = relative(directory, parsed.sourceDir); packages.set(directory, { root: directory, config, sourceDir, manifest });
        for (const name of ['lakefile.toml', 'lake-manifest.json', 'lean-toolchain', 'LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
            const file = relative(directory, name); try { files.set(file, await read(file)); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
        }
        if (directory === projectRoot && !files.has(relative(directory, 'lean-toolchain'))) throw new Error(`Missing pinned toolchain in ${directory}`);
        for (const dep of manifest.packages) {
            if (dep.type === 'path' && typeof dep.dir === 'string') { if (dep.configFile && dep.configFile !== 'lakefile.toml' || dep.manifestFile && dep.manifestFile !== 'lake-manifest.json') throw new Error('Scoped local dependencies require standard TOML config and lock filenames.'); await discover(relative(directory, dep.dir)); }
            else if (!(dep.type === 'git' && /^(?:https:\/\/[^/@\s]+\/|git@[^:\s]+:)/.test(dep.url || '') && /^[a-f0-9]{40,64}$/i.test(dep.rev || ''))) throw new Error('Dependencies need workspace-local paths or exact public Git commits.');
        }
        const walk = async (dir: string) => {
            for (const entry of await fs.readdir(dir ? await safePath(root, dir) : root, { withFileTypes: true })) {
                if (entry.name.startsWith('.') || ['node_modules','out','dist','build'].includes(entry.name)) continue;
                const name = relative(dir, entry.name); if (entry.isSymbolicLink()) throw new Error(`Lean publication cannot follow symlinks: ${name}`);
                if (entry.isDirectory()) await walk(name);
                else if (entry.isFile() && entry.name.endsWith('.lean') && entry.name !== 'lakefile.lean') {
                    const module = path.posix.relative(sourceDir || '.', name).slice(0, -5).replace(/\//g, '.');
                    if (!modulePattern.test(module)) throw new Error(`Unsupported Lean module path: ${name}`);
                    if (index.has(module) && index.get(module) !== name) throw new Error(`Ambiguous local Lean module: ${module}`); index.set(module, name); owners.set(module, directory);
                    if (index.size > 10000) throw new Error('Lean module index exceeds publication limits.');
                }
            }
        };
        await walk(sourceDir);
    };
    await discover(projectRoot);
    if ((scope.externalModules || []).length && ![...packages.values()].some(p => p.manifest.packages.some(dep => dep.type === 'git'))) throw new Error('External Lean modules need pinned Git dependencies.');
    for (const prefix of scope.externalModules || []) if ([...index.keys()].some(module => module === prefix || module.startsWith(prefix + '.'))) throw new Error(`External prefix overlaps a local module namespace: ${prefix}`);
    const allowed = scope.allowedPaths.map(approve), modules = new Set<string>(), external = new Set<string>();
    const visit = async (module: string, parent: string) => {
        if (modules.has(module)) return;
        const file = index.get(module);
        if (!file) {
            if (['Init','Lean','Std','Lake',...(scope.externalModules || [])].some(prefix => module === prefix || module.startsWith(prefix + '.')) && parent) { external.add(module); return; }
            throw new Error(`Unresolved Lean module ${module} imported by ${parent || 'publication entry'}. Declare pinned external module prefixes explicitly.`);
        }
        if (!allowed.some(prefix => file === prefix || file.startsWith(prefix + '/'))) throw new Error(`Lean public scope excludes required module ${module}: ${file} (imported by ${parent || 'publication entry'})`);
        modules.add(module); const bytes = await read(file); files.set(file, bytes);
        for (const dependency of publicationImports(bytes.toString('utf8'))) await visit(dependency, module);
    };
    for (const module of scope.modules) await visit(module, '');
    const pkg = packages.get(projectRoot)!; const base = packageConfig(pkg.config).base;
    const roots = [...new Set([...modules].filter(m => owners.get(m) === projectRoot).map(m => m.split('.')[0]))];
    const generated = `${base.trim()}\n\n[[lean_lib]]\nname = "MathWorkspacePublication"\nroots = ${JSON.stringify(roots)}\nglobs = ${JSON.stringify([...modules].filter(m => owners.get(m) === projectRoot).sort())}\n`;
    files.set(relative(projectRoot, 'lakefile.toml'), Buffer.from(generated));
    return { files, modules: [...modules].sort(), externalImports: [...external].sort(), localDependencies: [...packages.keys()].filter(x => x !== projectRoot).sort(), derivedConfigSha256: sha256(Buffer.from(pkg.config)) };
}
