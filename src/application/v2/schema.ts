import {z} from 'zod';

import {browserPolicySchema} from '../../browser/policy.js';
import {screenshotCapturePolicySchema} from '../../browser/capture/capture-policy.js';
import {taskSchema} from '../../instruction/task.js';
import {harnessSchema} from '../../agent/harness.js';
import {sourcePolicySchema} from '../../shared/sources/reader.js';
import {toolAdapterSchema} from '../tools/contracts.js';
import {browserRunSchema} from '../run-options.js';
import {launchConfigSchema} from '../launch-schema.js';
import {outputOptionsSchema} from '../output-options.js';

import {
    DEFAULT_AGENT_TIMEOUT_MS,
    DEFAULT_FFMPEG,
    DEFAULT_MAX_TOOL_CALLS,
    DEFAULT_RUN_ROOT,
    MAX_AGENT_TIMEOUT_MS,
    MAX_CONFIG_ITEMS,
} from './config.js';

const nonempty = z
    .string()
    .min(1)
    .refine((value) => Boolean(value.trim()) && !value.includes('\0'));
const options = z.record(z.string(), z.unknown());
const moduleAdapter = z.strictObject({module: nonempty, options: options.default({})});
const adapters = z.strictObject({
    agent: z.strictObject({
        provider: z.enum(['codex', 'claude']),
        options: z.strictObject({executable: nonempty.optional()}).optional(),
    }),
    tools: z.array(toolAdapterSchema).max(MAX_CONFIG_ITEMS).optional(),
    authentication: z
        .union([
            moduleAdapter,
            z.strictObject({
                provider: z.literal('storage-state'),
                options: z.strictObject({path: launchConfigSchema.shape.storageState.unwrap()}),
            }),
        ])
        .optional(),
    tts: launchConfigSchema.shape.tts,
    instructionLoader: moduleAdapter.optional(),
    skillLoader: moduleAdapter.optional(),
    browserPolicy: moduleAdapter.optional(),
    screenshotPolicy: moduleAdapter.optional(),
});
const outputs = z.strictObject({
    video: outputOptionsSchema.shape.video,
    narration: outputOptionsSchema.shape.narration,
    screenshots: outputOptionsSchema.shape.screenshots
        .unwrap()
        .extend({required: z.boolean().default(false)})
        .optional(),
});
const policy = z.strictObject({
    browser: z
        .union([z.strictObject({inline: browserPolicySchema}), z.strictObject({file: nonempty})])
        .optional(),
    sources: sourcePolicySchema.optional(),
});
const runtime = z.strictObject({
    directory: nonempty.default(DEFAULT_RUN_ROOT),
    envFile: nonempty.optional(),
    executables: z.strictObject({ffmpeg: nonempty.default(DEFAULT_FFMPEG)}).prefault({}),
});
const agent = z.strictObject({
    timeoutMs: z.int().positive().max(MAX_AGENT_TIMEOUT_MS).default(DEFAULT_AGENT_TIMEOUT_MS),
    maxToolCalls: z.int().positive().default(DEFAULT_MAX_TOOL_CALLS),
});

// Input defaults are applied only after the explicit version has selected the batch route.
export const v2Schema = z.strictObject({
    $schema: z.string().optional(),
    version: z.literal(2),
    task: taskSchema,
    adapters,
    browser: browserRunSchema.omit({url: true, video: true}).optional(),
    outputs: outputs.prefault({}),
    capture: z
        .strictObject({
            video: z.boolean().optional(),
            screenshots: screenshotCapturePolicySchema.optional(),
        })
        .optional(),
    policy: policy.optional(),
    harness: harnessSchema.optional(),
    actions: z.strictObject({allow: z.array(nonempty).max(MAX_CONFIG_ITEMS)}).optional(),
    runtime: runtime.prefault({}),
    agent: agent.prefault({}),
});
export type V2Config = z.output<typeof v2Schema>;
export type V2Input = z.input<typeof v2Schema>;
