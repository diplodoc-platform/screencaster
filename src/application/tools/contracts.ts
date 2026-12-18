import type {CaptureRun} from '../capture-run.js';
import type {ToolSpec} from './registry.js';

import {z} from 'zod';

import {MAX_TOOL_DESCRIPTION_CHARS} from './config.js';
import {TOOL_NAME_PATTERN} from './patterns.js';

export const toolAdapterSchema = z.union([
    z
        .object({module: z.string().min(1), options: z.record(z.string(), z.unknown()).optional()})
        .strict(),
    z
        .object({
            provider: z.literal('commands'),
            options: z.union([
                z.object({inline: z.record(z.string(), z.unknown())}).strict(),
                z.object({file: z.string().min(1)}).strict(),
            ]),
        })
        .strict(),
]);

export type ToolAdapter = z.input<typeof toolAdapterSchema>;
export type ProviderContext = {
    baseDirectory: string;
    current: () => CaptureRun;
    directory: string;
    allowMutations?: boolean;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
};

export const toolMetadataSchema = z
    .object({
        name: z.string().regex(TOOL_NAME_PATTERN),
        description: z.string().trim().min(1).max(MAX_TOOL_DESCRIPTION_CHARS),
        phase: z.literal('capture'),
        inputSchema: z
            .object({type: z.literal('object'), additionalProperties: z.literal(false)})
            .catchall(z.unknown()),
    })
    .strict();

export type ToolMetadata = z.output<typeof toolMetadataSchema>;
export type ToolContext = {
    signal: AbortSignal;
    snapshot: CaptureRun['snapshot'];
    action?: (name: string, args: Record<string, unknown>) => ReturnType<CaptureRun['action']>;
    screenshot?: CaptureRun['screenshot'];
};

export type ModuleTool = ToolMetadata & {
    effect: 'read' | 'capture' | 'interact';
    handler: (args: Record<string, unknown>, context: ToolContext) => unknown;
};

export type ToolFactory = (
    options: Record<string, unknown>,
    context: Pick<ProviderContext, 'baseDirectory' | 'signal'>,
) => ToolProvider | Promise<ToolProvider>;
export type ToolProvider = {version: 1; tools: ModuleTool[]; close?: () => void | Promise<void>};
export type ProviderTool = ToolSpec & {effect: ModuleTool['effect'] | 'mutation'; phase: 'capture'};
