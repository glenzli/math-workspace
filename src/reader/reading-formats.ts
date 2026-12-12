export const readingMarkdownExtensions = ['.md', '.markdown', '.mdown', '.mkd'];

export function isReadingMarkdownPath(path: string): boolean {
    const name = path.split(/[\\/]/).at(-1)!.toLowerCase();
    return readingMarkdownExtensions.some(extension => name.length > extension.length && name.endsWith(extension));
}
