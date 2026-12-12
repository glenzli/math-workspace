import { isReaderApp } from './reader-host';
import { readerFetch, readerRoute } from './reader-route';
import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

export const emptyReaderImage = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const localAssetPrefix = '/api/asset?path=';
type ImageCandidate = [url: string, descriptor: string];

function imageCandidates(value: string): ImageCandidate[] {
    const candidates: ImageCandidate[] = [];
    let remaining = value;
    while (remaining) {
        const match = /^[,\s]*([^,\s][^\s]*)/.exec(remaining);
        if (!match) break;
        remaining = remaining.slice(match[0].length);
        const url = match[1].replace(/,+$/, '');
        if (url !== match[1]) { candidates.push([url, '']); continue; }
        const separator = remaining.indexOf(',');
        const descriptor = (separator < 0 ? remaining : remaining.slice(0, separator)).trim();
        remaining = separator < 0 ? '' : remaining.slice(separator + 1);
        if (!descriptor || /^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x)$/.test(descriptor)) candidates.push([url, descriptor]);
    }
    return candidates;
}

function formatSrcset(candidates: ImageCandidate[]): string {
    return candidates.map(([url, descriptor]) => descriptor ? `${url} ${descriptor}` : url).join(', ');
}

export function installWorkspaceAssetRule(markdown: MarkdownIt, resolvePath: (source: string, currentPath: string) => string): void {
    const defaultImage = markdown.renderer.rules.image!;
    const resolveSource = (source: string, currentPath: string) => /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(source)
        ? source : readerRoute(localAssetPrefix + encodeURIComponent(resolvePath(source, currentPath)));
    const prepareSrcset = (token: Token, currentPath: string) => {
        const index = token.attrIndex('srcset');
        if (index < 0) return;
        const value = token.attrs![index][1];
        token.attrs!.splice(index, 1);
        const variants = imageCandidates(value).flatMap(([url, descriptor]): ImageCandidate[] => {
            const source = markdown.normalizeLink(url);
            return markdown.validateLink(source) ? [[resolveSource(source, currentPath), descriptor]] : [];
        });
        if (!variants.length) return;
        if (isReaderApp() && variants.some(([url]) => url.startsWith(localAssetPrefix))) {
            token.attrSet('data-reader-srcset', JSON.stringify(variants));
        } else token.attrSet('srcset', formatSrcset(variants));
    };
    markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
        const token = tokens[index];
        const path = env.readerCurrentFilePath || '';
        const source = token.attrGet('src');
        if (source) {
            const route = resolveSource(source, path);
            if (isReaderApp() && route.startsWith(localAssetPrefix)) {
                token.attrSet('src', emptyReaderImage);
                token.attrSet('data-reader-asset', route);
            } else token.attrSet('src', route);
        }
        prepareSrcset(token, path);
        token.attrSet('referrerpolicy', 'no-referrer');
        return defaultImage(tokens, index, options, env, renderer);
    };
    markdown.renderer.rules.reader_image_source = (tokens, index, options, env, renderer) => {
        prepareSrcset(tokens[index], env.readerCurrentFilePath || '');
        return renderer.renderToken(tokens, index, options);
    };
}

/** Local image bytes cross MCP; object URLs live only as long as their article. */
export function mountReaderAssets(article: HTMLElement): () => void {
    if (!isReaderApp()) return () => {};
    let disposed = false;
    const urls = new Set<string>();
    const pending = new Map<string, Promise<string>>();
    const localUrl = (route: string): Promise<string> => {
        const existing = pending.get(route);
        if (existing) return existing;
        const loading = readerFetch(route).then(async response => {
            if (!response.ok) throw new Error(await response.text());
            const blob = await response.blob();
            if (disposed) return '';
            const url = URL.createObjectURL(blob); urls.add(url); return url;
        }).catch(error => { if (!disposed) console.warn('[math-workspace] Reader image unavailable', error); return ''; });
        pending.set(route, loading);
        return loading;
    };
    for (const image of article.querySelectorAll<HTMLImageElement>('img[data-reader-asset]')) {
        void localUrl(image.dataset.readerAsset!).then(url => {
            if (disposed || !image.isConnected) return;
            if (url) image.src = url;
            else image.removeAttribute('src');
        });
    }
    for (const source of article.querySelectorAll<HTMLImageElement | HTMLSourceElement>('[data-reader-srcset]')) {
        const candidates: ImageCandidate[] = JSON.parse(source.dataset.readerSrcset!);
        void Promise.all(candidates.map(async ([url, descriptor]): Promise<ImageCandidate> => [
            url.startsWith(localAssetPrefix) ? await localUrl(url) : url, descriptor
        ])).then(resolved => {
            if (!disposed && source.isConnected) source.srcset = formatSrcset(resolved.filter(([url]) => !!url));
        });
    }
    return () => { disposed = true; urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); };
}
