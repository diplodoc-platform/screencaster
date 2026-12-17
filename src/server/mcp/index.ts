import type {InstructionLoader} from '../../instruction/source.js';
import type {TtsProvider} from '../../media/audio/audio.js';
import type {BrowserObserver} from '../../browser/observations.js';
import type {HostAuthenticator} from '../../browser/host-auth.js';
import type {ScreenshotCapturePolicy} from '../../browser/capture/capture-policy.js';
import type {BrowserRunDefaults} from '../../application/run-options.js';
import type {OutputOptions} from '../../application/output-options.js';

import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {outlineStyleSchema} from '../../shared/outline-style.js';
import {MCP_IDENTITY} from '../../shared/metadata.js';
import {PRIVATE_DIRECTORY_MODE} from '../../shared/config.js';
import {CaptureRun} from '../../application/capture-run.js';
import {browserRunSchema} from '../../application/run-options.js';
import {outputOptionsSchema, recordingEnabled} from '../../application/output-options.js';
import {BrowserPolicy, createBrowserPolicy} from '../../browser/policy.js';
import {narrateVideo} from '../../media/audio/narration.js';
import {editVideo, editorialCutsSchema} from '../../media/export/editorial.js';
import {captionSchema, exportCaptions} from '../../media/audio/captions.js';
import {clipOptionsSchema, exportClip} from '../../media/export/clips.js';
import {imagePreview} from '../../media/preview/image-preview.js';
import {
    illustrationJobSchema,
    illustrationProductionSchema,
} from '../../media/illustration/index.js';
import {analyzeRunIllustrations, produceRunIllustrations} from '../../application/illustrations.js';
import {TOOL_DESCRIPTIONS} from '../../application/tools/descriptions.js';
import {captureTools} from '../../application/tools/builtins.js';
import {ToolError, ToolRegistry, defineTool} from '../../application/tools/registry.js';

import {INDEX_PATTERN} from './patterns.js';
import {
    AMBIGUOUS_HOST_BROWSER_POLICY,
    FINISH_THE_CURRENT_RUN_BEFORE_OPENING_ANOTHER_SESSION,
    INVALID_HOST_BROWSER_POLICY,
    OPEN_A_RUN_FIRST,
    SCREENCASTER_SERVER_CLOSED,
} from './messages.js';

export type ServerOptions = {
    directory: string;
    loader?: InstructionLoader;
    tts?: TtsProvider;
    storageStatePath?: string;
    policyPath?: string;
    observers?: readonly BrowserObserver[];
    policyFactory?: (targetUrl: string) => BrowserPolicy;
    authentication?: HostAuthenticator;
    screenshotPolicy?: ScreenshotCapturePolicy;
    runDefaults?: BrowserRunDefaults;
    outputs?: OutputOptions;
};
const artifactName = z.string().regex(INDEX_PATTERN);

