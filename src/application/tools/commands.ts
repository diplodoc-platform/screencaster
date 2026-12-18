import type {ProviderContext} from './contracts.js';

import fs from 'node:fs/promises';
import path from 'node:path';
import {parseDocument} from 'yaml';
import {z} from 'zod';

import {sanitizeForModel} from '../../shared/sanitize-for-model.js';

import {toolMetadataSchema} from './contracts.js';
import {execSchema, httpSchema, prepareExec, prepareHttp} from './command-transport.js';
import {CommandSession, hash} from './command-session.js';
import {
    DEFAULT_COMMAND_TIMEOUT_MS,
    MAX_COMMAND_BINDINGS,
    MAX_COMMAND_MANIFEST_BYTES,
    MAX_COMMAND_TIMEOUT_MS,
    MAX_PROVIDER_TOOLS,
} from './config.js';
import {COMMAND_FAILED, COMMAND_UNCONFIRMED} from './messages.js';
import {ToolError} from './registry.js';

const metadata = toolMetadataSchema.extend({
    timeoutMs: z
        .number()
        .int()
        .positive()
        .max(MAX_COMMAND_TIMEOUT_MS)
        .default(DEFAULT_COMMAND_TIMEOUT_MS),
    resultFields: z.array(z.string().min(1)).min(1).max(MAX_COMMAND_BINDINGS),
});
const manifestSchema = z
    .object({
        version: z.literal(1),
        tools: z
            .array(
                z.union([
                    metadata.extend({effect: z.literal('read'), http: httpSchema}),
                    metadata.extend({effect: z.literal('read'), exec: execSchema}),
                    metadata.extend({
                        effect: z.literal('mutation'),
                        exec: execSchema,
                        check: execSchema,
                        cleanup: execSchema,
                    }),
                ]),
            )
            .min(1)
            .max(MAX_PROVIDER_TOOLS),
    })
    .strict();

async function loadFile(file: string) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MAX_COMMAND_MANIFEST_BYTES) throw new Error(COMMAND_FAILED);
    const data = await fs.readFile(file, 'utf8');
    if (Buffer.byteLength(data) > MAX_COMMAND_MANIFEST_BYTES) throw new Error(COMMAND_FAILED);
    if (path.extname(file) === '.json') return JSON.parse(data);
    if (!['.yaml', '.yml'].includes(path.extname(file))) throw new Error(COMMAND_FAILED);
    const document = parseDocument(data, {strict: true, uniqueKeys: true});
    if (document.errors.length || document.warnings.length) throw new Error(COMMAND_FAILED);
    return document.toJS({maxAliasCount: 0});
}

export async function loadCommands(
    options: {inline: Record<string, unknown>} | {file: string},
    context: ProviderContext,
) {
    const file = 'file' in options ? path.resolve(context.baseDirectory, options.file) : undefined;
    const directory = file ? path.dirname(file) : context.baseDirectory;
    const source =
        'inline' in options
            ? options.inline
            : await loadFile(path.resolve(context.baseDirectory, options.file));
    if (Buffer.byteLength(JSON.stringify(source)) > MAX_COMMAND_MANIFEST_BYTES)
        throw new Error(COMMAND_FAILED);
    const manifest = manifestSchema.parse(source);
    const session = new CommandSession(
        context.directory,
        hash(JSON.stringify([directory, manifest])),
    );
    const tools = manifest.tools.map((spec) => {
        const {name, description, phase, effect, inputSchema} = spec;
        const secrets = new Set<string>();
        const environment = {
            directory,
            env: context.env,
            secrets,
            properties: new Set(Object.keys(inputSchema.properties ?? {})),
        };
        const bindTransport =
            'http' in spec
                ? prepareHttp(spec.http, environment)
                : prepareExec(spec.exec, environment);
        if (spec.effect === 'mutation') {
            if (!context.allowMutations) throw new Error(COMMAND_FAILED);
            const lifecycle = {...environment, properties: new Set<string>()};
            session.register(name, {
                check: prepareExec(spec.check, lifecycle)({}),
                cleanup: prepareExec(spec.cleanup, lifecycle)({}),
                timeoutMs: spec.timeoutMs,
            });
        }
        const invoke = async (args: Record<string, unknown>, signal: AbortSignal) => {
            // Resolve argv before writing a pending receipt for a mutation.
            const transport = bindTransport(args);
            const execute = async (owner?: string) => {
                const active = AbortSignal.any([signal, AbortSignal.timeout(spec.timeoutMs)]);
                const payload = await transport(active, owner);
                if (owner && payload.owner !== owner) throw new ToolError(COMMAND_UNCONFIRMED);
                const entries = spec.resultFields.map((field) => {
                    if (!Object.hasOwn(payload, field)) throw new Error(COMMAND_FAILED);
                    return [field, payload[field]];
                });
                const text = sanitizeForModel(JSON.stringify(Object.fromEntries(entries)));
                for (const secret of secrets)
                    if (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)))
                        throw new Error(COMMAND_FAILED);
                if (owner && text.includes(owner)) throw new Error(COMMAND_FAILED);
                return text;
            };
            if (effect === 'read') return JSON.parse(await execute());
            const run = context.current();
            const step = run.manifest.steps.find((s) => s.status === 'running');
            if (!step || run.manifest.unresolvedActions.length)
                throw new ToolError(COMMAND_UNCONFIRMED);
            await run.flush();
            return JSON.parse(await session.execute(name, step.id, args, execute));
        };
        return {name, description, phase, effect, inputSchema, invoke};
    });
    return {tools, close: () => session.close()};
}
