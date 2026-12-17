import type {
    ModuleTool,
    ProviderContext,
    ProviderTool,
    ToolAdapter,
    ToolMetadata,
    ToolProvider,
} from './contracts.js';

import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {Ajv} from 'ajv';
import {z} from 'zod';

import {BrowserActionError} from '../../browser/outcome.js';
import {screenshotOptionsSchema} from '../../browser/capture/screenshot.js';
import {sanitizeForModel} from '../../shared/sanitize-for-model.js';
import {ARTIFACT_NAME_PATTERN} from '../patterns.js';

import {TOOL_DESCRIPTIONS} from './descriptions.js';
import {ToolError} from './registry.js';
import {toolAdapterSchema, toolMetadataSchema} from './contracts.js';
import {loadCommands} from './commands.js';
import {MAX_PROVIDER_TOOLS, MAX_TOOL_INPUT_BYTES, MAX_TOOL_RESULT_BYTES} from './config.js';
import {
    DUPLICATE_TOOL,
    INVALID_ARGUMENTS,
    TOOL_FAILED,
    TOOL_PHASE_INVALID,
    TOOL_PROVIDER_CLOSE_FAILED,
    TOOL_PROVIDER_INVALID,
} from './messages.js';

const handlerSchema = z.custom<ModuleTool['handler']>((v) => typeof v === 'function');
const providerSchema = z
    .object({
        version: z.literal(1),
        tools: z
            .array(
                toolMetadataSchema.extend({
                    effect: z.enum(['read', 'capture', 'interact']),
                    handler: handlerSchema,
                }),
            )
            .min(1)
            .max(MAX_PROVIDER_TOOLS),
        close: z
            .custom<NonNullable<ToolProvider['close']>>((v) => typeof v === 'function')
            .optional(),
    })
    .strict();
const screenshotSchema = screenshotOptionsSchema.extend({
    name: z.string().regex(ARTIFACT_NAME_PATTERN).optional(),
});

function moduleHandler(tool: ModuleTool, context: ProviderContext) {
    return async (args: Record<string, unknown>, signal: AbortSignal) => {
        const run = context.current();
        let active = true;
        const assertActive = () => {
            if (!active || signal.aborted || run.manifest.status !== 'running')
                throw new ToolError(TOOL_PHASE_INVALID);
        };
        try {
            return await tool.handler(args, {
                signal,
                snapshot: (query) => {
                    assertActive();
                    return run.snapshot(query);
                },
                ...(tool.effect === 'interact'
                    ? {
                          action: (name: string, input: Record<string, unknown>) => {
                              assertActive();
                              return run.action(name, input, signal);
                          },
                      }
                    : {}),
                ...(tool.effect === 'capture'
                    ? {
                          screenshot: (input = {}) => {
                              assertActive();
                              return run.screenshot(screenshotSchema.parse(input));
                          },
                      }
                    : {}),
            });
        } finally {
            active = false;
        }
    };
}

type ExtensionTool = ToolMetadata & {
    effect: ProviderTool['effect'];
    invoke: (args: Record<string, unknown>, signal: AbortSignal) => unknown;
};

function compileTool(spec: ExtensionTool, context: ProviderContext): ProviderTool {
    const {name, description, phase, effect, invoke} = spec;
    const inputSchema = structuredClone(spec.inputSchema);
    const validate = new Ajv({strict: true, ownProperties: true, logger: false}).compile<
        Record<string, unknown>
    >(inputSchema);
    if ('$async' in validate) throw new ToolError(TOOL_PROVIDER_INVALID);
    return {
        name,
        description,
        inputSchema,
        phase,
        effect,
        async invoke(args, signal) {
            if (context.current().manifest.status !== 'running')
                throw new ToolError(TOOL_PHASE_INVALID);
            if (!validate(args) || Buffer.byteLength(JSON.stringify(args)) > MAX_TOOL_INPUT_BYTES)
                throw new ToolError(INVALID_ARGUMENTS);
            try {
                const result = await invoke(args, signal);
                // Provider output is data. Never accept a raw MCP response or an unbounded stream.
                const text = JSON.stringify(result ?? null);
                if (Buffer.byteLength(text) > MAX_TOOL_RESULT_BYTES)
                    throw new ToolError(TOOL_FAILED);
                return sanitizeForModel(text);
            } catch (error) {
                if (error instanceof BrowserActionError) throw error;
                if (effect === 'mutation' && error instanceof ToolError) throw error;
                throw new ToolError(TOOL_FAILED);
            }
        },
    };
}

async function loadModule(
    adapter: Extract<ToolAdapter, {module: string}>,
    context: ProviderContext,
) {
    const {baseDirectory, signal} = context;
    const url = pathToFileURL(path.resolve(baseDirectory, adapter.module)).href;
    const imported = await import(url);
    signal.throwIfAborted();
    return imported.createTools(adapter.options ?? {}, {baseDirectory, signal});
}

export async function collectExtensions(
    adapters: readonly ToolAdapter[],
    context: ProviderContext,
) {
    const cleanup: Array<() => void | Promise<void>> = [];
    const tools: ProviderTool[] = [];
    const close = async () => {
        let failed = false;
        for (const dispose of cleanup.splice(0).reverse()) {
            try {
                await dispose();
            } catch {
                failed = true;
            }
        }
        if (failed) throw new ToolError(TOOL_PROVIDER_CLOSE_FAILED);
    };
    const seen = new Set([...Object.keys(TOOL_DESCRIPTIONS), 'screencaster_reference']);
    function add(spec: ExtensionTool) {
        if (seen.has(spec.name)) throw new ToolError(DUPLICATE_TOOL);
        seen.add(spec.name);
        tools.push(compileTool(spec, context));
    }
    try {
        for (const adapter of z.array(toolAdapterSchema).parse(adapters)) {
            context.signal.throwIfAborted();
            if ('module' in adapter) {
                const value = await loadModule(adapter, context);
                if (typeof value?.close === 'function') cleanup.push(() => value.close());
                const provider = providerSchema.parse(value);
                provider.tools.forEach((tool) =>
                    add({...tool, invoke: moduleHandler(tool, context)}),
                );
            } else {
                const provider = await loadCommands(adapter.options, context);
                cleanup.push(provider.close);
                provider.tools.forEach(add);
            }
        }
        context.signal.throwIfAborted();
        return {tools, close};
    } catch (error) {
        await close();
        if (error instanceof ToolError && error.message === DUPLICATE_TOOL) throw error;
        throw new ToolError(TOOL_PROVIDER_INVALID);
    }
}
