import type {CaptureRun} from '../capture-run.js';
import type {ToolAdapter} from './contracts.js';

import {z} from 'zod';

import {captureTools} from './builtins.js';
import {TOOL_NAME_PATTERN} from './patterns.js';
import {collectExtensions} from './extensions.js';
import {ToolError, ToolRegistry, defineTool} from './registry.js';
import {BASELINE_ACTIONS, MAX_REFERENCE_PATH_CHARS} from './config.js';
import {
    INVALID_SELECTION,
    INVALID_TOOL_BUDGET,
    PLAN_SELECTION_REQUIRED,
    REFERENCE_DESCRIPTION,
    SCREENSHOT_SELECTION_REQUIRED,
} from './messages.js';

export type {ToolAdapter, ToolContext, ToolFactory, ToolProvider, ModuleTool} from './contracts.js';
export {toolAdapterSchema} from './contracts.js';

export const actionsSchema = z
    .object({
        allow: z
            .array(z.string().regex(TOOL_NAME_PATTERN))
            .refine((names) => new Set(names).size === names.length),
    })
    .strict();

export type DispatcherOptions = {
    current: () => CaptureRun;
    baseDirectory: string;
    directory: string;
    env: NodeJS.ProcessEnv;
    tools?: readonly ToolAdapter[];
    actions?: z.input<typeof actionsSchema>;
    maxToolCalls: number;
    requirePlan?: boolean;
    requireScreenshot?: boolean;
    allowMutations?: boolean;
    readReference?: (skill: number, path: string, signal: AbortSignal) => Promise<unknown>;
    signal?: AbortSignal;
    onLimit?: () => void;
};

function referenceTool(readReference: NonNullable<DispatcherOptions['readReference']>) {
    return defineTool(
        'screencaster_reference',
        REFERENCE_DESCRIPTION,
        z
            .object({
                skill: z.number().int().nonnegative(),
                path: z.string().min(1).max(MAX_REFERENCE_PATH_CHARS),
            })
            .strict(),
        ({skill, path}, signal) => readReference(skill, path, signal),
    );
}

export async function createToolDispatcher(options: DispatcherOptions) {
    if (!Number.isSafeInteger(options.maxToolCalls) || options.maxToolCalls < 1)
        throw new ToolError(INVALID_TOOL_BUDGET);
    const parsed = actionsSchema.optional().safeParse(options.actions);
    if (!parsed.success) throw new ToolError(INVALID_SELECTION);
    const shutdown = new AbortController();
    const signal = options.signal
        ? AbortSignal.any([options.signal, shutdown.signal])
        : shutdown.signal;
    const {tools, close} = await collectExtensions(options.tools ?? [], {...options, signal});
    try {
        const builtins = captureTools(options.current);
        const baseline: string[] = [...BASELINE_ACTIONS];
        if (options.readReference) {
            const reference = referenceTool(options.readReference);
            builtins.push(reference);
            baseline.push(reference.name);
        }
        const available = new Map([...builtins, ...tools].map((spec) => [spec.name, spec]));
        const names = parsed.data?.allow ?? baseline;
        const selected = names.map((name) => {
            const spec = available.get(name);
            if (!spec) throw new ToolError(INVALID_SELECTION);
            return spec;
        });
        if (
            options.requirePlan &&
            (!names.includes('screencaster_plan') || !names.includes('screencaster_step'))
        )
            throw new ToolError(PLAN_SELECTION_REQUIRED);
        if (
            options.requireScreenshot &&
            !names.includes('screencaster_screenshot') &&
            !tools.some((tool) => tool.effect === 'capture' && names.includes(tool.name))
        )
            throw new ToolError(SCREENSHOT_SELECTION_REQUIRED);

        // Only selected handlers enter the registry. Direct invocation and MCP use this same map.
        const registry = new ToolRegistry(selected, {
            signal,
            maxToolCalls: options.maxToolCalls,
            onLimit: options.onLimit,
        });
        const source: 'explicit' | 'baseline' = parsed.data ? 'explicit' : 'baseline';
        let closing: Promise<void> | undefined;
        return {
            selection: Object.freeze({source, names: Object.freeze(names)}),
            listTools: () => registry.listTools(),
            callTool: (name: string, args: unknown, callSignal?: AbortSignal) =>
                registry.callTool(name, args, callSignal),
            get calls() {
                return registry.calls;
            },
            get exhausted() {
                return registry.exhausted;
            },
            close() {
                shutdown.abort();
                closing ??= registry.drain().then(close);
                return closing;
            },
        };
    } catch (error) {
        shutdown.abort();
        await close();
        throw error;
    }
}

export type ToolDispatcher = Awaited<ReturnType<typeof createToolDispatcher>>;
