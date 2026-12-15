// This script runs after the locally bundled Mermaid in the opaque renderer frame.
const renderer = (globalThis as unknown as { mermaid: {
    initialize(config: Record<string, unknown>): void;
    render(id: string, source: string): Promise<{ svg: string }>;
} }).mermaid;
const messageType = 'math-workspace-mermaid';

addEventListener('message', async (event: MessageEvent) => {
    const request = event.data;
    if (event.source !== parent || request?.type !== messageType || request.event !== 'render'
        || !Number.isSafeInteger(request.index) || typeof request.source !== 'string') return;
    const reply = { type: messageType, event: 'result', index: request.index };
    try {
        if (request.source.length > 50_000) throw new Error('Mermaid diagram exceeds the source limit.');
        const { svg } = await renderer.render(`reader-diagram-${request.index}`, request.source);
        if (svg.length > 2_000_000) throw new Error('Mermaid diagram exceeds the image limit.');
        const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
        if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Invalid Mermaid SVG.');
        const description = ['title', 'desc'].map(tag => root.querySelector(`:scope > ${tag}`)?.textContent?.trim()).filter(Boolean).join('. ');
        const width = Number(root.getAttribute('viewBox')?.trim().split(/[\s,]+/)[2]);
        parent.postMessage({ ...reply, svg, description, width }, '*');
    } catch {
        parent.postMessage(reply, '*');
    }
});

const dark = location.hash === '#dark';
// Flowchart math uses HTML labels. The Reader displays the result only as a static image.
renderer.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
    theme: dark ? 'dark' : 'default', htmlLabels: true,
    secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'maxTextSize', 'maxEdges'] });
parent.postMessage({ type: messageType, event: 'ready' }, '*');
