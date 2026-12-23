import type { AgentEvent, DesktopBridge, DesktopSessionUsage } from '../../desktop/bridge-contract';
import type { SeminarModel } from '../../desktop/seminar';
import { codexUsage } from './desktop-ai';
import { normalizeSessionUsage } from './desktop-sessions';

export interface ReadOnlyAgentResult {
    messages: string[];
    usage?: DesktopSessionUsage;
    status: 'completed' | 'cancelled' | 'failed';
    error?: string;
}
interface NativeTurn { id?: string; settled: boolean; interruption?: Promise<unknown> }

/** A bounded, ephemeral, project-bound model session reused only within one activity. */
export class DesktopReadOnlyAgentLane {
    private thread?: string;
    private active?: NativeTurn;
    private cancelled = false;
    private readonly prefix: string;

    constructor(private readonly bridge: DesktopBridge, private readonly hiddenThreads: Set<string>,
        private readonly root: string, private readonly model: SeminarModel, private readonly purpose: 'review' | 'seminar') {
        this.prefix = model.runtime === 'agy' ? 'agy/' : '';
    }

    private request(method: string, params: Record<string, unknown>): Promise<any> {
        return this.bridge.request(this.prefix + method, { ...params, reviewProject: this.root });
    }

    private async open(): Promise<string> {
        if (this.thread) return this.thread;
        const native = await this.request('thread/start', { model: this.model.model, ...(this.model.provider ? { modelProvider: this.model.provider } : {}),
            reviewOnly: true, ephemeral: true, ...(this.prefix ? { title: this.purpose === 'seminar' ? 'Math seminar' : 'Lean AI review' }
                : { serviceName: 'math-workspace', ...(this.purpose === 'seminar' ? { analysisPurpose: 'seminar' } : {}) }) });
        const thread = native?.thread?.id;
        if (typeof thread !== 'string') throw new Error('The runtime did not create a conversation.');
        this.thread = thread;
        this.hiddenThreads.add(thread);
        if (!this.prefix && (typeof native.model === 'string' && native.model !== this.model.model
            || typeof native.modelProvider === 'string' && this.model.provider && native.modelProvider !== this.model.provider)) {
            throw new Error('The runtime selected a different model or provider.');
        }
        return thread;
    }

    private interrupt(): void {
        const turn = this.active;
        if (this.thread && turn?.id && !turn.interruption && !turn.settled) {
            turn.interruption = this.request('turn/interrupt', { threadId: this.thread, turnId: turn.id }).catch(() => {});
        }
    }

    cancel(): void { this.cancelled = true; this.interrupt(); }

    async turn(prompt: string, outputSchema: object): Promise<ReadOnlyAgentResult> {
        if (this.active) throw new Error('A read-only model turn is already running.');
        if (this.cancelled) return { messages: [], status: 'cancelled' };
        const thread = await this.open();
        if (this.cancelled) return { messages: [], status: 'cancelled' };
        const active: NativeTurn = this.active = { settled: false };
        const messages = new Map<string, string>();
        let usage: DesktopSessionUsage | undefined;
        let finish: (result: any) => void, fail: (error: Error) => void;
        const completed = new Promise<any>((resolve, reject) => { finish = resolve; fail = reject; });
        // A very fast turn may finish before the turn/start reply arrives.
        void completed.catch(() => {});
        const remember = (item: any) => {
            if (item?.type === 'agentMessage' && typeof item.id === 'string' && typeof item.text === 'string' && item.text) messages.set(item.id, item.text);
        };
        const listener = (event: AgentEvent) => {
            if (event.projectRoot && event.projectRoot !== this.root || (event.runtime || 'codex') !== this.model.runtime) return;
            if (event.kind === 'connection') {
                if (event.state === 'disconnected') fail(new Error(event.message || 'The read-only runtime disconnected.'));
                return;
            }
            const params = event.params;
            if (params?.threadId !== thread || active.settled) return;
            if (event.kind === 'request') { void this.bridge.respond(event.id, undefined, 'This mathematical activity is read-only.').catch(() => {}); return; }
            const turnId = params?.turnId || params?.turn?.id;
            if (active.id && turnId && turnId !== active.id) return;
            if (event.method === 'turn/started') {
                active.id = params.turn?.id;
                if (this.cancelled) this.interrupt();
            } else if (event.method === 'item/started' || event.method === 'item/completed') remember(params.item);
            else if (event.method === 'item/agentMessage/delta' && typeof params.delta === 'string' && typeof params.itemId === 'string') {
                messages.set(params.itemId, (messages.get(params.itemId) || '') + params.delta);
            } else if (event.method === 'thread/tokenUsage/updated' || event.method === 'agy/usage') {
                usage = (event.method === 'agy/usage' ? normalizeSessionUsage(params.usage) : codexUsage(params.tokenUsage)) || usage;
            } else if (event.method === 'turn/completed') {
                active.id ||= params.turn?.id;
                active.settled = true;
                for (const item of params.turn?.items || []) remember(item);
                finish(params.turn);
            }
        };
        const unsubscribe = this.bridge.onAgentEvent(listener);
        const timer = setTimeout(() => { this.interrupt(); fail(new Error('The mathematical model turn timed out.')); }, 300_000);
        try {
            const started = await this.request('turn/start', { threadId: thread, model: this.model.model,
                input: [{ type: 'text', text: prompt, text_elements: [] }],
                ...(!this.prefix ? { ...(this.model.effort ? { effort: this.model.effort } : {}), outputSchema } : {}) });
            active.id ||= started?.turn?.id;
            if (this.cancelled) this.interrupt();
            if (['completed', 'interrupted', 'failed', 'cancelled'].includes(started?.turn?.status)) listener({ kind: 'notification', runtime: this.model.runtime,
                method: 'turn/completed', params: { threadId: thread, turn: started.turn } });
            const turn = await completed;
            return { messages: [...messages.values()], usage,
                status: turn?.status === 'completed' ? 'completed' : this.cancelled || turn?.status === 'interrupted' ? 'cancelled' : 'failed',
                ...(turn?.error?.message ? { error: turn.error.message } : {}) };
        } catch (error) {
            return { messages: [...messages.values()], usage, status: this.cancelled ? 'cancelled' : 'failed', error: error instanceof Error ? error.message : String(error) };
        } finally {
            clearTimeout(timer); unsubscribe();
            if (!active.settled) this.interrupt();
            await active.interruption;
            this.active = undefined;
        }
    }

    async close(): Promise<void> {
        this.cancel();
        const thread = this.thread;
        if (thread) {
            await this.request(this.prefix ? 'thread/discard' : 'thread/unsubscribe', { threadId: thread }).catch(() => {});
            this.thread = undefined;
        }
    }
}
