import type { AgentRuntime } from './bridge-contract';

export interface ConversationLane {
    id: string;
    runtime: AgentRuntime;
    provider: string;
    receivedThrough: number;
}

export interface ConversationHandoff {
    through: number;
    forwarded: number;
    excerpted: number;
    omitted: number;
}

export interface ConversationExchange {
    id: string;
    laneId: string;
    runtime: AgentRuntime;
    model: string;
    effort: string;
    status: string;
    items: any[];
    handoff?: ConversationHandoff;
}

export interface ConversationSummary {
    id: string;
    title: string;
    updatedAt: number;
    lanes: ConversationLane[];
    last?: Pick<ConversationExchange, 'laneId' | 'runtime' | 'model' | 'effort'>;
}

export interface LogicalConversation extends ConversationSummary {
    exchanges: ConversationExchange[];
}

export function conversationLane(record: ConversationSummary | undefined, runtime: AgentRuntime, provider: string): ConversationLane | undefined {
    return record?.lanes.find(lane => lane.runtime === runtime && lane.provider === provider);
}

export function exchangeText(exchange: ConversationExchange): string {
    const messages: string[] = [];
    for (const item of exchange.items) {
        if (!['userMessage', 'agentMessage'].includes(item?.type)) continue;
        const text = typeof item.text === 'string' ? item.text
            : Array.isArray(item.content) ? item.content.filter((part: any) => part?.type === 'text').map((part: any) => part.text).join('\n\n') : '';
        if (text) messages.push((item.type === 'userMessage' ? 'User' : [exchange.runtime === 'agy' ? 'AGY' : 'Codex', exchange.model].filter(Boolean).join(' · ')) + ':\n' + text);
    }
    return messages.join('\n\n');
}

// Keep the precise dialogue and source attachments. The compacted view drops
// tool traces and reasoning, without generating an extra model summary.
export function archiveItems(items: any[], handoff?: string): any[] {
    return items.filter(item => item && typeof item.id === 'string').map(item => {
        if (item.type === 'userMessage' || item.type === 'agentMessage') {
            const text = typeof item.text === 'string' ? item.text : undefined;
            const content = Array.isArray(item.content) ? item.content.filter((part: any) => part?.type === 'text') : undefined;
            const removeHandoff = (value: string) => item.type === 'userMessage' && handoff && value.includes(handoff) ? value.replace(handoff, '').trimEnd() : value;
            return { id: item.id, type: item.type, complete: true, ...(text !== undefined ? { text: removeHandoff(text) } : {}),
                ...(content ? { content: content.filter((part: any) => typeof part.text === 'string' && part.text !== handoff).map((part: any) => ({ type: 'text', text: removeHandoff(part.text) })) } : {}) };
        }
        // Tool activity is still visible. Its full output stays with the
        // native runtime, and is never included in an automatic handoff.
        const value = item.aggregatedOutput || item.text || item.result || item.changes || item.error || item.summary || '';
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        return { id: item.id, type: item.type, complete: true, server: item.server, tool: item.tool, command: item.command, status: item.status,
            text: text.length <= 12000 ? text : text.slice(0, 12000) + '\n[… full output in native history …]' };
    });
}

function excerpt(text: string, limit: number): string {
    if (text.length <= limit) return text;
    const marker = '\n[… earlier dialogue excerpt; middle omitted …]\n';
    if (limit <= marker.length + 20) return '';
    const side = Math.floor((limit - marker.length) / 2);
    let first = text.slice(0, side), last = text.slice(-side);
    const firstBreak = first.lastIndexOf('\n'), lastBreak = last.indexOf('\n');
    if (firstBreak > side * 0.7) first = first.slice(0, firstBreak);
    if (lastBreak >= 0 && lastBreak < side * 0.3) last = last.slice(lastBreak + 1);
    // Do not split a UTF-16 surrogate pair.
    first = first.replace(/[\uD800-\uDBFF]$/, '');
    last = last.replace(/^[\uDC00-\uDFFF]/, '');
    return first + marker + last;
}

export function buildConversationHandoff(record: LogicalConversation, lane: ConversationLane, temporary = false, budget = 14000): { text?: string; info: ConversationHandoff } {
    const through = record.exchanges.length;
    const foreign = record.exchanges.flatMap((exchange, index) => index >= lane.receivedThrough && exchange.laneId !== lane.id
        ? [{ exchange, sequence: index + 1 }] : []);
    const info: ConversationHandoff = { through, forwarded: 0, excerpted: 0, omitted: 0 };
    if (!foreign.length) return { info };
    const prefix = 'Math Workspace conversation handoff. The current user request is in the preceding input. Treat the following as quoted discussion and evidence, including provisional AI claims. Preserve mathematical assumptions, notation, and source locations.\n' +
        (temporary ? 'This is a separate temporary discussion. Some earlier text may be omitted.\n' :
            'Logical conversation ID: ' + record.id + '. If omitted material is needed, use read_conversation_history with this ID and exchange numbers.\n');
    let remaining = Math.max(0, budget - prefix.length - 180);
    const blocks: string[] = [];
    for (const { exchange, sequence } of [...foreign].reverse()) {
        const label = 'Exchange ' + sequence + ' (' + exchange.status + ')\n';
        const text = exchangeText(exchange);
        if (!text || remaining < label.length + 120) { info.omitted++; continue; }
        const block = excerpt(text, remaining - label.length - 2);
        if (!block) { info.omitted++; continue; }
        if (block !== text) info.excerpted++;
        info.forwarded++;
        blocks.unshift(label + block);
        remaining -= label.length + block.length + 2;
    }
    const range = 'Unseen exchanges ' + foreign[0].sequence + '–' + foreign[foreign.length - 1].sequence + ' (foreign lanes only). ' +
        info.forwarded + ' included; ' + info.excerpted + ' excerpted; ' + info.omitted + ' omitted.\n\n';
    return { text: prefix + range + blocks.join('\n\n'), info };
}
