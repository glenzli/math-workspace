import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PublicationStore, canonical, safePath, sha256 } from './store';
import { publicationZipFiles } from './zip';
import type { PublicationPackageRequest, PublicationPackageReceipt, PublicationServiceOptions, PublicationPackageRunOptions } from './types';
const fs = require('node:fs/promises'), os = require('node:os'), childProcess = require('node:child_process');
const digest = (value: string) => /^[a-f0-9]{64}$/.test(value || '');

/** Owns explicit execution, cancellation and independent receipts. Frozen release files are never edited. */
export class PublicationPackageRebuilder {
    private active = new Map<string, { buildId: string; manifestSha256: string; controller: { signal: NonNullable<PublicationPackageRunOptions['signal']>; abort(): void } }>();
    constructor(private readonly store: PublicationStore, private readonly options: PublicationServiceOptions) {}
    async receipts(profileId: string): Promise<PublicationPackageReceipt[]> {
        return (await this.store.packageRebuilds(profileId)).map(receipt => {
            if (receipt.state !== 'running') return receipt;
            try { process.kill(receipt.runnerPid, 0); return receipt; }
            catch (error: any) { return error.code === 'ESRCH' ? { ...receipt, state: 'interrupted', recoveredFromInterruptedProcess: true, detail: 'The recorded rebuild process exited without a terminal acknowledgement.' } : receipt; }
        });
    }
    cancel(profileId: string, buildId: string, manifestSha256: string): void {
        const active = this.active.get(profileId);
        if (!active || active.buildId !== buildId || active.manifestSha256 !== manifestSha256) throw new Error('No matching active package rebuild.');
        active.controller.abort();
    }
    async validate(profileId: string, buildId: string, request: PublicationPackageRequest, options: PublicationPackageRunOptions = {}): Promise<PublicationPackageReceipt> {
        if (!['lean.zip','source.zip'].includes(request.artifact) || !digest(request.manifestSha256) || !digest(request.packageSha256)) throw new Error('Review the exact frozen package and manifest digests.');
        const timeoutMs = request.timeoutMs ?? 10 * 60 * 1000;
        if (!Number.isInteger(timeoutMs) || timeoutMs < 20 || timeoutMs > 60 * 60 * 1000) throw new Error('Invalid package rebuild timeout.');
        if (this.active.has(profileId)) throw new Error('A package rebuild is already active for this profile.');
        const controller = new (globalThis as any).AbortController(), abort = () => controller.abort();
        options.signal?.addEventListener('abort',abort,{once:true}); if (options.signal?.aborted) abort();
        this.active.set(profileId,{buildId,manifestSha256:request.manifestSha256,controller});
        try { return await this.store.locked(profileId, async () => {
            const build = await this.store.build(profileId, buildId);
            if (build.manifestSha256 !== request.manifestSha256 || !build.publicArtifacts?.includes(request.artifact)) throw new Error('The frozen publication manifest or package changed.');
            const bytes = await this.store.artifact(profileId, buildId, request.artifact);
            if (sha256(bytes) !== request.packageSha256) throw new Error('The package digest differs from the reviewed artifact.');
            const manifest = JSON.parse((await this.store.artifact(profileId, buildId, 'manifest.json')).toString('utf8'));
            const targets = manifest.plan.delivery?.lean;
            if (!Array.isArray(targets) || !targets.length) throw new Error('This package has no Lean build targets.');
            const files = publicationZipFiles(bytes), identity = JSON.parse(files.get('PUBLICATION.json')?.toString('utf8') || '{}');
            if (identity.buildId !== buildId || canonical(identity.lean) !== canonical(targets)) throw new Error('The package build targets differ from the frozen manifest.');
            const receipt: PublicationPackageReceipt = { schema: 'math-workspace.publication-package-rebuild/v1', id: randomBytes(16).toString('hex'), profileId, buildId,
                artifact: request.artifact, manifestSha256: request.manifestSha256, packageSha256: request.packageSha256, state: 'running', startedAt: new Date().toISOString(), runnerPid: process.pid,
                allowDependencies: request.allowDependencies === true, targets: targets.map(({key,root,toolchain,target}) => ({key,root,toolchain,target})), locks: [], results: [] };
            let directory: string | undefined;
            try {
                await this.store.writePackageRebuild(receipt);
                for (const [name,value] of files) if (name.endsWith('lake-manifest.json')) {
                    const lock = JSON.parse(value.toString('utf8')); receipt.locks.push({ path: name, sha256: sha256(value) });
                    if (!Array.isArray(lock.packages)) throw new Error('Missing locked package dependency list.');
                    for (const dependency of lock.packages) {
                        if (dependency.type === 'git') {
                            if (!/^[a-f0-9]{40,64}$/i.test(dependency.rev || '') || !/^(?:https:\/\/[^/@\s]+\/|git@[^:\s]+:)/.test(dependency.url || '')) throw new Error('Rebuild dependencies must use exact public Git commits.');
                            if (!receipt.allowDependencies) { receipt.state = 'blocked'; receipt.detail = 'A clean rebuild needs pinned Git dependencies. Explicitly approve dependency downloads before executing it.'; }
                        } else if (dependency.type === 'path' && typeof dependency.dir === 'string') {
                            const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), dependency.dir));
                            if (target === '..' || target.startsWith('../') || path.posix.isAbsolute(target) || !files.has(path.posix.join(target, 'lake-manifest.json'))) throw new Error('A local dependency escapes or is absent from this package.');
                        } else throw new Error('Unsupported package dependency in frozen bundle.');
                    }
                }
                if (controller.signal.aborted) receipt.state = 'cancelled';
                if (receipt.state !== 'running') return receipt;
                directory = await fs.mkdtemp(path.join(os.tmpdir(), 'math-publication-rebuild-'));
                for (const [name,value] of files) { const destination = await safePath(directory, name); await fs.mkdir(path.dirname(destination), { recursive: true }); await fs.writeFile(destination, value, { flag: 'wx' }); }
                const env: any = { ...process.env, ...this.options.environment };
                for (const key of Object.keys(env)) if (/^(?:LEAN_|LAKE_|GIT_)/.test(key) || /(?:TOKEN|SECRET|PASSWORD)$/.test(key) || key === 'ELAN_TOOLCHAIN') delete env[key];
                for (const key of [manifest.plan.profile.zenodo?.tokenEnv,manifest.plan.profile.delivery?.repository?.tokenEnv].filter(Boolean)) delete env[key];
                env.LAKE_CACHE_DIR = ''; env.XDG_CACHE_HOME = path.join(directory,'.cache');
                env.GIT_TERMINAL_PROMPT = '0'; env.GIT_CONFIG_COUNT = '1'; env.GIT_CONFIG_KEY_0 = 'core.hooksPath'; env.GIT_CONFIG_VALUE_0 = '/dev/null';
                const started = Date.now();
                for (const target of receipt.targets) {
                    const cwd = target.root === '.' ? directory : await safePath(directory, target.root);
                    const toolchain = (await fs.readFile(path.join(cwd,'lean-toolchain'),'utf8')).trim();
                    if (toolchain !== target.toolchain || toolchain.includes('..') || !/^[A-Za-z0-9._/-]+:(?:v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?|nightly-\d{4}-\d{2}-\d{2}|[a-f0-9]{40,64})$/.test(toolchain) || target.target?.startsWith('-') || /[\u0000-\u001f]/.test(target.target || '')) throw new Error('The package toolchain or target is not pinned to the reviewed identity.');
                    options.onProgress?.(`Rebuilding frozen Lean package: ${target.key}`);
                    let killTimer: ReturnType<typeof setTimeout> | undefined;
                    let cause: PublicationPackageReceipt['state'] | undefined, output = '', worker: any;
                    const command = ['elan','run',toolchain,'lake','--no-cache','build',...(target.target ? [target.target] : [])];
                    const stop = (state: PublicationPackageReceipt['state']) => {
                        cause ||= state;
                        try { process.platform === 'win32' ? worker?.kill('SIGTERM') : process.kill(-worker.pid,'SIGTERM'); } catch {}
                        killTimer ||= setTimeout(() => { try { process.platform === 'win32' ? worker?.kill('SIGKILL') : process.kill(-worker.pid,'SIGKILL'); } catch {} }, 1500);
                    };
                    const interrupted = () => stop('cancelled'); controller.signal.addEventListener('abort', interrupted, { once: true });
                    const timer = setTimeout(() => stop('timed-out'), Math.max(1,timeoutMs-(Date.now()-started)));
                    const completed = new Promise<{ code: number | null; signal?: string }>(resolve => {
                        try {
                            worker = childProcess.spawn(command[0],command.slice(1),{cwd,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
                            const append = (bytes: any) => { output = (output + bytes.toString()).slice(-1024 * 1024); };
                            worker.stdout.on('data',append); worker.stderr.on('data',append);
                            worker.once('error', error => { output += String(error.message); resolve({code:null}); });
                            worker.once('close',(code,signal) => resolve({code,signal:signal || undefined}));
                        } catch (error) { output += String(error); resolve({code:null}); }
                    });
                    receipt.workerPid = worker?.pid; await this.store.writePackageRebuild(receipt);
                    if (controller.signal.aborted) stop('cancelled');
                    const result = await completed; clearTimeout(timer); if (killTimer) clearTimeout(killTimer); controller.signal.removeEventListener('abort', interrupted);
                    receipt.results.push({ key: target.key,command,exitCode:result.code,signal:result.signal,output }); delete receipt.workerPid;
                    if (cause || result.code !== 0) { receipt.state = cause || (result.signal ? 'interrupted' : 'failed'); break; }
                }
                if (receipt.state === 'running') {
                    receipt.resolvedLocks = [];
                    const identities = (lock: any) => canonical(lock.packages.map((p: any) => ({ name:p.name,type:p.type,url:p.url,rev:p.rev,dir:p.dir,subDir:p.subDir,configFile:p.configFile,manifestFile:p.manifestFile })).sort((a,b) => String(a.name).localeCompare(String(b.name))));
                    for (const lock of receipt.locks) {
                        const resolved = await fs.readFile(await safePath(directory,lock.path));
                        if (identities(JSON.parse(resolved.toString('utf8'))) !== identities(JSON.parse(files.get(lock.path).toString('utf8')))) throw new Error(`The rebuild changed pinned dependency identities: ${lock.path}`);
                        receipt.resolvedLocks.push({ path:lock.path,sha256:sha256(resolved) });
                    }
                    receipt.state = 'passed';
                }
                receipt.detail = receipt.state === 'passed' ? 'The exact frozen package rebuilt in a fresh directory; this is independent of saved project builds and human correspondence review.' : 'The frozen package rebuild did not complete successfully. Inspect the per-target result.';
            } catch (error) { receipt.state = controller.signal.aborted ? 'cancelled' : 'failed'; receipt.detail = error instanceof Error ? error.message : String(error); }
            finally {
                receipt.finishedAt = new Date().toISOString();
                try { await this.store.writePackageRebuild(receipt); }
                finally { if (directory) await fs.rm(directory,{recursive:true,force:true}); }
            }
            return receipt;
        }); } finally { this.active.delete(profileId); options.signal?.removeEventListener('abort',abort); }
    }
}
