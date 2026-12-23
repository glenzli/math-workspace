import type { DesktopBridge, DesktopSessionUsage } from '../../desktop/bridge-contract';
import type { AiReviewDetail, AiReviewMode, AiReviewModel, AiReviewPreparation, AiReviewPrepared } from '../../lean/lean-ai-review';
import type { ReviewJob } from '../../lean/lean-review';
import { DesktopLeanReviewTurn, leanReviewPrompt, reviewBatchFits } from './desktop-lean-review-turn';
import { readerFetch } from './reader-route';

export interface LeanReviewContext {
    root: string;
    projectId: string;
    token: string;
    language: 'zh' | 'en';
}

export interface LeanAiJobProgress {
    total: number;
    completed: number;
    skipped: number;
    failed: number;
    cancelled: number;
    stage: 'preparing' | 'evidence' | 'reviewing' | 'saving' | 'done';
    activeIds: string[];
    error?: string;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const running = (job: ReviewJob) => job.status === 'queued' || job.status === 'running';

export async function leanAiRequest<T>(context: LeanReviewContext, route: string, body?: object, signal?: AbortSignal): Promise<T> {
    const headers = { 'x-math-workspace-token': context.token, 'x-math-workspace-project': context.projectId };
    const response = await readerFetch(route, { cache: 'no-store', signal, ...(body ? { method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers }) });
    if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status });
    return response.json() as Promise<T>;
}

export class DesktopLeanReviewJob {
    readonly progress: LeanAiJobProgress;
    private stop = false;
    private activeTurn?: DesktopLeanReviewTurn;
    private evidenceJob?: string;
    private readonly id = crypto.randomUUID();

    constructor(private readonly bridge: DesktopBridge, private readonly hiddenThreads: Set<string>, private readonly context: LeanReviewContext,
        private readonly model: AiReviewModel, private readonly mode: AiReviewMode, private readonly ids: string[],
        private readonly changed: () => void, private readonly saved: (detail: AiReviewDetail) => void) {
        this.progress = { total: ids.length, completed: 0, skipped: 0, failed: 0, cancelled: 0, stage: 'preparing', activeIds: [] };
    }

    get cancelling(): boolean { return this.stop; }

    cancel(): void {
        this.stop = true; this.activeTurn?.cancel(); this.changed();
        if (this.evidenceJob) void this.request('/api/lean-review/action', { action: 'cancel', jobId: this.evidenceJob }).catch(() => {});
    }

    private request<T>(route: string, body?: object): Promise<T> { return leanAiRequest<T>(this.context, route, body); }

    private stage(stage: LeanAiJobProgress['stage'], ids: string[]): void {
        this.progress.stage = stage; this.progress.activeIds = ids; this.changed();
    }

    private async refresh(id: string): Promise<void> {
        this.stage('evidence', [id]);
        // A human refresh may already be running; give it a chance to finish.
        let job: ReviewJob | undefined;
        for (let attempt = 0; !this.stop; attempt++) {
            try { ({ job } = await this.request<{ job: ReviewJob }>('/api/lean-review/action', { action: 'refresh', id })); break; }
            catch (error) {
                if ((error as any)?.status !== 409 || !errorText(error).includes('Another Lean evidence job') || attempt >= 180) throw error;
                await wait(600);
            }
        }
        if (!job) return;
        this.evidenceJob = job.id;
        try {
            while (running(job)) {
                if (this.stop) await this.request('/api/lean-review/action', { action: 'cancel', jobId: job.id });
                await wait(500);
                ({ job } = await this.request<{ job: ReviewJob }>('/api/lean-review/job?jobId=' + encodeURIComponent(job.id)));
            }
        } finally { this.evidenceJob = undefined; }
    }

    private async prepare(id: string): Promise<AiReviewPreparation | undefined> {
        const body = { id, model: this.model, mode: this.mode };
        this.stage('preparing', [id]);
        let input = await this.request<AiReviewPreparation>('/api/lean-ai-review/prepare', body);
        if (input.status === 'needs-evidence' && !this.stop) {
            await this.refresh(id);
            if (this.stop) return undefined;
            input = await this.request<AiReviewPreparation>('/api/lean-ai-review/prepare', { ...body, afterRefresh: true });
        }
        return input;
    }

