type Panel = typeof import('./manuscript-relations-panel');
let panel: Promise<Panel> | undefined;

export function loadManuscriptRelationsPanel(request: () => Promise<Response>): Promise<Panel> {
    panel ||= (async () => {
        const response = await request();
        if (!response.ok) throw new Error('The manuscript panel is unavailable.');
        const bytes = await response.arrayBuffer();
        if (!bytes.byteLength || bytes.byteLength > 128 * 1024) throw new Error('Invalid manuscript panel.');
        const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
        try {
            const module = await import(/* @vite-ignore */ url) as Panel;
            if (typeof module.mountManuscriptRelations !== 'function') throw new Error('Incompatible manuscript panel.');
            return module;
        } finally { URL.revokeObjectURL(url); }
    })().catch(error => { panel = undefined; throw error; });
    return panel;
}
