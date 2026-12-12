import type MarkdownIt from 'markdown-it';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';

export const readerAnchorPrefix = 'reader-fragment-';

const attributeName = /[a-z_:][\w:.-]*/.source;
const attributeValue = /"[^"]*"|'[^']*'|[^\s"'=<>`]+/.source;
const attribute = new RegExp(String.raw`\s+(${attributeName})(?:\s*=\s*(${attributeValue}))?`, 'gi');
const attributes = String.raw`(?:\s+${attributeName}(?:\s*=\s*(?:${attributeValue}))?)*`;
const image = new RegExp(String.raw`<img(${attributes})\s*/?>`, 'iy');
const anchor = new RegExp(String.raw`<a((?:[ \t]+(?:id|name|href|title)[ \t]*=[ \t]*(?:"[^"<>\r\n]*"|'[^'<>\r\n]*'))+)[ \t]*>([^<\r\n]*|\s*${image.source}\s*)</a[ \t]*>`, 'iy');
const readingAnchor = new RegExp(String.raw`<a(${attributes})\s*>([^<\r\n]*|\s*${image.source}\s*)</a\s*>`, 'iy');
const paragraph = new RegExp(String.raw`^<p(${attributes})\s*>([\s\S]*)</p\s*>$`, 'i');
const readingContainer = new RegExp(String.raw`^<(div|center|h[1-6])(${attributes})\s*>([\s\S]*)</\1\s*>$`, 'i');
const containerBoundary = new RegExp(String.raw`^<(div|center)(${attributes})\s*>$|^</(div|center)\s*>$`, 'i');
const inlineTag = new RegExp(String.raw`<(/?)(br|wbr|b|strong|em|i|u|s|del|ins|mark|kbd|sub|sup|small|samp|picture|source)(${attributes})\s*/?>`, 'iy');
const commentStart = '<!--', commentEnd = '-->';

