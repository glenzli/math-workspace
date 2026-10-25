import type { PublicationFileBytes } from './artifacts';
import { sha256 } from './store';
import type { PublicationProfile, PublicationRepositoryState, PublicationServiceOptions } from './types';
const URL = require('node:url').URL;

function host(state: Pick<PublicationRepositoryState, 'target'>) {
    const target = state.target, github = target.provider === 'github';
    const repository = (target.url.startsWith('git@') ? target.url.split(':').slice(1).join(':') : new URL(target.url).pathname.slice(1)).replace(/\.git\/?$/, '').replace(/\/$/, '');
    if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(repository) || repository.split('/').some(part => part === '.' || part === '..') || github && repository.split('/').length !== 2) throw new Error('Invalid hosted publication repository path.');
    return { github, repository, origin: github ? 'https://github.com' : 'https://gitlab.com',
        api: github ? `https://api.github.com/repos/${repository}` : `https://gitlab.com/api/v4/projects/${encodeURIComponent(repository)}` };
}
function marker(state: PublicationRepositoryState): string { return `Math Workspace publication\n\nBuild: ${state.buildId}\nManifest-SHA256: ${state.manifestSha256}\nSource-commit: ${state.commit}\n`; }
async function bodyBytes(response: any, limit: number): Promise<any> {
    const length = response.headers?.get('content-length'); if (length && Number(length) > limit) throw new Error('The release service exceeded the expected artifact size.');
    if (!response.body?.getReader) { const bytes = Buffer.from(await response.arrayBuffer()); if (bytes.length > limit) throw new Error('The release service exceeded the expected artifact size.'); return bytes; }
    const reader = response.body.getReader(), chunks: any[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; const bytes = Buffer.from(part.value); size += bytes.length; if (size > limit) throw new Error('The release service exceeded the expected artifact size.'); chunks.push(bytes); } }
    finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    return Buffer.concat(chunks);
}
function client(state: Pick<PublicationRepositoryState, 'target'>, options: PublicationServiceOptions, anonymous = false) {
    const provider = host(state), token = !anonymous && (options.environment || process.env)[state.target.tokenEnv!];
    const request = async (url: string, method = 'GET', body?: any, binary = false, allowMissing = false): Promise<any> => {
        const parsed = new URL(url), allowed = new URL(provider.api);
        const upload = provider.github && parsed.origin === 'https://uploads.github.com' && parsed.pathname.startsWith(`/repos/${provider.repository}/releases/`);
        if (!(parsed.origin === allowed.origin && (parsed.pathname === allowed.pathname || parsed.pathname.startsWith(allowed.pathname + '/')) || upload) || parsed.username || parsed.password || parsed.hash) throw new Error('The release API destination is not trusted.');
        if (!anonymous && !token) throw new Error(`Configure ${state.target.tokenEnv} in the server process.`);
        const controller = new (globalThis as any).AbortController(), timer = setTimeout(() => controller.abort(), 60000);
        try {
            const multipart = body instanceof (globalThis as any).FormData;
            const response = await (options.fetch || (globalThis as any).fetch)(url, { method, redirect: 'error', credentials: 'omit', signal: controller.signal,
                headers: { Accept: 'application/json', ...(!anonymous ? provider.github ? { Authorization: `Bearer ${token}` } : { 'PRIVATE-TOKEN': token } : {}),
                    ...(body !== undefined && !multipart ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' } : {}) },
                ...(body !== undefined ? { body: binary || multipart ? body : JSON.stringify(body) } : {}) });
            if (allowMissing && response.status === 404) { await response.body?.cancel().catch(() => undefined); return null; }
            if (!response.ok) throw new Error(`The release API returned HTTP ${response.status}. Read its state before retrying.`);
            const bytes = await bodyBytes(response, 2 * 1024 * 1024); return JSON.parse(bytes.toString('utf8'));
        } catch (error) {
            if (error instanceof Error && /HTTP|trusted|size/.test(error.message)) throw error;
            throw new Error('The hosted release result is unknown. Read the existing release before retrying.');
        } finally { clearTimeout(timer); }
    };
    return { ...provider, request };
}
function assetUrl(state: PublicationRepositoryState, name: string, value: string): string {
    const provider = host(state), parsed = new URL(value, provider.origin);
    const prefix = provider.github ? `/${provider.repository}/releases/download/${encodeURIComponent(state.target.tag)}/` : `/${provider.repository}/uploads/`;
    const projectPrefix = !provider.github && /^[1-9][0-9]*$/.test(state.hostedProjectId || '') ? `/-/project/${state.hostedProjectId}/uploads/` : undefined;
    if (parsed.origin !== provider.origin || !(parsed.pathname.startsWith(prefix) || projectPrefix && parsed.pathname.startsWith(projectPrefix)) || parsed.username || parsed.password || parsed.hash || parsed.search
        || decodeURIComponent(parsed.pathname.split('/').pop() || '') !== name) throw new Error('The release asset URL differs from this repository and filename.');
    return parsed.toString();
}
async function download(state: PublicationRepositoryState, url: string, file: PublicationFileBytes, options: PublicationServiceOptions, authenticated = false): Promise<void> {
    const provider = host(state), token = (options.environment || process.env)[state.target.tokenEnv!];
    for (let hop = 0; hop < 6; hop++) {
        const parsed = new URL(url);
        const allowed = parsed.origin === provider.origin || provider.github && ['https://api.github.com', 'https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(parsed.origin)
            || !provider.github && parsed.origin === 'https://storage.googleapis.com';
        if (!allowed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw new Error('Untrusted release download destination.');
        const controller = new (globalThis as any).AbortController(), timer = setTimeout(() => controller.abort(), 60000);
        try {
            const response = await (options.fetch || (globalThis as any).fetch)(url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: controller.signal, headers: {
                Accept: 'application/octet-stream', ...(authenticated && parsed.origin === 'https://api.github.com' ? { Authorization: `Bearer ${token}` } : {}) } });
            if ([301, 302, 303, 307, 308].includes(response.status)) { const next = response.headers.get('location'); if (!next) throw new Error('The asset redirect is missing.'); url = new URL(next, url).toString(); await response.body?.cancel().catch(() => undefined); continue; }
            if (response.status !== 200) throw new Error(`The public release artifact returned HTTP ${response.status}.`);
            const bytes = await bodyBytes(response, file.bytes.length);
            if (bytes.length !== file.bytes.length || sha256(bytes) !== file.sha256) throw new Error('A release artifact differs from this edition.'); return;
        } finally { clearTimeout(timer); }
    }
    throw new Error('Too many release artifact redirects.');
}
function releaseMatches(state: PublicationRepositoryState, release: any): void {
    if (!release || release.tag_name !== state.target.tag || (release.body ?? release.description) !== marker(state)) throw new Error('The existing hosted release is not bound to this exact edition.');
}
export async function inspectHostedRepository(target: PublicationRepositoryState['target'], options: PublicationServiceOptions, anonymous = false): Promise<void> {
    if (target.provider === 'git') return;
    const configured = !!(options.environment || process.env)[target.tokenEnv!];
    const api = client({ target }, options, anonymous || !configured), project = await api.request(api.api);
    const matches = api.github ? project.private === false && String(project.full_name).toLowerCase() === api.repository.toLowerCase()
        : project.visibility === 'public' && project.path_with_namespace === api.repository;
    if (!matches) throw new Error('Choose a public repository with the reviewed identity. Repository visibility is never changed automatically.');
}

/** Resumes one identified release, never deletes or replaces an unowned asset. */
export async function publishHostedRelease(state: PublicationRepositoryState, files: PublicationFileBytes[], profile: PublicationProfile, options: PublicationServiceOptions, save: (value: PublicationRepositoryState) => Promise<void>): Promise<PublicationRepositoryState> {
    const api = client(state, options), tag = encodeURIComponent(state.target.tag);
    await inspectHostedRepository(state.target, options);
    if (!api.github) {
        const project = await api.request(api.api);
        if (!Number.isSafeInteger(project.id) || project.id < 1 || project.path_with_namespace !== api.repository) throw new Error('The GitLab project identity differs from this repository.');
        state = { ...state, hostedProjectId: String(project.id) }; await save(state);
    }
    let release = await api.request(`${api.api}/releases/${api.github ? 'tags/' : ''}${tag}`, 'GET', undefined, false, true);
    if (!release && api.github) {
        const drafts = await api.request(`${api.api}/releases?per_page=100`);
        const matches = drafts.filter(item => item.tag_name === state.target.tag);
        if (matches.length > 1) throw new Error('More than one draft uses this release tag. Reconcile the hosted releases.');
        release = matches[0];
    }
    if (release) releaseMatches(state, release);
    if (api.github) {
        if (!release) release = await api.request(`${api.api}/releases`, 'POST', { tag_name: state.target.tag, target_commitish: state.commit, name: `${profile.title} ${profile.version}`, body: marker(state), draft: true });
        releaseMatches(state, release);
        if (!Number.isSafeInteger(release.id) || release.id < 1) throw new Error('Invalid hosted release identity.');
        state = { ...state, releaseId: String(release.id), releaseUrl: `${api.origin}/${api.repository}/releases/tag/${tag}` }; await save(state);
        let assets = await api.request(`${api.api}/releases/${release.id}/assets?per_page=100`);
        if (!Array.isArray(assets) || assets.some(asset => !files.some(file => file.artifact === asset.name)) || new Set(assets.map(asset => asset.name)).size !== assets.length) throw new Error('The hosted release has unexpected or repeated assets. Existing files are preserved.');
        const receipts: NonNullable<PublicationRepositoryState['assets']> = [];
        for (const file of files) {
            let asset = assets.find(item => item.name === file.artifact);
            if (!asset) {
                if (!release.draft) throw new Error('A published release is missing a reviewed artifact.');
                asset = await api.request(`https://uploads.github.com/repos/${api.repository}/releases/${release.id}/assets?name=${encodeURIComponent(file.artifact)}`, 'POST', file.bytes, true);
            }
            if (asset.name !== file.artifact || asset.size !== file.bytes.length || asset.digest && asset.digest !== `sha256:${file.sha256}` || !Number.isSafeInteger(asset.id)) throw new Error('A hosted asset differs from the reviewed file.');
            if (!asset.digest) await download(state, `${api.api}/releases/assets/${asset.id}`, file, options, true);
            receipts.push({ artifact: file.artifact, name: file.artifact, url: assetUrl(state, file.artifact, asset.browser_download_url) });
        }
        assets = await api.request(`${api.api}/releases/${release.id}/assets?per_page=100`);
        if (assets.length !== files.length || !files.every(file => assets.filter(asset => asset.name === file.artifact && asset.size === file.bytes.length && (!asset.digest || asset.digest === `sha256:${file.sha256}`)).length === 1)) throw new Error('The hosted release file set changed during upload.');
        state = { ...state, assets: receipts }; await save(state);
        if (release.draft) { release = await api.request(`${api.api}/releases/${release.id}`, 'PATCH', { draft: false }); releaseMatches(state, release); if (release.draft) throw new Error('The release service did not acknowledge publication.'); }
        return state;
    }
    if (release) {
        const links = release.assets?.links || [];
        if (links.length !== files.length || !files.every(file => links.filter(link => link.name === file.artifact).length === 1)) throw new Error('The existing release file set differs from this edition.');
        state = { ...state, releaseId: state.target.tag, releaseUrl: `${api.origin}/${api.repository}/-/releases/${tag}`, assets: links.map(link => ({ artifact: link.name, name: link.name, url: assetUrl(state, link.name, link.url) })) };
        for (const file of files) await download(state, state.assets!.find(asset => asset.artifact === file.artifact)!.url, file, options);
        return state;
    }
    const assets = [...(state.assets || [])];
    for (const file of files) {
        const known = assets.find(asset => asset.artifact === file.artifact);
        if (known) { await download(state, assetUrl(state, file.artifact, known.url), file, options); continue; }
        const form = new (globalThis as any).FormData(); form.append('file', new (globalThis as any).Blob([file.bytes]), file.artifact);
        const uploaded = await api.request(`${api.api}/uploads`, 'POST', form);
        const url = assetUrl(state, file.artifact, uploaded.full_path || `/${api.repository}${uploaded.url}`);
        assets.push({ artifact: file.artifact, name: file.artifact, url }); state = { ...state, assets }; await save(state);
    }
    release = await api.request(`${api.api}/releases`, 'POST', { name: `${profile.title} ${profile.version}`, tag_name: state.target.tag, description: marker(state), assets: { links: assets.map(asset => ({ name: asset.name, url: asset.url, link_type: 'other' })) } });
    releaseMatches(state, release);
    return { ...state, releaseId: state.target.tag, releaseUrl: `${api.origin}/${api.repository}/-/releases/${tag}` };
}

export async function verifyHostedRelease(state: PublicationRepositoryState, files: PublicationFileBytes[], options: PublicationServiceOptions): Promise<void> {
    await inspectHostedRepository(state.target, options, true);
    const api = client(state, options, true), tag = encodeURIComponent(state.target.tag);
    const release = await api.request(`${api.api}/releases/${api.github ? 'tags/' : ''}${tag}`); releaseMatches(state, release);
    if (release.draft) throw new Error('The hosted release is not public yet.');
    const assets = api.github ? await api.request(`${api.api}/releases/${release.id}/assets?per_page=100`) : release.assets?.links;
    if (!Array.isArray(assets) || assets.length !== files.length) throw new Error('The public release file set differs from this edition.');
    for (const file of files) {
        const matches = assets.filter(asset => asset.name === file.artifact); if (matches.length !== 1) throw new Error('A public release artifact is missing or repeated.');
        const url = assetUrl(state, file.artifact, api.github ? matches[0].browser_download_url : matches[0].url);
        await download(state, url, file, options);
    }
    const after = await api.request(`${api.api}/releases/${api.github ? 'tags/' : ''}${tag}`); releaseMatches(state, after);
}
