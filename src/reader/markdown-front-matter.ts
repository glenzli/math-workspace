import { CORE_SCHEMA, load } from 'js-yaml';

export interface MarkdownFrontMatter {
    endOffset: number;
    title?: string;
    lang?: string;
}

const MAX_HEADER_LENGTH = 64 * 1024;

function languageTag(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        return Intl.getCanonicalLocales(value.trim())[0];
    } catch {
        return undefined;
    }
}

/** Read a YAML mapping at the very start of a document, including an optional BOM.
 * The UTF-16 offset is relative to the original source, including its line endings. */
export function readMarkdownFrontMatter(source: string): MarkdownFrontMatter | undefined {
    const prefix = source.slice(0, MAX_HEADER_LENGTH);
    const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(prefix);
    if (!opening) return undefined;

    const delimiter = /(?<=\n)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/g;
    delimiter.lastIndex = opening[0].length;
    const closing = delimiter.exec(prefix);
    if (!closing || (!closing[0].endsWith('\n') && delimiter.lastIndex !== source.length)) return undefined;

    let header: unknown;
    try {
        header = load(prefix.slice(opening[0].length, closing.index), { schema: CORE_SCHEMA, maxDepth: 32 });
    } catch {
        return undefined;
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return undefined;

    const fields = header as Record<string, unknown>;
    const title = Object.hasOwn(fields, 'title') && typeof fields.title === 'string'
        ? fields.title.replace(/\s+/g, ' ').trim() || undefined
        : undefined;
    const lang = Object.hasOwn(fields, 'lang') ? languageTag(fields.lang) : undefined;
    return { endOffset: delimiter.lastIndex, title, lang };
}
