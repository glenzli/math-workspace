import * as path from 'node:path';
import { leanProjects } from '../lean/lean-index';
import { LeanReviewService } from '../lean/lean-review-service';
import { DEFAULT_LEAN_COVERAGE_TYPES } from '@math-workspace/core';
import { version as runtimeVersion } from '../../package.json';
import { canonical, relativeInput, safePath, sha256 } from './store';
import { publicationZip } from './zip';
import { normalizeLeanScopes, scopedLeanFiles } from './lean-package';
import { validatePublicationMedia, publicResourcePath, assertPortablePaths } from './resources';
import type { PublicationDeliveryProfile, PublicationDeliveryPlan, PublicationPlan, PublicationRepositoryTarget, PublicationArtifact } from './types';
const fs = require('node:fs/promises');
const childProcess = require('node:child_process');

const MAX_BYTES = 160 * 1024 * 1024;
export const PUBLIC_ARTIFACTS: PublicationArtifact[] = ['publication.pdf', 'compiled.md', 'source.zip', 'verification.json', 'CITATION.cff', 'citation.json', 'release.json', 'checksums.sha256'];
export function publicPath(value: string): string {
    return publicResourcePath(value);
}
export function repositoryTarget(input: any): PublicationRepositoryTarget {
    if (!input || typeof input !== 'object') throw new Error('A repository publication target is required.');
    const url = String(input.url || '').trim();
    if (!url || url.length > 2000 || /[\s\u0000-\u001f]/.test(url) || url.startsWith('-')) throw new Error('Invalid publication repository URL.');
    const provider = input.provider || 'git';
    if (!['github', 'gitlab', 'git'].includes(provider)) throw new Error('Unknown repository publication provider.');
    const https = /^https:\/\/([^/@?#]+)\/([^?#]+)$/.exec(url), ssh = /^git@([^:]+):(.+)$/.exec(url);
    // File URLs are useful for deliberately configured local Git mirrors; never accept executable transports.
    if (!https && !ssh && !/^file:\/\/\//.test(url)) throw new Error('Use an HTTPS, git@host:path, or local file repository URL.');
    if (provider !== 'git' && (!https && !ssh || (https?.[1] || ssh?.[1]) !== (provider === 'github' ? 'github.com' : 'gitlab.com'))) throw new Error('The hosted publication provider must match its repository host.');
    const ref = (value: any, name: string) => {
        if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/.test(value) || /\.\.|@\{|\/\//.test(value) || value.endsWith('/') || value.endsWith('.') || value.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) throw new Error(`Invalid publication ${name}.`);
        return value;
    };
    const tokenEnv = input.tokenEnv || (provider === 'github' ? 'GITHUB_TOKEN' : 'GITLAB_TOKEN');
    if (!/^[A-Z_][A-Z0-9_]{0,100}$/.test(tokenEnv)) throw new Error('Invalid repository credential environment variable name.');
    return { url, provider, branch: ref(input.branch || 'main', 'branch'), tag: ref(input.tag, 'tag'), directory: publicPath(input.directory), ...(provider !== 'git' ? { tokenEnv } : {}) };
}
export function normalizeDelivery(input: any): PublicationDeliveryProfile | undefined {
    if (input === undefined) return undefined;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid publication delivery configuration.');
    const strings = (value: any) => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > 1000 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 1000)) throw new Error('Invalid publication delivery selection.');
        return [...new Set<string>(value)];
    };
    return { extraFiles: strings(input.extraFiles).map(publicPath), leanProjects: strings(input.leanProjects), ...(input.leanScopes === undefined ? {} : { leanScopes: normalizeLeanScopes(input.leanScopes) }), ...(input.repository ? { repository: repositoryTarget(input.repository) } : {}) };
}

/** Explicit public sources are distinct from the larger private numbering/render snapshot. */
export async function prepareDelivery(root: string, profile: any, config: any, context: {
    selected: Array<{ path: string }>; matter: Array<{ file?: string }>; assets: string[];
    files: Map<string, any>; labels: Record<string, any>;
}): Promise<{ plan: PublicationDeliveryPlan; files: Map<string, any> }> {
    const files = new Map<string, any>(), roles = new Map<string, any>(), modes = new Map<string, number>(); let total = 0;
    const add = async (name: string, role: string) => {
        publicPath(name);
        if (files.has(name)) { if (role === 'lean') roles.set(name, role); return; }
        const file = await safePath(root, name), stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > MAX_BYTES || total + stat.size > MAX_BYTES || files.size >= 10000) throw new Error('Public sources exceed the file or byte limit.');
        const bytes = context.files.get(name) ?? await fs.readFile(file); total += bytes.length;
        files.set(name, bytes); roles.set(name, role); modes.set(name, stat.mode & 0o111 ? 0o755 : 0o644);
    };
    const manuscripts = new Set([...context.selected.map(page => page.path), ...context.matter.map(entry => entry.file).filter(Boolean)]);
    for (const name of manuscripts) await add(name, 'manuscript');
    // A Markdown link to an omitted chapter must not turn it into a public attachment.
    for (const name of context.assets) if (!/\.md$/i.test(name) || manuscripts.has(name)) await add(name, 'resource');
    for (const name of profile.delivery.extraFiles || []) await add(name, 'extra');
    const projects = leanProjects(config), selectedKeys = new Set<string>(profile.delivery.leanProjects || []);
    if ([...selectedKeys].some(key => !projects.some(project => project.key === key))) throw new Error('A selected Lean project is not configured in this workspace.');
    const lean: PublicationDeliveryPlan['lean'] = [], visited = new Set<string>();
    const inside = (base: string, value: string) => {
        const relative = path.relative(root, path.resolve(root, base, value)).split(path.sep).join('/');
        if (relative === '') return '';
        return publicPath(relative);
    };
    const collect = async (directory: string, dependencies: string[]): Promise<void> => {
        if (visited.has(directory)) return; visited.add(directory);
        const join = (name: string) => directory ? `${directory}/${name}` : name;
        const walk = async (name: string) => {
            const entries = await fs.readdir(name ? await safePath(root, name) : root, { withFileTypes: true });
            for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                if (entry.name.startsWith('.') || ['node_modules', 'out', 'dist', 'build'].includes(entry.name)) continue;
                const child = name ? `${name}/${entry.name}` : entry.name;
                if (entry.isSymbolicLink()) throw new Error('Lean publication sources cannot follow symbolic links.');
                if (entry.isDirectory()) await walk(child);
                else if (entry.isFile() && (/\.lean$/i.test(entry.name) || ['lean-toolchain', 'lakefile.toml', 'lake-manifest.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt'].includes(entry.name))) await add(child, 'lean');
            }
        };
        await walk(directory);
        const toolchain = join('lean-toolchain'), manifestFile = join('lake-manifest.json');
        if (!files.has(toolchain) || !files.has(manifestFile) || !files.has(join('lakefile.lean')) && !files.has(join('lakefile.toml'))) throw new Error(`Lean project ${directory || '.'} needs lean-toolchain, lakefile and lake-manifest.json.`);
        const manifest = JSON.parse(files.get(manifestFile).toString('utf8'));
        if (!Array.isArray(manifest.packages)) throw new Error('A Lean publication requires an existing dependency lock manifest.');
        for (const dependency of manifest.packages) {
            if (dependency.type === 'path' && typeof dependency.dir === 'string') {
                const target = inside(directory, dependency.dir); dependencies.push(target || '.'); await collect(target, dependencies);
            } else if (dependency.type === 'git' && typeof dependency.url === 'string' && /^[a-f0-9]{40,64}$/i.test(dependency.rev || '')
                && /^(?:https:\/\/[^/@\s]+\/|git@[^:\s]+:)/.test(dependency.url)) {
                // Remote dependencies are restored from exact revisions, never from a user's .lake cache.
            } else throw new Error('Lean dependencies must use workspace-local paths or public Git URLs pinned to exact commits.');
        }
    };
    for (const project of projects.filter(item => selectedKeys.has(item.key))) {
        const dependencies: string[] = [], scope = profile.delivery.leanScopes?.[project.key];
        const scoped = scope ? await scopedLeanFiles(root, project.root, scope, publicPath) : undefined;
        if (scoped) {
            dependencies.push(...scoped.localDependencies);
            for (const [name, bytes] of scoped.files) {
                if (files.has(name)) { if (!files.get(name).equals(bytes)) throw new Error(`Conflicting Lean publication projection: ${name}`); continue; }
                if (total + bytes.length > MAX_BYTES || files.size >= 10000) throw new Error('Public Lean sources exceed publication limits.');
                total += bytes.length; files.set(name, bytes); roles.set(name, 'lean'); modes.set(name, 0o644);
            }
        } else await collect(project.root, dependencies);
        const toolchainPath = project.root ? `${project.root}/lean-toolchain` : 'lean-toolchain';
        const toolchain = files.get(toolchainPath).toString('utf8').trim();
        if (toolchain.includes('..') || !/^[A-Za-z0-9._/-]+:(?:v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?|nightly-\d{4}-\d{2}-\d{2}|[a-f0-9]{40,64})$/.test(toolchain)) throw new Error('Pin the Lean toolchain to an exact release, dated nightly or commit.');
        if (project.target && (/^\s*-/.test(project.target) || /[\u0000-\u001f]/.test(project.target))) throw new Error('A Lean publication target cannot be a command-line option.');
        lean.push({ key: project.key, root: project.root || '.', toolchain, target: scoped ? 'MathWorkspacePublication' : project.target, localDependencies: [...new Set(dependencies)].sort(), ...(scoped ? { modules: scoped.modules, externalImports: scoped.externalImports, derivedConfigSha256: scoped.derivedConfigSha256 } : {}) });
    }
    assertPortablePaths(files.keys());
    const reserved = ['compiled.md', 'build-pdf.mjs', 'rebuild-lean.mjs', 'PUBLICATION.json', 'PUBLICATION-README.md', 'verification.json', 'CITATION.cff', 'release.json', 'SOURCE-CHECKSUMS.sha256'];
    if (reserved.some(name => files.has(name))) throw new Error('A public source path conflicts with a generated publication file.');
    const reviews = new LeanReviewService(), objects: any[] = [], builds = new Map<string, any>();
    const coverageTypes = new Set<string>(config.lean?.coverageTypes || DEFAULT_LEAN_COVERAGE_TYPES);
    for (const [id, label] of Object.entries(context.labels)) {
        if (!manuscripts.has(label.filePath) || !coverageTypes.has(label.type)) continue;
        if (!selectedKeys.size) { objects.push({ id, coverage: 'not-included', declarations: [], humanReview: 'unreviewed' }); continue; }
        try {
            const response = await reviews.get(root, id), evidence = response.evidence;
            const declarations = evidence.declarations.filter(item => selectedKeys.has(item.projectKey) && (!lean.find(project => project.key === item.projectKey)?.modules || !!item.source?.filePath && files.has(item.source.filePath))).map(item => ({ project: item.projectKey, name: item.qualifiedName, state: item.evidenceState, axioms: item.evidenceState === 'available' ? item.axioms : undefined }));
            objects.push({ id, coverage: declarations.length ? 'anchored' : 'unanchored', declarations, humanReview: declarations.length !== evidence.declarations.filter(item => selectedKeys.has(item.projectKey)).length ? 'scope-changed' : response.review.freshness, verdict: response.review.freshness === 'current' && declarations.length === evidence.declarations.filter(item => selectedKeys.has(item.projectKey)).length ? response.review.record?.verdict : undefined });
            for (const project of evidence.projects.filter(item => selectedKeys.has(item.projectKey))) builds.set(project.projectKey, { key: project.projectKey, inputFingerprint: project.inputFingerprint, toolchain: project.toolchain, target: project.target, state: project.build.state, finishedAt: project.build.finishedAt });
        } catch { objects.push({ id, coverage: 'unavailable', declarations: [], humanReview: 'unreviewed' }); }
    }
    const report = { schema: 'math-workspace.publication-evidence/v1', mathematicalCorrectnessAssessed: false,
        coverageTypes: [...coverageTypes], packageRebuild: { state: 'unverified', command: 'node rebuild-lean.mjs', meaning: 'Saved project build evidence is distinct from a fresh rebuild of the distributed package.' },
        buildPolicy: 'Current saved project-input-bound build evidence is reused; preparation never executes Lean or installs dependencies.',
        projects: lean.map(project => builds.get(project.key) || { key: project.key, state: 'unverified' }), objects };
    let source: PublicationDeliveryPlan['source'];
    try {
        const git = (args: string[], input?: any) => childProcess.spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, ...args], { input, timeout: 3000, maxBuffer: MAX_BYTES, env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } });
        const head = git(['rev-parse', '--verify', 'HEAD']);
        if (head.status === 0 && /^[a-f0-9]{40,64}$/.test(head.stdout.toString().trim())) {
            let matches = true;
            for (const [name, bytes] of files) { const blob = git(['show', `HEAD:./${name}`]); if (blob.status !== 0 || !blob.stdout.equals(bytes)) { matches = false; break; } }
            source = { commit: head.stdout.toString().trim(), matchesPublicInputs: matches };
        }
    } catch { /* Content digests remain authoritative for projects without Git. */ }
    return { plan: { files: [...files].map(([name, bytes]) => ({ path: name, sha256: sha256(bytes), bytes: bytes.length, mode: modes.get(name), role: roles.get(name) })), lean, report, ...(source ? { source } : {}) }, files };
}

