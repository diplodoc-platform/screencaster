import {z} from 'zod';

import {browserPolicySchema} from '../../browser/policy.js';
import {screenshotCapturePolicySchema} from '../../browser/capture/capture-policy.js';
import {SHA256_DIGEST_PATTERN} from '../../instruction/patterns.js';
import {MAX_SOURCE_BYTES} from '../../instruction/config.js';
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
    MAX_TASK_PARAMETERS_BYTES,
} from './config.js';

const nonempty = z
    .string()
    .min(1)
    .refine((value) => Boolean(value.trim()) && !value.includes('\0'));
const httpUrl = z
    .string()
    .url()
    .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    });
const origin = httpUrl.refine((value) => URL.canParse(value) && new URL(value).origin === value);
const hash = z.string().regex(SHA256_DIGEST_PATTERN).optional();
const file = z.strictObject({file: nonempty, sha256: hash});
const remote = z.strictObject({url: httpUrl, sha256: hash});
const format = z.enum(['markdown', 'html']).optional();
const options = z.record(z.string(), z.unknown());
const moduleAdapter = z.strictObject({module: nonempty, options: options.default({})});
const manifest = z.union([z.strictObject({inline: options}), z.strictObject({file: nonempty})]);
const task = z.strictObject({
    url: httpUrl,
    instruction: z.union([
        z.strictObject({
            text: nonempty.refine((value) => Buffer.byteLength(value) <= MAX_SOURCE_BYTES),
        }),
        file.extend({format}),
        remote.extend({format}),
    ]),
    parameters: options
        .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= MAX_TASK_PARAMETERS_BYTES)
        .optional(),
});
const adapters = z.strictObject({
    agent: z.strictObject({
        provider: z.enum(['codex', 'claude']),
        options: z.strictObject({executable: nonempty.optional()}).optional(),
    }),
    tools: z
        .array(
            z.union([
                moduleAdapter,
                z.strictObject({provider: z.literal('commands'), options: manifest}),
            ]),
        )
        .max(MAX_CONFIG_ITEMS)
        .optional(),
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
    sources: z
        .strictObject({allowedOrigins: z.array(origin).max(MAX_CONFIG_ITEMS).optional()})
        .optional(),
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
    task,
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
    harness: z
        .strictObject({
            skills: z
                .array(z.union([file, remote]))
                .max(MAX_CONFIG_ITEMS)
                .optional(),
        })
        .optional(),
    actions: z.strictObject({allow: z.array(nonempty).max(MAX_CONFIG_ITEMS)}).optional(),
    runtime: runtime.prefault({}),
    agent: agent.prefault({}),
});
export type V2Config = z.output<typeof v2Schema>;
export type V2Input = z.input<typeof v2Schema>;