function readAttributes(markdown: MarkdownIt, source: string): Record<string, string> {
    return Object.fromEntries([...source.matchAll(attribute)].map(([, key, value = '']) =>
        [key.toLowerCase(), markdown.utils.unescapeAll(value.replace(/^["']|["']$/g, ''))]));
}

function readImage(markdown: MarkdownIt, source: string): Record<string, string> | null {
    const attrs = readAttributes(markdown, source);
    attrs.src = markdown.normalizeLink(attrs.src?.trim() || '');
    if (attrs.src && !markdown.validateLink(attrs.src)) return null;
    return attrs.src || attrs.srcset ? attrs : null;
}

function pushImage(state: StateInline, attrs: Record<string, string>): void {
    const token = state.push('image', 'img', 0);
    token.attrs = [['alt', '']];
    if (attrs.src) token.attrs.unshift(['src', attrs.src]);
    if (attrs.title) token.attrSet('title', attrs.title);
    if (/^\d+%?$/.test(attrs.width)) token.attrSet('width', attrs.width);
    if (/^\d+$/.test(attrs.height)) token.attrSet('height', attrs.height);
    if (attrs.srcset) token.attrSet('srcset', attrs.srcset);
    if (attrs.sizes) token.attrSet('sizes', attrs.sizes);
    const alt = new state.Token('text', '', 0);
    alt.content = attrs.alt || '';
    token.children = [alt];
}

/** Render supported README HTML with ordinary Markdown tokens and allowlisted attributes. */
export function installReaderMarkdownHtml(markdown: MarkdownIt, readingOnly = false): void {
    if (readingOnly) installReadingHtml(markdown);
    markdown.core.ruler.before('inline', 'reader_markdown_paragraph', state => {
        for (let index = 1; index < state.tokens.length; index++) {
            const token = state.tokens[index], open = state.tokens[index - 1];
            if (token.type !== 'inline' || open.type !== 'paragraph_open' || token.content[0] !== '<') continue;
            const wrapper = paragraph.exec(token.content);
            const container = !wrapper && readingOnly ? readingContainer.exec(token.content) : null;
            if (!wrapper && !container) continue;
            const body = wrapper ? wrapper[2] : container![3];
            if (/<\/?(?:p|div|center|h[1-6])[\s>]/i.test(body)) continue;
            const attributes = readAttributes(markdown, wrapper ? wrapper[1] : container![2]);
            const tag = container?.[1].toLowerCase();
            const align = tag === 'center' ? 'center' : attributes.align?.toLowerCase();
            if (align && /^(left|center|right)$/.test(align)) open.attrSet('align', align);
            if (tag?.startsWith('h')) {
                const close = state.tokens[index + 1];
                open.type = 'heading_open'; open.tag = tag;
                close.type = 'heading_close'; close.tag = tag;
            }
            if (readingOnly && attributes.id && !/\s/.test(attributes.id)) open.attrSet('id', readerAnchorPrefix + attributes.id);
            token.content = body.trim();
        }
    });

    markdown.inline.ruler.before('html_inline', 'reader_markdown_html', (state, silent) => {
        if (state.src[state.pos] !== '<') return false;
        image.lastIndex = state.pos;
        const imageMatch = image.exec(state.src);
        if (imageMatch) {
            if (image.lastIndex > state.posMax) return false;
            const attrs = readImage(markdown, imageMatch[1]);
            if (!attrs) return false;
            if (!silent) pushImage(state, attrs);
            state.pos = image.lastIndex;
            return true;
        }

        const { linkLevel } = state as typeof state & { linkLevel: number };
        if (linkLevel) return false;
        const pattern = readingOnly ? readingAnchor : anchor;
        pattern.lastIndex = state.pos;
        const match = pattern.exec(state.src);
        if (!match || pattern.lastIndex > state.posMax) return false;
        const attrs = readAttributes(markdown, match[1]);
        if (readingOnly && Object.keys(attrs).some(key => !/^(id|name|href|title|target|rel)$/.test(key))) return false;
        const id = attrs.id || attrs.name;
        const href = attrs.href && markdown.normalizeLink(attrs.href);
        if ((!id && !href) || (id && /\s/.test(id)) || (href && !markdown.validateLink(href))) return false;
        const linkedImage = match[3] === undefined ? null : readImage(markdown, match[3]);
        if (match[3] !== undefined && !linkedImage) return false;
        if (!silent) {
            const tag = href ? 'a' : 'span';
            const open = state.push('link_open', tag, 1);
            if (id) open.attrSet('id', readerAnchorPrefix + id);
            if (href) open.attrSet('href', href);
            if (attrs.title) open.attrSet('title', attrs.title);
            if (linkedImage) pushImage(state, linkedImage);
            else if (match[2]) state.push('text', '', 0).content = markdown.utils.unescapeAll(match[2]);
            state.push('link_close', tag, -1);
        }
        state.pos = pattern.lastIndex;
        return true;
    });
}

function installReadingHtml(markdown: MarkdownIt): void {
    markdown.core.ruler.before('inline', 'reading_html_containers', state => {
        const { tokens } = state;
        const starts: { tag: string; index: number; level: number; attributes: string }[] = [];
        const remove = new Set<number>();
        for (let index = 0; index < tokens.length; index++) {
            const token = tokens[index];
            while (starts.length && token.level < starts.at(-1)!.level) starts.pop();
            if (token.type !== 'paragraph_open' || tokens[index + 1]?.type !== 'inline') continue;
            const match = containerBoundary.exec(tokens[index + 1].content);
            if (!match) continue;
            if (match[1]) { starts.push({ tag: match[1].toLowerCase(), index, level: token.level, attributes: match[2] }); continue; }
            const start = starts.at(-1);
            if (!start || start.level !== token.level || start.tag !== match[3].toLowerCase()) continue;
            starts.pop();
            const open = tokens[start.index], close = tokens[index + 2];
            open.type = 'reader_container_open'; open.tag = 'div';
            close.type = 'reader_container_close'; close.tag = 'div';
            open.hidden = close.hidden = false;
            open.map = null;
            const attrs = readAttributes(markdown, start.attributes);
            const align = start.tag === 'center' ? 'center' : attrs.align?.toLowerCase();
            if (align && /^(left|center|right)$/.test(align)) open.attrSet('align', align);
            if (attrs.id && !/\s/.test(attrs.id)) open.attrSet('id', readerAnchorPrefix + attrs.id);
            remove.add(start.index + 1); remove.add(start.index + 2);
            remove.add(index); remove.add(index + 1);
        }
        if (remove.size) state.tokens = tokens.filter((_token, index) => !remove.has(index));
    });

    markdown.block.ruler.before('html_block', 'reading_html_comment', (state, start, end, silent) => {
        const position = state.bMarks[start] + state.tShift[start];
        if (state.sCount[start] - state.blkIndent >= 4 || !state.src.startsWith(commentStart, position)) return false;
        const close = state.src.indexOf(commentEnd, position + commentStart.length);
        if (close < 0) return false;
        const after = close + commentEnd.length;
        let line = start;
        while (line < end && state.eMarks[line] < after) {
            line++;
            if (line < end && !state.isEmpty(line) && state.sCount[line] < state.blkIndent) return false;
        }
        if (line >= end || /\S/.test(state.src.slice(after, state.eMarks[line]))) return false;
        if (!silent) state.line = line + 1;
        return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

    markdown.inline.ruler.before('html_inline', 'reading_inline_html', (state, silent) => {
        if (state.src[state.pos] !== '<') return false;
        if (state.src.startsWith(commentStart, state.pos)) {
            const close = state.src.indexOf(commentEnd, state.pos + commentStart.length);
            if (close < 0 || close + commentEnd.length > state.posMax) return false;
            state.pos = close + commentEnd.length;
            return true;
        }
        inlineTag.lastIndex = state.pos;
        const match = inlineTag.exec(state.src);
        if (!match || inlineTag.lastIndex > state.posMax) return false;
        const tag = match[2].toLowerCase();
        const isVoid = tag === 'br' || tag === 'wbr' || tag === 'source';
        if (match[1] && isVoid) return false;
        const attrs = tag === 'source' ? readAttributes(markdown, match[3]) : null;
        if (attrs && !attrs.srcset) return false;
        if (!silent) {
            const token = state.push(attrs ? 'reader_image_source' : 'reader_inline_html', tag, 0);
            // HTML formatting is independent of Markdown delimiter nesting.
            if (!isVoid) token.nesting = match[1] ? -1 : 1;
            if (attrs) {
                token.attrSet('srcset', attrs.srcset);
                if (attrs.sizes) token.attrSet('sizes', attrs.sizes);
                if (attrs.media) token.attrSet('media', attrs.media);
                if (/^image\/[\w.+-]+$/i.test(attrs.type)) token.attrSet('type', attrs.type);
            }
        }
        state.pos = inlineTag.lastIndex;
        return true;
    });
}
