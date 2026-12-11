import type MarkdownIt from 'markdown-it';

export const readerAnchorPrefix = 'reader-fragment-';

const anchor = /<a((?:[ \t]+(?:id|name|href|title)[ \t]*=[ \t]*(?:"[^"<>\r\n]*"|'[^'<>\r\n]*'))+)[ \t]*>([^<\r\n]*)<\/a[ \t]*>/iy;
const attribute = /(id|name|href|title)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)')/gi;

/** Recognize simple HTML anchors while leaving general HTML escaped. */
export function installReaderMarkdownAnchors(markdown: MarkdownIt): void {
    markdown.inline.ruler.before('html_inline', 'reader_markdown_anchor', (state, silent) => {
        const { linkLevel } = state as typeof state & { linkLevel: number };
        if (state.src[state.pos] !== '<' || linkLevel) return false;
        anchor.lastIndex = state.pos;
        const match = anchor.exec(state.src);
        if (!match || anchor.lastIndex > state.posMax) return false;
        const end = anchor.lastIndex;
        const attrs = Object.fromEntries([...match[1].matchAll(attribute)].map(([, key, double, single]) =>
            [key.toLowerCase(), markdown.utils.unescapeAll(double ?? single)]));
        const id = attrs.id || attrs.name;
        const href = attrs.href && markdown.normalizeLink(attrs.href);
        if ((!id && !href) || (id && /\s/.test(id)) || (href && !markdown.validateLink(href))) return false;
        if (!silent) {
            const tag = href ? 'a' : 'span';
            const open = state.push('link_open', tag, 1);
            if (id) open.attrSet('id', readerAnchorPrefix + id);
            if (href) open.attrSet('href', href);
            if (attrs.title) open.attrSet('title', attrs.title);
            if (match[2]) state.push('text', '', 0).content = markdown.utils.unescapeAll(match[2]);
            state.push('link_close', tag, -1);
        }
        state.pos = end;
        return true;
    });
}