export function createMcpServer(options: ServerOptions) {
    const runDefaults = browserRunSchema.partial().parse(options.runDefaults ?? {});
    const outputs = outputOptionsSchema.parse(options.outputs ?? {});
    recordingEnabled(runDefaults.video, outputs);
    if (options.policyFactory && options.policyPath) {
        throw new Error(AMBIGUOUS_HOST_BROWSER_POLICY);
    }
    const server = new Server(MCP_IDENTITY, {capabilities: {tools: {}}});
    let run: CaptureRun | undefined;
    let opening: Promise<CaptureRun> | undefined;
    let closing = false;
    let closePromise: Promise<void> | undefined;
    const shutdown = new AbortController();
    const current = () => {
        if (!run) {
            throw new ToolError(OPEN_A_RUN_FIRST);
        }
        return run;
    };
    const local = (name: string) => path.join(current().directory, artifactName.parse(name));
    const specs = [
        defineTool(
            'screencaster_open',
            TOOL_DESCRIPTIONS.screencaster_open,
            runDefaults.url ? browserRunSchema.partial() : browserRunSchema,
            async (input, signal) => {
                if (closing || opening || run?.manifest.status === 'running') {
                    throw new ToolError(FINISH_THE_CURRENT_RUN_BEFORE_OPENING_ANOTHER_SESSION);
                }
                const runOptions = browserRunSchema.parse({...runDefaults, ...input});
                recordingEnabled(runOptions.video, outputs);
                opening = (async () => {
                    let policy: BrowserPolicy | undefined;
                    if (options.policyFactory) {
                        policy = options.policyFactory(runOptions.url);
                    } else if (options.policyPath) {
                        policy = createBrowserPolicy(runOptions.url, options.policyPath);
                    }
                    if (options.policyFactory && !(policy instanceof BrowserPolicy)) {
                        throw new ToolError(INVALID_HOST_BROWSER_POLICY);
                    }
                    await fs.mkdir(options.directory, {
                        recursive: true,
                        mode: PRIVATE_DIRECTORY_MODE,
                    });
                    return CaptureRun.create({
                        ...runOptions,
                        directory: path.join(options.directory, randomUUID()),
                        loader: options.loader,
                        observers: options.observers,
                        storageStatePath: options.storageStatePath,
                        policy,
                        authentication: options.authentication,
                        screenshotPolicy: options.screenshotPolicy,
                        outputs,
                        tts: options.tts,
                        signal,
                    });
                })();
                try {
                    run = await opening;
                    if (signal.aborted) {
                        await run.abort();
                        signal.throwIfAborted();
                    }
                    return {directory: run.directory, ...run.manifest};
                } finally {
                    opening = undefined;
                }
            },
        ),
        defineTool(
            'screencaster_source',
            TOOL_DESCRIPTIONS.screencaster_source,
            z.object({text: z.string().optional(), url: z.string().url().optional()}).strict(),
            async (input, signal) => {
                const source = z
                    .union([
                        z.object({text: z.string()}).strict(),
                        z.object({url: z.string().url()}).strict(),
                    ])
                    .parse(input);
                return current().instruction(source, signal);
            },
        ),
        defineTool(
            'screencaster_finish',
            TOOL_DESCRIPTIONS.screencaster_finish,
            z.object({}).strict(),
            (_input, signal) => current().finish(signal),
        ),
        defineTool(
            'screencaster_export',
            TOOL_DESCRIPTIONS.screencaster_export,
            z
                .object({
                    name: artifactName,
                    highlights: z.boolean().optional(),
                    outline: outlineStyleSchema.optional(),
                })
                .strict(),
            (input, signal) => current().exportVideo({...input, signal}),
        ),
        defineTool(
            'screencaster_narrate',
            TOOL_DESCRIPTIONS.screencaster_narrate,
            z
                .object({
                    input: artifactName,
                    output: artifactName,
                    phrases: z.array(
                        z
                            .object({
                                id: z.number().int().positive(),
                                text: z.string(),
                                captionText: z.string().optional(),
                                actionId: z.number().int().positive().optional(),
                                startMs: z.number().nonnegative().optional(),
                                holdAtMs: z.number().nonnegative().optional(),
                            })
                            .strict(),
                    ),
                    captions: z.boolean().optional(),
                    outline: outlineStyleSchema.optional(),
                    maxHoldSeconds: z.number().min(0).max(5).optional(),
                })
                .strict(),
            async (input, signal) => {
                const result = await narrateVideo({
                    ...input,
                    input: local(input.input),
                    output: local(input.output),
                    provider: options.tts,
                    signal,
                });
                await current().registerExport(input.output);
                return result;
            },
        ),
        defineTool(
            'screencaster_edit',
            TOOL_DESCRIPTIONS.screencaster_edit,
            z
                .object({
                    input: artifactName,
                    output: artifactName,
                    cuts: editorialCutsSchema,
                    highlights: z.boolean().optional(),
                    outline: outlineStyleSchema.optional(),
                })
                .strict(),
            async (input, signal) => {
                const result = await editVideo({
                    ...input,
                    input: local(input.input),
                    output: local(input.output),
                    signal,
                });
                await current().registerExport(input.output);
                return result;
            },
        ),
        defineTool(
            'screencaster_clip',
            TOOL_DESCRIPTIONS.screencaster_clip,
            clipOptionsSchema.safeExtend({input: artifactName, output: artifactName}),
            async (input, signal) => {
                const selected = current();
                const result = await exportClip({
                    ...input,
                    input: local(input.input),
                    output: local(input.output),
                    signal,
                });
                await selected.registerExport(input.output);
                return result;
            },
        ),
        defineTool(
            'screencaster_captions',
            TOOL_DESCRIPTIONS.screencaster_captions,
            z
                .object({input: artifactName, output: artifactName, cues: z.array(captionSchema)})
                .strict(),
            async (input) => {
                const result = await exportCaptions({
                    input: local(input.input),
                    output: local(input.output),
                    cues: input.cues,
                });
                await current().registerExport(input.output);
                return result;
            },
        ),
        defineTool(
            'screencaster_preview',
            TOOL_DESCRIPTIONS.screencaster_preview,
            z
                .object({name: artifactName, title: z.string(), subtitle: z.string().optional()})
                .strict(),
            (input) => current().preview(input),
        ),
        defineTool(
            'screencaster_illustrations_analyze',
            TOOL_DESCRIPTIONS.screencaster_illustrations_analyze,
            z.object({job: illustrationJobSchema, output: artifactName}).strict(),
            async (input, signal) => {
                const analysis = await analyzeRunIllustrations(current(), input, signal);
                const content: Array<
                    {type: 'text'; text: string} | {type: 'image'; mimeType: string; data: string}
                > = [{type: 'text', text: JSON.stringify(analysis)}];
                if (analysis.preview) {
                    content.push(
                        (await imagePreview(await fs.readFile(analysis.preview.path))).image,
                    );
                }
                return {content};
            },
        ),
        defineTool(
            'screencaster_illustrations_produce',
            TOOL_DESCRIPTIONS.screencaster_illustrations_produce,
            z
                .object({
                    analysis: artifactName,
                    output: artifactName,
                    confirmation: illustrationProductionSchema.shape.confirmation,
                })
                .strict(),
            (input, signal) => produceRunIllustrations(current(), input, signal),
        ),
    ];
    const registry = new ToolRegistry([...captureTools(current), ...specs], {
        signal: shutdown.signal,
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({tools: registry.listTools()}));
    server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
        registry.callTool(request.params.name, request.params.arguments ?? {}, extra.signal),
    );
    const closeOwnedSession = () => {
        closing = true;
        shutdown.abort(new Error(SCREENCASTER_SERVER_CLOSED));
        closePromise ??= (async () => {
            const abort = run?.manifest.status === 'running' ? run.abort() : undefined;
            const results = await Promise.allSettled([registry.drain(), abort]);
            await opening?.catch(() => {});
            if (run?.manifest.status === 'running') {
                await run.abort();
            }
            if (results[1].status === 'rejected') {
                throw results[1].reason;
            }
        })();
        return closePromise;
    };
    server.onclose = () => {
        closeOwnedSession().catch(() => {});
    };
    return {
        server,
        close: async () => {
            try {
                await closeOwnedSession();
            } finally {
                await server.close();
            }
        },
    };
}

export async function serveStdio(options: ServerOptions) {
    const runtime = createMcpServer(options);
    await runtime.server.connect(new StdioServerTransport());
    return runtime;
}
