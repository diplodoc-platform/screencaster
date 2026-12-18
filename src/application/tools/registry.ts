import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';

import {CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {BrowserActionError} from '../../browser/outcome.js';
import {HostAuthenticationChallengeError} from '../../browser/errors/host-auth-challenge-error.js';
import * as instructionMessages from '../../instruction/messages.js';
import * as captureMessages from '../messages.js';

import {
    DUPLICATE_TOOL,
    INVALID_ARGUMENTS,
    TOOL_CANCELLED,
    TOOL_FAILED,
    TOOL_LIMIT,
    UNKNOWN_SCREENCASTER_TOOL,
} from './messages.js';

export type ToolSpec = {
    name: string;
    description: string;
    inputSchema: Record<string, unknown> & {type: 'object'};
    invoke: (args: unknown, signal: AbortSignal) => Promise<unknown>;
};

export class ToolError extends Error {}

export function defineTool<S extends z.ZodType>(
    name: string,
    description: string,
    schema: S,
    handler: (args: z.infer<S>, signal: AbortSignal) => unknown,
): ToolSpec {
    return {
        name,
        description,
        inputSchema: {...z.toJSONSchema(schema, {io: 'input'}), type: 'object'},
        invoke: async (args: unknown, signal: AbortSignal) => handler(schema.parse(args), signal),
    };
}

// Only exact, fixed diagnostics may cross the tool boundary. Never forward a
// provider exception, a filesystem path or a message with appended details.
const captureDiagnostics = new Set<string>([
    ...Object.values(instructionMessages),
    ...Object.values(captureMessages),
]);

function toolError(error: unknown): CallToolResult {
    const message = error instanceof Error ? error.message : '';
    const result: Record<string, unknown> = {
        error: captureDiagnostics.has(message) ? message : TOOL_FAILED,
    };
    if (error instanceof HostAuthenticationChallengeError) {
        result.error = message;
        result.manualContinuation = {origin: error.origin, challenge: error.challenge};
    } else if (error instanceof BrowserActionError) {
        result.outcome = error.outcome;
        result.actionId = error.actionId;
    } else if (error instanceof z.ZodError) {
        result.error = INVALID_ARGUMENTS;
    } else if (error instanceof ToolError) {
        result.error = message;
    }
    return {isError: true, content: [{type: 'text', text: JSON.stringify(result)}]};
}

function toolResult(result: unknown): CallToolResult {
    if (result && typeof result === 'object' && 'content' in result) {
        return CallToolResultSchema.parse(result);
    }
    return {
        content: [
            {
                type: 'text',
                text: typeof result === 'string' ? result : JSON.stringify(result ?? null),
            },
        ],
    };
}

type DispatchOptions = {
    signal: AbortSignal;
    maxToolCalls?: number;
    onLimit?: () => void;
};

export class ToolRegistry {
    private readonly tools = new Map<string, ToolSpec>();
    private operation: Promise<unknown> = Promise.resolve();
    private count = 0;
    private exceeded = false;
    private readonly options: DispatchOptions;

    constructor(specs: ToolSpec[], options: DispatchOptions) {
        this.options = options;
        for (const spec of specs) {
            if (this.tools.has(spec.name)) throw new ToolError(DUPLICATE_TOOL);
            this.tools.set(spec.name, spec);
        }
    }

    get calls() {
        return this.count;
    }
    get exhausted() {
        return this.exceeded;
    }

    listTools() {
        return Array.from(this.tools.values(), ({name, description, inputSchema}) => ({
            name,
            description,
            inputSchema: structuredClone(inputSchema),
        }));
    }

    async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult> {
        try {
            const active = signal
                ? AbortSignal.any([signal, this.options.signal])
                : this.options.signal;
            if (active.aborted) throw new ToolError(TOOL_CANCELLED);
            if (
                this.options.maxToolCalls !== undefined &&
                this.count >= this.options.maxToolCalls
            ) {
                if (!this.exceeded) {
                    this.exceeded = true;
                    this.options.onLimit?.();
                }
                throw new ToolError(TOOL_LIMIT);
            }
            this.count++;
            const spec = this.tools.get(name);
            if (!spec) throw new ToolError(UNKNOWN_SCREENCASTER_TOOL);
            const invoke = async () => {
                if (active.aborted) throw new ToolError(TOOL_CANCELLED);
                return spec.invoke(args, active);
            };
            // Serialize mutations and observations. Status and help remain usable during long operations.
            if (name === 'screencaster_help' || name === 'screencaster_state')
                return toolResult(await invoke());
            const operation = this.operation.then(invoke);
            this.operation = operation.catch(() => {});
            return toolResult(await operation);
        } catch (error) {
            return toolError(error);
        }
    }

    async drain() {
        await this.operation;
    }
}
