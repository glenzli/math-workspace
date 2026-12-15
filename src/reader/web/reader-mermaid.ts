import { readerFigureDocument } from './reader-figures';
import { isReaderApp } from './reader-host';
import type { ReaderLanguage, ReaderPreferences, ReaderTheme } from './reader-preferences';
import { readerFetch } from './reader-route';
import { readerAttribute, readerText } from './reader-ui-labels';

const frameRoute = '/api/mermaid-frame';
const messageType = 'math-workspace-mermaid';
const timeoutMs = 10_000;
let frameDocument: Promise<string> | undefined;

interface DiagramBlock {
    sourceBlock: HTMLPreElement;
    source: string;
    image?: HTMLImageElement;
    error?: HTMLElement;
}

function loadFrameDocument(): Promise<string> {
    frameDocument ||= readerFetch(frameRoute + '?format=gzip').then(async response => {
        if (!response.ok || !response.body) throw new Error('The Mermaid renderer is unavailable.');
        // The MCP bridge carries the compressed bytes so its base64 payload stays small.
        const decoded = response.body.pipeThrough(new DecompressionStream('gzip'));
        return readerFigureDocument(await new Response(decoded).text(), response.headers.get('content-security-policy'));
    }).catch(error => { frameDocument = undefined; throw error; });
    return frameDocument;
}

function showError(diagram: DiagramBlock, language: () => ReaderLanguage): void {
    if (diagram.image || diagram.error) return;
    const error = document.createElement('p');
    error.className = 'reader-mermaid-error';
    error.setAttribute('role', 'status');
    readerText(error, () => language() === 'zh' ? '无法渲染 Mermaid 图。下方显示图表源码。' : 'Could not render the Mermaid diagram. The source is shown below.');
    diagram.sourceBlock.before(error);
    diagram.error = error;
}

/** Render out of origin and display the returned SVG in image mode. */
function renderMermaid(diagrams: DiagramBlock[], theme: ReaderTheme, language: () => ReaderLanguage, onLayout: () => void): () => void {
    const frame = document.createElement('iframe');
    frame.className = 'reader-mermaid-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.referrerPolicy = 'no-referrer';
    let index = -1, stopped = false, timer = 0;
    let frameUrl: string | undefined;

    const stop = () => {
        stopped = true;
        window.clearTimeout(timer);
        window.removeEventListener('message', receive);
        frame.remove();
        if (frameUrl) { URL.revokeObjectURL(frameUrl); frameUrl = undefined; }
    };
    const failRemaining = () => {
        if (stopped) return;
        diagrams.slice(Math.max(0, index)).forEach(diagram => showError(diagram, language));
        stop();
        onLayout();
    };
    const next = () => {
        window.clearTimeout(timer);
        const diagram = diagrams[++index];
        if (!diagram) { stop(); return; }
        timer = window.setTimeout(failRemaining, timeoutMs);
        frame.contentWindow?.postMessage({ type: messageType, event: 'render', index, source: diagram.source }, '*');
    };
    async function receive(event: MessageEvent): Promise<void> {
        const data = event.data;
        if (stopped || event.source !== frame.contentWindow || event.origin !== 'null' || data?.type !== messageType) return;
        if (index === -1 && data.event === 'ready') { next(); return; }
        const diagram = diagrams[index];
        if (!diagram || data.event !== 'result' || data.index !== index) return;
        try {
            if (typeof data.svg !== 'string' || !data.svg.startsWith('<svg') || data.svg.length > 2_000_000) throw new Error('No Mermaid SVG.');
            const image = document.createElement('img');
            const description = typeof data.description === 'string' ? data.description : '';
            readerAttribute(image, 'alt', () => description || (language() === 'zh' ? 'Mermaid 图' : 'Mermaid diagram'));
            if (Number.isFinite(data.width) && data.width > 0) image.width = Math.min(4096, Math.ceil(data.width));
            image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data.svg);
            await image.decode();
            if (stopped) return;
            (diagram.image || diagram.sourceBlock).before(image);
            diagram.image?.remove();
            diagram.error?.remove();
            diagram.error = undefined;
            diagram.image = image;
            diagram.sourceBlock.hidden = true;
        } catch {
            if (!stopped) showError(diagram, language);
        }
        if (!stopped) { onLayout(); next(); }
    }

    window.addEventListener('message', receive);
    timer = window.setTimeout(failRemaining, timeoutMs);
    if (isReaderApp()) {
        void loadFrameDocument().then(html => {
            if (stopped) return;
            frameUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
            frame.src = frameUrl + '#' + theme;
            document.body.append(frame);
        }).catch(failRemaining);
    } else {
        frame.src = frameRoute + '#' + theme;
        document.body.append(frame);
    }
    return stop;
}

export function mountReaderMermaid(container: HTMLElement, preferences: Pick<ReaderPreferences, 'snapshot' | 'subscribe'>, onLayout = () => {}): () => void {
    const diagrams: DiagramBlock[] = [];
    for (const element of container.querySelectorAll<HTMLElement>('.reader-mermaid')) {
        const sourceBlock = element.querySelector('pre');
        const code = sourceBlock?.querySelector('code');
        if (sourceBlock && code) diagrams.push({ sourceBlock, source: code.textContent || '' });
    }
    if (!diagrams.length) return () => {};
    const language = () => preferences.snapshot().language;
    let theme = preferences.snapshot().theme;
    let stop = renderMermaid(diagrams, theme, language, onLayout);
    const unsubscribe = preferences.subscribe(snapshot => {
        if (snapshot.theme === theme) return;
        theme = snapshot.theme;
        stop();
        stop = renderMermaid(diagrams, theme, language, onLayout);
    });
    return () => { unsubscribe(); stop(); diagrams.length = 0; };
}
