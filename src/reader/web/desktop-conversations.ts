import type { DesktopBridge } from '../../desktop/bridge-contract';
import type { ConversationExchange, ConversationLane, ConversationSummary, LogicalConversation } from '../../desktop/conversation';

/** Project-scoped logical conversations. Temporary discussions use the same
 * model entirely in memory and never write the shared transcript. */
export class DesktopConversations {
    readonly summaries = new Map<string, ConversationSummary>();
    private readonly records = new Map<string, LogicalConversation>();
    private readonly claims = new Set<string>();
    private generation = 0;

    constructor(private readonly bridge: DesktopBridge, readonly temporary: boolean) {}

    reset(): void { this.generation++; this.summaries.clear(); this.records.clear(); this.claims.clear(); }

    anchor(id: string): string {
        return [...this.summaries.values()].find(record => record.lanes.some(lane => lane.id === id))?.id || id;
    }

    record(id: string | undefined): LogicalConversation | undefined { return id ? this.records.get(id) : undefined; }

    async refresh(): Promise<void> {
        if (this.temporary) return;
        const generation = this.generation;
        const records = await this.bridge.request('conversation/list');
        if (generation !== this.generation) return;
        for (const record of records as ConversationSummary[]) {
            this.summaries.set(record.id, record);
            const known = this.records.get(record.id);
            if (known && JSON.stringify(known.lanes) !== JSON.stringify(record.lanes)) this.records.delete(record.id);
        }
    }

    private remember(record: LogicalConversation): LogicalConversation {
        const last = record.exchanges.at(-1);
        record.last = last && { laneId: last.laneId, runtime: last.runtime, model: last.model, effort: last.effort };
        this.records.set(record.id, record);
        this.summaries.set(record.id, { id: record.id, title: record.title, updatedAt: record.updatedAt, lanes: record.lanes, last: record.last });
        return record;
    }

    async load(id: string, refresh = false): Promise<LogicalConversation | undefined> {
        if (this.temporary || !refresh && this.records.has(id)) return this.record(id);
        const generation = this.generation;
        const record = await this.bridge.request('conversation/get', { id });
        if (generation === this.generation && record) return this.remember(record);
    }

    async claim(id: string): Promise<void> {
        if (this.temporary || this.claims.has(id)) return;
        await this.bridge.request('conversation/claim', { id });
        this.claims.add(id);
    }

    async release(id: string): Promise<void> {
        if (!this.claims.has(id)) return;
        await this.bridge.request('conversation/release', { id });
        this.claims.delete(id);
    }

    async create(id: string, title: string, lane: ConversationLane, exchanges: ConversationExchange[]): Promise<LogicalConversation> {
        const record = this.temporary
            ? { id, title, lanes: [lane], exchanges, updatedAt: Math.floor(Date.now() / 1000) }
            : await this.bridge.request('conversation/create', { id, title, lane, exchanges });
        return this.remember(record);
    }

    async link(record: LogicalConversation, lane: ConversationLane): Promise<LogicalConversation> {
        if (this.temporary) { record.lanes.push(lane); return this.remember(record); }
        return this.remember(await this.bridge.request('conversation/link', { id: record.id, lane }));
    }

    async append(record: LogicalConversation, exchange: ConversationExchange, through: number): Promise<LogicalConversation> {
        if (!this.temporary) return this.remember(await this.bridge.request('conversation/append', { id: record.id, exchange, through }));
        if (!record.exchanges.some(turn => turn.id === exchange.id)) {
            const lane = record.lanes.find(item => item.id === exchange.laneId);
            if (lane && exchange.status === 'completed') lane.receivedThrough = Math.max(lane.receivedThrough, through);
            record.exchanges.push(exchange);
        }
        return this.remember(record);
    }
}
