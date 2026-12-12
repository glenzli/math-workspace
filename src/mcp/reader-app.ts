import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { resolveReaderTarget } from '../reader/open-target';
import { isReadingMarkdownPath, readingMarkdownExtensions } from '../reader/reading-formats';
import { ReaderAppGateway } from './reader-app-gateway';
import { readerAppHtml } from './reader-app-html';
import { readCodexThreadDirectory } from '../codex/thread-context';

const { fileURLToPath } = require('node:url');

const RESOURCE_URI = 'ui://math-workspace/reader-v2.html';

/** Register the two host entrypoints and app-only view lifecycle on one Reader resource. */
export function registerReaderApp(server: McpServer, defaultRoot?: string): ReaderAppGateway {
    const gateway = new ReaderAppGateway(defaultRoot);
    const openRequest = z.object({ session: z.string().uuid(), sequence: z.number().int().positive(), issuedAt: z.number().finite().nonnegative().optional() }).optional();
    server.registerResource('math-workspace-reader', RESOURCE_URI, {
        title: 'Math Workspace', mimeType: 'text/html;profile=mcp-app',
        description: 'The local Math Workspace Reader, shared by sidebar and conversation entrypoints.'
    }, async () => {
        return { contents: [{
            uri: RESOURCE_URI, mimeType: 'text/html;profile=mcp-app', text: await readerAppHtml(),
            _meta: {
                ui: {
                    csp: { frameDomains: ['blob:'], connectDomains: [], resourceDomains: ['data:', 'blob:', 'https://raw.githubusercontent.com', 'https://img.shields.io'] },
                    prefersBorder: false
                },
                'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
                'openai/widgetPrefersBorder': false
            }
        }] };
    });
    const projectRoot = z.string().optional().describe('Explicit local Markdown file or folder. Otherwise use the current conversation directory or host workspace; without context, show the local chooser.');
    const currentProject = async (metadata?: unknown, signal?: unknown): Promise<string | undefined> => {
        const thread = await readCodexThreadDirectory(metadata, { signal });
        // An identified but unavailable thread must not open some other root.
        if (thread.present) return thread.directory;
        if (!server.server.getClientCapabilities()?.roots) return defaultRoot;
        try {
            const { roots } = await server.server.listRoots(undefined, { timeout: 3000 });
            // Multiple roots do not identify which project the user is opening.
            return roots.length === 1 ? fileURLToPath(roots[0].uri) : undefined;
        } catch {
            return undefined;
        }
    };
    const pagePath = z.string().optional().describe('Project-relative Markdown page.');
    // Codex supplies the selected file's local path separately from its opaque resource URI.
    // Never infer a filesystem path from a resource URI or fall back to another project.
    server.registerTool('open_file', {
        title: 'Math Workspace',
        description: 'Read the explicitly selected local Markdown file in the native side panel.',
        inputSchema: { file: z.object({ name: z.string().max(4096), resourceUri: z.string().max(8192) }) },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ui: { resourceUri: RESOURCE_URI }, 'openai/ui': { entrypoints: [{ type: 'file', extensions: readingMarkdownExtensions }] } }
    }, async (_input, extra) => {
        const request = gateway.issueOpenRequest();
        try {
            const context = extra._meta?.['openai/resource'];
            const selected = context && typeof context === 'object' && !Array.isArray(context)
                ? (context as Record<string, unknown>).path : undefined;
            if (typeof selected !== 'string' || !path.isAbsolute(selected) || !isReadingMarkdownPath(selected)) {
                throw new Error('Choose a local Markdown file through the host file menu.');
            }
            const target = await resolveReaderTarget(selected);
            if (!target.pagePath) throw new Error('The selected Markdown file is unavailable.');
            return { content: [{ type: 'text' as const, text: 'Math Workspace Reader is ready.' }],
                structuredContent: { ready: true },
                _meta: { reader: { launcher: false, projectRoot: target.rootPath, pagePath: target.pagePath }, readerOpenRequest: request } };
        } catch (error) {
            return { isError: true, _meta: { readerOpenRequest: request }, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
        }
    });
    for (const entrypoint of ['global', 'thread'] as const) {
        server.registerTool(entrypoint === 'global' ? 'open_workspace' : 'open_reader', {
            title: 'Math Workspace',
            description: entrypoint === 'global'
                ? 'Open the current local project or Markdown folder. Files outside the project page list use reading mode.'
                : 'Read the current conversation directory beside this conversation. An explicitly selected file or project overrides that directory; missing context opens the chooser.',
            inputSchema: { projectRoot, pagePath },
            annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
            _meta: {
                ui: { resourceUri: RESOURCE_URI },
                'openai/ui': { entrypoints: [{ type: entrypoint }] }
            }
        }, async (input, extra) => {
            const request = gateway.issueOpenRequest();
            try {
                let requested = input.projectRoot || await currentProject(extra._meta, extra.signal);
                if (requested && !path.isAbsolute(requested)) {
                    const base = await currentProject(extra._meta, extra.signal);
                    if (!base) throw new Error('Choose an absolute local file or folder, or open from a conversation with a local directory.');
                    requested = path.resolve(base, requested);
                }
                const target = requested ? await resolveReaderTarget(requested, false, input.pagePath) : undefined;
                const root = target?.rootPath;
                const reader = { launcher: !root,
                    ...(root ? { projectRoot: root } : {}), ...(target?.pagePath ? { pagePath: target.pagePath } : {}) };
                return {
                    content: [{ type: 'text' as const, text: 'Math Workspace Reader is ready.' }],
                    structuredContent: { ready: true }, _meta: { reader, readerOpenRequest: request }
                };
            } catch (error) {
                return { isError: true, _meta: { readerOpenRequest: request }, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
            }
        });
    }
    server.registerTool('reader_view', {
        title: 'Open a Reader view',
        description: 'Create or resume this MCP App instance’s independent local Reader.',
        inputSchema: { viewKey: z.string().regex(/^[a-f0-9]{32}$/), projectRoot, pagePath, scrollTop: z.number().nonnegative().optional(), launcher: z.boolean().optional(),
            openRequest, resume: z.boolean().optional(), failed: z.boolean().optional(), restoredPage: z.boolean().optional() },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ui: { visibility: ['app'] } }
    }, async ({ viewKey, projectRoot, pagePath, launcher, openRequest, resume, failed, restoredPage }) => {
        try {
            return { content: [], structuredContent: await gateway.open(viewKey, projectRoot, launcher, pagePath,
                openRequest ? { session: openRequest.session!, sequence: openRequest.sequence!, issuedAt: openRequest.issuedAt } : undefined, resume, failed, restoredPage) };
        } catch (error) {
            return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
        }
    });
    server.registerTool('reader_request', {
        title: 'Read or update this Reader view',
        description: 'Use the existing protected Reader API within this app instance.',
        inputSchema: { viewKey: z.string().regex(/^[a-f0-9]{32}$/), route: z.string().max(8192),
            method: z.enum(['GET', 'POST', 'DELETE']).default('GET'), headers: z.record(z.string()).optional(),
            body: z.string().max(2 * 1024 * 1024).optional() },
        annotations: { destructiveHint: false, openWorldHint: false },
        _meta: { ui: { visibility: ['app'] } }
    }, async ({ viewKey, route, method, headers, body }) => {
        try { return { content: [], structuredContent: await gateway.request(viewKey, route, method, headers, body) }; }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
    });
    server.registerTool('reader_updates', {
        title: 'Watch this Reader view', description: 'Receive local file updates and source navigation for this app instance.',
        inputSchema: { viewKey: z.string().regex(/^[a-f0-9]{32}$/), cursor: z.number().int().nonnegative(),
            waitMs: z.number().int().min(0).max(15000).default(15000) },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ui: { visibility: ['app'] } }
    }, async ({ viewKey, cursor, waitMs }) => {
        try { return { content: [], structuredContent: await gateway.updates(viewKey, cursor, waitMs) }; }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
    });
    server.registerTool('close_reader_view', {
        title: 'Close a Reader view', description: 'Release this MCP App instance’s local Reader.',
        inputSchema: { viewKey: z.string().regex(/^[a-f0-9]{32}$/) },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        _meta: { ui: { visibility: ['app'] } }
    }, async ({ viewKey }) => {
        await gateway.closeView(viewKey);
        return { content: [], structuredContent: { closed: true } };
    });
    return gateway;
}
