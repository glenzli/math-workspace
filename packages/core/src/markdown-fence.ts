/** Track fenced Markdown without treating shorter or different fences as a close. */
export class MarkdownFence {
    private delimiter?: string;
    private listIndent?: number;

    /** True for the opening/closing delimiter and every line inside the block. */
    consume(line: string): boolean {
        const indent = columns(line.match(/^[ \t]*/)?.[0] || '');
        if (this.delimiter && this.listIndent !== undefined && line.trim() && indent < this.listIndent) {
            this.delimiter = undefined;
            this.listIndent = undefined;
        }
        // A fence may start on a list item; its body/closing fence is indented.
        // List-looking text inside an open fence is literal, never a closing fence.
        const list = !this.delimiter ? line.match(/^( {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)+)(`{3,}|~{3,})(.*)$/) : null;
        const match = line.match(this.listIndent !== undefined ? /^[ \t]*(`{3,}|~{3,})(.*)$/ : /^ {0,3}(`{3,}|~{3,})(.*)$/)
            || (list ? [list[0], list[2], list[3]] : null);
        if (this.delimiter) {
            if (match && match[1][0] === this.delimiter[0]
                && match[1].length >= this.delimiter.length && !match[2].trim()) {
                this.delimiter = undefined;
                this.listIndent = undefined;
            }
            return true;
        }
        if (!match || (match[1][0] === '`' && match[2].includes('`'))) return false;
        this.delimiter = match[1];
        this.listIndent = list ? columns(list[1]) : undefined;
        return true;
    }
}

/** Ignore code while retaining source offsets and line numbers for references. */
export function maskFencedMarkdown(content: string): string {
    const fence = new MarkdownFence();
    return content.split('\n').map(line => fence.consume(line) ? line.replace(/[^\r\n]/g, ' ') : line).join('\n');
}

function columns(text: string): number {
    let width = 0;
    for (const char of text) width += char === '\t' ? 4 - width % 4 : 1;
    return width;
}
