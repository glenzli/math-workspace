import type { AgentEvent, DesktopBridge } from '../../desktop/bridge-contract';

type TauriSurface = Window & {
    __MATH_WORKSPACE_DESKTOP__?: string;
    __TAURI__?: {
        core: { invoke<T = any>(command: string, args?: Record<string, unknown>): Promise<T> };
        event: { listen<T>(event: string, listener: (event: { payload: T }) => void): Promise<() => void> };
    };
    mathWorkspaceDesktop?: DesktopBridge;
};

export function desktopBridge(): DesktopBridge | undefined {
    const surface = window as TauriSurface;
    if (surface.mathWorkspaceDesktop) return surface.mathWorkspaceDesktop;
    const tauri = surface.__TAURI__, platform = surface.__MATH_WORKSPACE_DESKTOP__;
    if (!tauri || !platform) return undefined;
    let listening: Promise<unknown> = Promise.resolve();
    const invoke = <T = any>(command: string, args?: Record<string, unknown>): Promise<T> => listening.then(() => tauri.core.invoke<T>(command, args));
    surface.mathWorkspaceDesktop = {
        platform,
        request: (method, params) => invoke('agent_request', { method, params }),
        respond: (id, result, error) => invoke('agent_respond', { id, result, error }),
        onAgentEvent(listener) {
            const subscription = tauri.event.listen<AgentEvent>('math-workspace:agent-event', event => listener(event.payload));
            listening = subscription;
            return () => { void subscription.then(unlisten => unlisten()).catch(() => {}); };
        },
        onWindowCloseBlocked(listener) {
            const subscription = tauri.event.listen('math-workspace:window-close-blocked', listener);
            return () => { void subscription.then(unlisten => unlisten()).catch(() => {}); };
        },
        pendingRequests: () => invoke('agent_pending'),
        beginProjectChange: () => invoke('project_change_begin'),
        endProjectChange: () => invoke('project_change_end'),
        newProjectWindow: () => invoke('new_project_window'),
        loadLayout: () => invoke('layout_read'),
        saveLayout: layout => invoke('layout_write', { layout }),
        openExternal: url => invoke('open_external', { url })
    };
    return surface.mathWorkspaceDesktop;
}
