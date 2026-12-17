import type {LocalAgentOptions} from './process.js';

import {z} from 'zod';

import {MAX_AGENT_EVENT_BYTES} from './config.js';
import {AGENT_PROTOCOL_ERROR} from './messages.js';
import {AgentError} from './process.js';

export type LocalAgentResult = {
    success: boolean;
    usage?: {inputTokens: number; outputTokens: number};
};

const usageSchema = z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
});

const eventSchema = z.object({
    type: z.string().min(1),
    subtype: z.string().optional(),
    is_error: z.boolean().optional(),
    permission_denials: z.array(z.unknown()).optional(),
    usage: z.unknown().optional(),
});

// Consume a bounded JSONL stream without retaining prompts, tool payloads or model prose.
export class AgentEvents {
    private readonly provider: LocalAgentOptions['provider'];
    private readonly decoder = new TextDecoder('utf-8', {fatal: true});
    private pending = '';
    private terminal?: LocalAgentResult;
    private failed = false;

    constructor(provider: LocalAgentOptions['provider']) {
        this.provider = provider;
    }

    receive(chunk: Buffer) {
        const lines = (this.pending + this.decoder.decode(chunk, {stream: true})).split('\n');
        this.pending = lines.pop() ?? '';
        if (Buffer.byteLength(this.pending) > MAX_AGENT_EVENT_BYTES)
            throw new AgentError(AGENT_PROTOCOL_ERROR);
        for (const line of lines) this.consume(line);
    }

    result(exitedSuccessfully: boolean): LocalAgentResult {
        try {
            this.consume(this.pending + this.decoder.decode());
        } catch {
            throw new AgentError(AGENT_PROTOCOL_ERROR);
        }
        if (!this.terminal || this.failed || !exitedSuccessfully) return {success: false};
        return this.terminal;
    }

    private consume(line: string) {
        if (!line.trim()) return;
        if (this.terminal || Buffer.byteLength(line) > MAX_AGENT_EVENT_BYTES)
            throw new AgentError(AGENT_PROTOCOL_ERROR);
        const event = eventSchema.parse(JSON.parse(line));
        if (
            event.type === 'error' ||
            event.type === 'turn.failed' ||
            event.permission_denials?.length
        )
            this.failed = true;
        const codex = this.provider === 'codex';
        if (event.type !== (codex ? 'turn.completed' : 'result')) return;
        const usage = usageSchema.optional().parse(event.usage);
        this.terminal = {
            success: codex
                ? event.is_error !== true
                : event.is_error === false && event.subtype === 'success',
            ...(usage
                ? {usage: {inputTokens: usage.input_tokens, outputTokens: usage.output_tokens}}
                : {}),
        };
    }
}