export async function writeDelivery(directory: string, frozen: string, plan: PublicationPlan, renderArgs: string[], createdAt: string, buildId: string): Promise<PublicationArtifact[]> {
    if (!plan.delivery) return [];
    const source = new Map<string, any>(), lean = new Map<string, any>();
    const modes = new Map(plan.delivery.files.map(file => [file.path, file.mode]));
    for (const file of plan.delivery.files) {
        const bytes = await fs.readFile(await safePath(frozen, file.path));
        if (sha256(bytes) !== file.sha256) throw new Error('A frozen public source changed.');
        source.set(file.path, bytes); if (file.role === 'lean') lean.set(file.path, bytes);
    }
    const compiled = await fs.readFile(path.join(directory, 'compiled.md'));
    if (source.has('compiled.md') || source.has('build-pdf.mjs') || source.has('rebuild-lean.mjs') || source.has('PUBLICATION.json')) throw new Error('A public source path conflicts with a generated publication file.');
    source.set('compiled.md', compiled);
    const args = renderArgs.map(arg => arg === '../compiled.md' ? 'compiled.md' : arg === '--out=../publication.pdf' ? '--out=publication.pdf' : arg);
    for (const arg of args.filter(item => item.startsWith('--front-matter='))) {
        const name = arg.slice('--front-matter='.length); source.set(name, await fs.readFile(await safePath(frozen, name)));
    }
    source.set('.math-workspace/config.json', Buffer.from(canonical({ language: plan.profile.language, lean: { projects: [] } })));
    const credentialNames = [...new Set(['ZENODO_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITLAB_TOKEN', plan.profile.zenodo?.tokenEnv, plan.profile.delivery?.repository?.tokenEnv].filter(Boolean))];
    const cleanEnv = `const env={...process.env};for(const key of ${JSON.stringify(credentialNames)})delete env[key];\n`;
    source.set('build-pdf.mjs', Buffer.from(`import {spawnSync} from 'node:child_process';\n${cleanEnv}const result=spawnSync(process.env.MATH_WORKSPACE_COMMAND||'math-workspace',${JSON.stringify(args)},{cwd:new URL('.',import.meta.url),stdio:'inherit',env});\nif(result.error)throw result.error;process.exit(result.status??1);\n`));
    const rebuild = `import {spawnSync} from 'node:child_process';\n${cleanEnv}const projects=${JSON.stringify(plan.delivery.lean)};\nfor(const p of projects){const r=spawnSync('elan',['run',p.toolchain,'lake','build',...(p.target?[p.target]:[])],{cwd:new URL(p.root.replace(/\\/$/,'')+'/',import.meta.url),stdio:'inherit',env});if(r.error)throw r.error;if(r.status!==0)process.exit(r.status??1);}\n`;
    const identity = { schema: 'math-workspace.publication-source/v1', buildId, workId: plan.profile.workId, version: plan.profile.version, title: plan.profile.title, doi: plan.doi.versionDoi, conceptDoi: plan.doi.conceptDoi, selected: plan.selected.map(page => page.path), lean: plan.delivery.lean, source: plan.delivery.source, tools: { ...plan.tools, mathWorkspace: runtimeVersion },
        numbering: 'compiled.md retains the reviewed edition numbering. Rebuild the PDF from compiled.md rather than rescanning a partial manuscript.' };
    source.set('PUBLICATION.json', Buffer.from(canonical(identity)));
    const readme = Buffer.from(`# ${plan.profile.title} — ${plan.profile.version}\n\nPublic sources for this edition only. See PUBLICATION.json. The accompanying release checksums.sha256 authenticates the downloaded archive.\n\nPDF: install the Math Workspace CLI version recorded in PUBLICATION.json and the recorded Pandoc/TeX tools, then run node build-pdf.mjs. compiled.md retains this edition's numbering.\n\nLean: install the pinned toolchain deliberately, then run node rebuild-lean.mjs. Lake may fetch Git dependencies at the exact commits in lake-manifest.json. Local path dependencies are included. Build caches are omitted.\n\nverification.json reports saved build evidence, formal anchors and human review separately. Unverified, stale or missing evidence does not assert proof coverage or mathematical correctness.\n`);
    validatePublicationMedia(source, [...source.keys()].filter(name => /\.md$/i.test(name) && !name.startsWith('.math-workspace/')));
    validatePublicationMedia(source, ['compiled.md'], { normalizedMath: true });
    const fragments = [...source.keys()].filter(name => /^\.math-workspace\/publication-front-\d+\.md$/.test(name));
    validatePublicationMedia(source, fragments, { normalizedMath: true, contexts: new Map(fragments.map(name => [name, 'front.md'])) });
    source.set('PUBLICATION-README.md', readme); if (!source.has('README.md')) source.set('README.md', readme);
    source.set('rebuild-lean.mjs', Buffer.from(rebuild));
    const result: PublicationArtifact[] = ['source.zip', 'verification.json', 'CITATION.cff'];
    if (lean.size) { lean.set('rebuild-lean.mjs', Buffer.from(rebuild)); lean.set('PUBLICATION.json', Buffer.from(canonical(identity))); lean.set('README.md', readme); await fs.writeFile(path.join(directory, 'lean.zip'), publicationZip(lean, modes), { flag: 'wx' }); result.push('lean.zip'); }
    source.set('verification.json', Buffer.from(canonical(plan.delivery.report)));
    await fs.writeFile(path.join(directory, 'source.zip'), publicationZip(source, modes), { flag: 'wx' });
    await fs.writeFile(path.join(directory, 'verification.json'), canonical(plan.delivery.report), { flag: 'wx' });
    const q = (value: any) => JSON.stringify(String(value || ''));
    const citation = `cff-version: 1.2.0\nmessage: ${q(plan.profile.preferredCitation || 'Please cite this edition.')}\ntype: dataset\ntitle: ${q(plan.profile.title)}\nversion: ${q(plan.profile.version)}\ndate-released: ${q(plan.profile.publicationDate || createdAt.slice(0, 10))}\nauthors:\n${(plan.profile.authors || []).map(author => `  - name: ${q(author.name)}${author.orcid ? `\n    orcid: ${q(author.orcid.startsWith('http') ? author.orcid : 'https://orcid.org/' + author.orcid)}` : ''}`).join('\n')}\n${plan.doi.versionDoi ? `doi: ${q(plan.doi.versionDoi)}\n` : ''}${plan.profile.license ? `license: ${q(/^cc[-0]/i.test(plan.profile.license) ? plan.profile.license.toUpperCase() : plan.profile.license)}\n` : ''}`;
    const conceptIdentifier = plan.doi.conceptDoi ? `identifiers:\n  - type: doi\n    value: ${q(plan.doi.conceptDoi)}\n` : '';
    const preferred = `preferred-citation:\n  type: book\n  title: ${q(plan.profile.title)}\n  authors:\n${(plan.profile.authors || []).map(author => `    - name: ${q(author.name)}${author.orcid ? `\n      orcid: ${q(author.orcid.startsWith('http') ? author.orcid : 'https://orcid.org/' + author.orcid)}` : ''}`).join('\n')}\n  year: ${q((plan.profile.publicationDate || createdAt).slice(0, 4))}\n${plan.doi.versionDoi ? `  doi: ${q(plan.doi.versionDoi)}\n` : ''}`;
    await fs.writeFile(path.join(directory, 'CITATION.cff'), citation + conceptIdentifier + preferred, { flag: 'wx' });
    return result;
}
