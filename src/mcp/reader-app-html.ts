import * as fs from 'node:fs/promises';
import * as path from 'node:path';
const { gzipSync } = require('node:zlib');

/** Inline the built Reader, so the host never needs to frame or fetch a loopback URL. */
export async function readerAppHtml(): Promise<string> {
    const root = path.resolve(__dirname, '../reader');
    let html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
    html = html.replace('<html', '<html data-math-workspace-app');
    const stylesheet = html.match(/<link[^>]+href="([^"]+\.css)"[^>]*>/);
    const script = html.match(/<script[^>]+src="([^"]+\.js)"[^>]*><\/script>/);
    if (!stylesheet || !script) throw new Error('Build the Math Workspace Reader before opening the plugin.');
    let css = await fs.readFile(path.join(root, stylesheet[1]), 'utf8');
    // The embedded font data declares its format, so omit format hints and fallback sources.
    css = css.replace(/src:(url\([^)]+\))\s*format\(["']?woff2["']?\)(?:,\s*url\([^)]+\)\s*format\([^)]+\))*/g, 'src:$1');
    const fonts = [...new Set([...css.matchAll(/url\(([^)]+\.woff2)\)/g)].map(match => match[1]))];
    for (const font of fonts) {
        const bytes = await fs.readFile(path.join(root, 'assets', font.replace(/^["']|["']$/g, '')));
        css = css.split('url(' + font + ')').join('url(data:font/woff2;base64,' + bytes.toString('base64') + ')');
    }
    const javascript = await fs.readFile(path.join(root, script[1]), 'utf8');
    const stylesheetData = gzipSync(css).toString('base64');
    // Decode the stylesheet before mounting the app, including its local formula fonts.
    const stylesheetLoader = `{
        const bytes = Uint8Array.from(atob("${stylesheetData}"), value => value.charCodeAt(0));
        const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        document.getElementById("reader-embedded-style").textContent = await new Response(decoded).text();
    }\n`;
    return html.replace(stylesheet[0], '<style id="reader-embedded-style"></style>')
        .replace(script[0], () => '<script type="module">' + stylesheetLoader + javascript.replace(/<\/script/gi, '<\\/script') + '</script>');
}