    private async finish(input: AiReviewPrepared, status: 'completed' | 'failed' | 'cancelled',
        batchId: string, batchSize: number, checks?: unknown, usage?: DesktopSessionUsage, error?: string): Promise<void> {
        const body = { id: input.id, runId: input.runId, status, batchId, batchSize, checks, usage, error };
        try {
            let detail: AiReviewDetail;
            try { detail = await this.request<AiReviewDetail>('/api/lean-ai-review/finish', body); }
            catch (first) {
                if ((first as any)?.status === 400) throw first;
                await wait(300);
                detail = await this.request<AiReviewDetail>('/api/lean-ai-review/finish', body);
            }
            this.saved(detail);
            this.progress[status]++;
        } catch (failure) {
            if (status === 'completed') {
                await this.finish(input, 'failed', batchId, batchSize, undefined, usage, errorText(failure));
                return;
            }
            this.progress.failed++;
            this.progress.error = errorText(failure);
        }
        if (status === 'failed') this.progress.error = error || this.progress.error;
        this.changed();
    }

    private async batch(inputs: AiReviewPrepared[]): Promise<void> {
        if (!inputs.length) return;
        const batchId = crypto.randomUUID(), batchSize = inputs.length;
        let results: Awaited<ReturnType<DesktopLeanReviewTurn['run']>> | undefined;
        let failure = '';
        if (!this.stop) {
            this.stage('reviewing', inputs.map(input => input.id));
            this.activeTurn = new DesktopLeanReviewTurn(this.bridge, this.hiddenThreads, this.context.root, this.model);
            try { results = await this.activeTurn.run(leanReviewPrompt(inputs, this.context.language)); }
            catch (error) { failure = errorText(error); }
            finally { this.activeTurn = undefined; }
        }
        this.stage('saving', inputs.map(input => input.id));
        // Persist completed turns even if the user cancels the remainder of the queue.
        for (const input of inputs) {
            const row = results?.reviews.find(item => item.id === input.id);
            if (row) await this.finish(input, 'completed', batchId, batchSize, row.checks, results?.usage);
            else await this.finish(input, this.stop ? 'cancelled' : 'failed', batchId, batchSize, undefined, results?.usage,
                failure || (this.stop ? undefined : 'The review response omitted this object.'));
        }
    }

    async run(): Promise<void> {
        let claimed = false, inputs: AiReviewPrepared[] = [];
        try {
            await this.bridge.request('review/claim', { id: this.id, reviewProject: this.context.root }); claimed = true;
            for (const id of this.ids) {
                if (this.stop) break;
                let input: AiReviewPreparation | undefined;
                try { input = await this.prepare(id); }
                catch (error) { this.progress.failed++; this.progress.error = errorText(error); this.changed(); continue; }
                if (!input) break;
                if (input.status !== 'ready') { this.progress.skipped++; this.changed(); continue; }
                if (!reviewBatchFits([...inputs, input], this.context.language)) {
                    await this.batch(inputs); inputs = [];
                }
                if (!reviewBatchFits([input], this.context.language)) {
                    await this.finish(input, 'failed', crypto.randomUUID(), 1, undefined, undefined, 'Review input exceeds the batch budget.');
                } else inputs.push(input);
                if (inputs.length === 3 || this.stop) { await this.batch(inputs); inputs = []; }
            }
            await this.batch(inputs); inputs = [];
        } catch (error) {
            this.progress.error = errorText(error);
            this.stop = true;
            await this.batch(inputs);
        } finally {
            if (claimed) await this.bridge.request('review/release', { id: this.id, reviewProject: this.context.root }).catch(error => { this.progress.error = errorText(error); });
            const remaining = this.progress.total - this.progress.completed - this.progress.skipped - this.progress.failed - this.progress.cancelled;
            if (remaining > 0) this.progress[this.stop && claimed ? 'cancelled' : 'failed'] += remaining;
            this.stage('done', []);
        }
    }
}
