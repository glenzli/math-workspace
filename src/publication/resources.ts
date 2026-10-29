import MarkdownIt from 'markdown-it';
import * as path from 'node:path';
import { MarkdownFence } from '@math-workspace/core';
import { interactiveFigureReference } from '../figures/reference';
import { relativeInput, safePath } from './store';
const fs = require('node:fs/promises');
const markdown = new MarkdownIt({ html: true });
export interface PublicationResource { target: string; image: boolean; interactive?: boolean; line: number }
interface Destination { target: string; start: number; end: number; html?: boolean; image?: boolean }
const blank = (text: string) => text.replace(/[^\r\n]/g, ' ');
const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;
const escaped = (text: string, at: number) => { let count = 0; while (at > 0 && text[--at] === '\\') count++; return count % 2 === 1; };
/** Keep offsets while excluding literal examples. Markdown is never rendered/serialized to rewrite paths. */
export function literalMarkdownMask(content: string): string {
    const fence = new MarkdownFence();
    let masked = content.split('\n').map(line => fence.consume(line) ? blank(line) : line).join('\n');
    masked = masked.replace(/<!--[\s\S]*?-->/g, blank);
    // Match complete delimiter runs before masking single backticks.
    masked = masked.replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, (text, _run, _body, offset) => escaped(masked, offset) ? text : blank(text));
    const lines = masked.split('\n');
    for (const token of markdown.parse(masked, {})) if (token.type === 'code_block' && token.map) {
        for (let line = token.map[0]; line < token.map[1]; line++) lines[line] = blank(lines[line]);
    }
    return lines.join('\n');
}
function mathPairs(content: string, source: string): Array<[number, number]> {
    const masked = literalMarkdownMask(content), pairs: Array<[number, number]> = []; let open: number | undefined;
    for (let at = 0; at < masked.length - 1; at++) {
        if (masked.slice(at, at + 2) !== '$$' || escaped(masked, at) || masked[at - 1] === '$' || masked[at + 2] === '$') continue;
        if (open === undefined) open = at; else { pairs.push([open, at]); open = undefined; }
        at++;
    }
    if (open !== undefined) throw new Error(`${source}:${lineAt(content, open)}: Unclosed display math delimiter ($$).`);
    return pairs;
}
/** Only insert delimiter line breaks. The original LaTeX between delimiters stays intact. */
export function normalizeDisplayMath(content: string, source = 'Markdown'): string {
    const edits: Array<{ at: number; text: string }> = [];
    for (const [open, close] of mathPairs(content, source)) {
        if (!content.slice(open + 2, close).includes('\n')) continue;
        for (const at of [open, close]) {
            const start = content.lastIndexOf('\n', at - 1) + 1;
            const before = content.slice(start, at), quote = /^(?:[ \t]*>[ \t]*)*/.exec(before)[0];
            if (before.slice(quote.length).trim()) edits.push({ at, text: '\n' + quote });
            if (content[at + 2] !== '\n' && content[at + 2] !== '\r' && at + 2 < content.length) edits.push({ at: at + 2, text: '\n' + quote });
        }
    }
    for (const edit of edits.sort((a, b) => b.at - a.at)) content = content.slice(0, edit.at) + edit.text + content.slice(edit.at);
    return content;
}
function resourceMask(content: string): string {
    let masked = literalMarkdownMask(content);
    // A Markdown-looking string in TeX is not a resource declaration.
    masked = masked.replace(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<![\\$])\$(?!\$)[^\n]*?(?<!\\)\$(?!\$)/g, blank);
    return masked;
}
function destinations(content: string): Destination[] {
    const found: Destination[] = [];
    const add = (at: number) => {
        const result = markdown.helpers.parseLinkDestination(content, at, content.length);
        if (result.ok) found.push({ target: markdown.normalizeLink(result.str), start: at + (content[at] === '<' ? 1 : 0), end: result.pos - (content[at] === '<' ? 1 : 0) });
    };
    for (const match of content.matchAll(/\]\(\s*|^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?\[[^\]\n]+\]:\s*/gm)) add(match.index + match[0].length);
    for (const tag of content.matchAll(/<(?:img|audio|video|source|a|link|image|use)\b[^>]*>/gi)) {
        if (/\bsrcset\s*=/i.test(tag[0])) throw new Error(`Markdown:${lineAt(content, tag.index)}: Media needs explicit src paths; srcset is not supported.`);
        for (const attr of tag[0].matchAll(/\b(?:src|poster|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
            const raw = attr[1] ?? attr[2] ?? attr[3], offset = attr[0].indexOf('=') + 1;
            const valueStart = offset + attr[0].slice(offset).search(/\S/) + (attr[1] !== undefined || attr[2] !== undefined ? 1 : 0);
            const start = tag.index + attr.index + valueStart;
            found.push({ target: markdown.utils.unescapeAll(raw), start, end: start + raw.length, html: true, image: !/^<a\b/i.test(tag[0]) });
        }
    }
    return found;
}
/** Same declared figure/media contract as Reader. No directory crawl or project script execution. */
export function resourceTargets(content: string): PublicationResource[] {
    const masked = resourceMask(content), spans = destinations(masked), found: PublicationResource[] = [];
    if (/<(?:script|iframe|object|embed|base)\b/i.test(masked)) throw new Error('Static Markdown cannot embed executable HTML; declare an interactive figure with a static poster.');
    const definitions = new Map<string, string>();
    for (const match of masked.matchAll(/^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?\[([^\]\n]+)\]:\s*/gm)) {
        const destination = markdown.helpers.parseLinkDestination(masked, match.index + match[0].length, masked.length);
        const key = markdown.utils.normalizeReference(match[1]);
        if (destination.ok) {
            const target = markdown.normalizeLink(destination.str);
            if (definitions.has(key) && definitions.get(key) !== target) throw new Error(`Conflicting reference definition at line ${lineAt(content, match.index)}: ${match[1]}`);
            definitions.set(key, target);
        }
    }
    const add = (target: string, image: boolean, line: number, interactive = false) => {
        const span = spans.find(item => item.target === target);
        found.push({ target, image, line: span ? lineAt(masked, span.start) : line, ...(interactive ? { interactive } : {}) });
    };
    const visit = (tokens: any[], line = 1) => {
        const figure = interactiveFigureReference(tokens);
        if (figure) add(figure.source, false, line, true);
        for (const token of tokens) {
            const here = token.map ? token.map[0] + 1 : line;
            if (token.type === 'image') add(token.attrGet('src'), true, here);
            if (token.type === 'link_open') add(token.attrGet('href'), false, here);
            if (token.type === 'html_inline' || token.type === 'html_block') {
                for (const ref of destinations(token.content)) add(ref.target, ref.image === true, here);
            }
            if (token.children && token.type !== 'image') visit(token.children, here);
        }
    };
    const environment = {};
    visit(markdown.parse(masked, environment));
    for (const match of masked.matchAll(/!\[/g)) {
        if (escaped(masked, match.index)) continue;
        const tokens = markdown.parseInline(masked.slice(match.index), environment)[0]?.children;
        if (tokens?.[0]?.type !== 'image') throw new Error(`Unresolved or malformed image reference at line ${lineAt(content, match.index)}.`);
    }
    return found;
}
export function localResource(source: string, target: string): string | undefined {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) return undefined;
    let clean: string;
    try { clean = decodeURIComponent(target.split(/[?#]/)[0]); } catch { throw new Error('Invalid percent encoding in resource path.'); }
    if (!clean || path.posix.isAbsolute(clean) || /[\\\u0000-\u001f\u007f]/.test(clean)) throw new Error('Resources must use paths inside the project.');
    return relativeInput(path.posix.normalize(path.posix.join(path.posix.dirname(source), clean)));
}
/** Resource admission is also used by source delivery; an explicit link never authorizes secrets/caches. */
export function publicResourcePath(value: string): string {
    relativeInput(value);
    if (value.split('/').some(part => ['.git', '.dev-mesh', '.codex', '.agents', '.lake', '.math-workspace', '.aws', '.ssh', '.gnupg', '.npmrc', '.netrc', '.git-credentials', 'node_modules'].includes(part.toLowerCase()) || /^\.env(?:\.|$)/i.test(part))
        || /\.(?:pem|key|p12|pfx)$/i.test(value)) throw new Error(`This file is not eligible for public delivery: ${value}`);
    return value;
}
function checkReference(source: string, ref: PublicationResource): string | undefined {
    const local = localResource(source, ref.target);
    if (!local) {
        if (ref.image && !/^(?:#|data:image\/)/i.test(ref.target)) throw new Error(`Publication media must use local frozen resources. Unfrozen publication media: ${ref.target}; remote media is not downloaded.`);
        return;
    }
    if (/\.md$/i.test(local)) { if (ref.image) throw new Error('An image cannot refer to an omitted manuscript.'); return; }
    publicResourcePath(local);
    if (/\.(?:[cm]?js|tsx?|jsx|py|sh|bash|zsh|lean)$/i.test(local)) throw new Error(`Executable sources are not automatic static resources: ${local}`);
    return local;
}
/** Static declarations only; scripts inside an explicitly declared figure are never executed here. */
export function assertSelfContainedFigure(content: string, name: string): void {
    const resourceAttributes = /\b(?:src|poster)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))|<(?:link|image|use)\b[^>]*?\b(?:href|xlink:href)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))|url\(\s*["']?([^)'"\s]+)/gi;
    for (const match of content.matchAll(resourceAttributes)) {
        const value = markdown.utils.unescapeAll(match[1] || match[2] || match[3] || match[4] || match[5] || match[6] || match[7]);
        if (!/^(?:data:|#)/i.test(value)) throw new Error(`Interactive figure must be self-contained: ${name} references ${value}`);
    }
    if (/<(?:iframe|object|embed|base)\b|@import\b|\bsrcset\s*=/i.test(content)) throw new Error(`Interactive figure must be self-contained: ${name}`);
}
function assertResourceBytes(name: string, bytes: any): void {
    if (!bytes.length) throw new Error(`Empty resource: ${name}`);
    if (/\.(?:html?|svg|css)$/i.test(name)) assertSelfContainedFigure(bytes.toString('utf8'), name);
}
export function assertPortablePaths(names: Iterable<string>): void {
    const seen = new Map<string, string>();
    for (const name of names) {
        relativeInput(name);
        const key = name.normalize('NFC').toLowerCase();
        if (seen.has(key) && seen.get(key) !== name) throw new Error(`Conflicting output paths: ${seen.get(key)} and ${name}`);
        seen.set(key, name);
    }
    for (const [key, name] of seen) {
        const components = key.split('/'); components.pop();
        while (components.length) { if (seen.has(components.join('/'))) throw new Error(`Conflicting file/directory paths: ${name}`); components.pop(); }
    }
}
interface TexResource { target: string; command: string; line: number }
function texTargets(content: string): TexResource[] {
    const found: TexResource[] = [];
    for (const match of literalMarkdownMask(content).matchAll(/\\(includegraphics|input|include|bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        if (/[\\#$]/.test(match[2])) throw new Error(`Dynamic LaTeX resource path at line ${lineAt(content, match.index)} cannot be frozen.`);
        found.push({ target: relativeInput(match[2]), command: match[1], line: lineAt(content, match.index) });
    }
    return found;
}
function texNames(ref: TexResource): string[] {
    return path.posix.extname(ref.target) ? [ref.target] : (ref.command === 'includegraphics' ? ['.pdf', '.png', '.jpg', '.jpeg', '.svg'] : /bibliography|addbibresource/.test(ref.command) ? ['.bib'] : ['.tex']).map(ext => ref.target + ext);
}
export async function collectResources(root: string, documents: Map<string, string>, options: { read?: (name: string) => Promise<any> } = {}): Promise<Map<string, any>> {
    const files = new Map<string, any>(); let total = 0;
    const add = async (name: string): Promise<void> => {
        publicResourcePath(name);
        if (/\.(?:[cm]?js|tsx?|jsx|py|sh|bash|zsh|lean)$/i.test(name)) throw new Error(`Executable sources are not automatic static resources: ${name}`);
        if (files.has(name)) return;
        const file = await safePath(root, name), stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > 160 * 1024 * 1024) throw new Error(`Resource is not an eligible regular file: ${name}`);
        const bytes = options.read ? await options.read(name) : await fs.readFile(file);
        if (bytes.length > 160 * 1024 * 1024 || (total += bytes.length) > 160 * 1024 * 1024 || files.size >= 10000) throw new Error('Resource file/byte limit exceeded.');
        assertResourceBytes(name, bytes); files.set(name, bytes);
        if (/\.tex$/i.test(name)) await inspect(bytes.toString('utf8'), name, true);
    };
    const inspect = async (content: string, source: string, texOnly = false): Promise<void> => {
        let refs: PublicationResource[];
        try { refs = texOnly ? [] : resourceTargets(content); } catch (error: any) { throw new Error(`${source}: ${error.message}`); }
        for (const ref of refs) try {
            const name = checkReference(source, ref); if (name) await add(name);
        } catch (error: any) { throw new Error(`${source}:${ref.line}: ${ref.target}: ${error.message}`); }
        for (const ref of texTargets(content)) try {
            let name: string;
            for (const candidate of texNames(ref)) {
                try { await fs.access(await safePath(root, candidate)); name = candidate; break; }
                catch (error: any) { if (error.code !== 'ENOENT') throw error; }
            }
            if (!name) throw new Error('LaTeX resource is unavailable.');
            await add(name);
        } catch (error: any) { throw new Error(`${source}:${ref.line}: ${ref.target}: ${error.message}`); }
    };
    for (const [source, content] of documents) await inspect(content, source);
    assertPortablePaths([...documents.keys(), ...files.keys()]); return files;
}
/** Rebase parsed destinations only; all other source bytes (especially LaTeX) are left alone. */
export function rebaseMarkdownResources(content: string, source: string, output = 'compiled.md'): string {
    const masked = resourceMask(content), targets = new Set(resourceTargets(content).map(ref => ref.target));
    for (const span of destinations(masked).sort((a, b) => b.start - a.start)) {
        if (!targets.has(span.target)) continue;
        const local = localResource(source, span.target); if (!local) continue;
        const suffix = span.target.slice(span.target.split(/[?#]/)[0].length);
        const target = path.posix.relative(path.posix.dirname(output), local).split('/').map(part => encodeURIComponent(part).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/') + suffix;
        const value = span.html ? target.replace(/&/g, '&amp;') : target;
        content = content.slice(0, span.start) + value + content.slice(span.end);
    }
    return content;
}
export function validatePublicationMedia(files: Map<string, any>, manuscripts: string[], options: { normalizedMath?: boolean; contexts?: Map<string, string> } = {}): { checkedReferences: number } {
    assertPortablePaths(files.keys()); let checkedReferences = 0;
    for (const source of manuscripts) {
        const bytes = files.get(source); if (!bytes) throw new Error(`Missing public manuscript: ${source}`);
        const content = bytes.toString('utf8');
        if (options.normalizedMath && normalizeDisplayMath(content, source) !== content) throw new Error(`${source}: Display math delimiters must be on separate lines.`);
        for (const ref of resourceTargets(content)) try {
            const local = checkReference(options.contexts?.get(source) || source, ref); if (!local) continue;
            if (!files.has(local)) throw new Error(`Unresolved public media reference: ${source} → ${local}`);
            assertResourceBytes(local, files.get(local)); checkedReferences++;
        } catch (error: any) { throw new Error(`${source}:${ref.line}: ${ref.target}: ${error.message}`); }
    }
    const texSources = new Set([...manuscripts, ...[...files.keys()].filter(name => /\.tex$/i.test(name))]);
    for (const source of texSources) for (const ref of texTargets(files.get(source).toString('utf8'))) {
        const name = texNames(ref).find(candidate => files.has(candidate));
        if (!name) throw new Error(`${source}:${ref.line}: Unresolved LaTeX resource: ${ref.target}`);
        publicResourcePath(name); assertResourceBytes(name, files.get(name)); checkedReferences++;
    }
    return { checkedReferences };
}
