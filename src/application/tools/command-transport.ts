import {spawn} from 'node:child_process';
import path from 'node:path';
import {z} from 'zod';

import {trackProcessGroup} from '../../shared/process-group.js';
import {ENVIRONMENT_VARIABLE_PATTERN} from '../patterns.js';

import {MAX_COMMAND_BINDINGS, MAX_TOOL_RESULT_BYTES} from './config.js';
import {COMMAND_FAILED, COMMAND_OPTION_ARGUMENT} from './messages.js';
import {ToolError} from './registry.js';
import {
    COMMAND_HEADER_PATTERN,
    EXECUTABLE_PATH_PATTERN,
    PROHIBITED_HEADER_PATTERN,
} from './patterns.js';

const argument = z.object({arg: z.string().min(1)}).strict();
const secret = z.object({env: z.string().regex(ENVIRONMENT_VARIABLE_PATTERN)}).strict();
const value = z.union([z.string(), argument]);
const executable = z.string().min(1);
export const execSchema = z
    .object({
        executable,
        args: z.array(value).max(MAX_COMMAND_BINDINGS).default([]),
        stdin: value.optional(),
        env: z.record(z.string().regex(ENVIRONMENT_VARIABLE_PATTERN), secret).optional(),
    })
    .strict();

const httpUrl = z.url({protocol: z.regexes.httpProtocol});
const exactOrigin = httpUrl.refine((value) => URL.parse(value)?.origin === value);
const headers = z.record(
    z
        .string()
        .regex(COMMAND_HEADER_PATTERN)
        .refine((key) => !PROHIBITED_HEADER_PATTERN.test(key)),
    z.union([z.string(), secret]),
);
export const httpSchema = z
    .object({
        method: z.enum(['GET', 'HEAD', 'POST']),
        url: httpUrl,
        allowedOrigins: z.array(exactOrigin).min(1).max(MAX_COMMAND_BINDINGS),
        headers: headers.optional(),
        query: z.record(z.string(), value).optional(),
        // A read-only POST needs a separate exact endpoint grant from the host.
        postReadUrl: httpUrl.optional(),
        body: z.record(z.string(), value).optional(),
    })
    .strict();

type Binding = z.output<typeof value>;
type Args = Record<string, unknown>;
export type Transport = (signal: AbortSignal, owner?: string) => Promise<Record<string, unknown>>;
type BindTransport = (args: Args) => Transport;
type Environment = {
    directory: string;
    env: NodeJS.ProcessEnv;
    secrets: Set<string>;
    properties: Set<string>;
};
const responseSchema = z.record(z.string(), z.unknown());

function bind(v: Binding, context: Environment): (args: Args) => string {
    if (typeof v === 'string') return () => v;
    if (!context.properties.has(v.arg)) throw new Error(COMMAND_FAILED);
    return (args) => {
        const item = args[v.arg];
        if (!Object.hasOwn(args, v.arg) || !['string', 'number', 'boolean'].includes(typeof item))
            throw new Error(COMMAND_FAILED);
        return String(item);
    };
}
function resolveSecret(name: string, context: Environment) {
    const text = context.env[name];
    if (!Object.hasOwn(context.env, name) || !text) throw new Error(COMMAND_FAILED);
    context.secrets.add(text);
    return text;
}

function readBounded(stream: AsyncIterable<Uint8Array>, abort?: () => void) {
    return (async () => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream) {
            size += chunk.byteLength;
            if (size > MAX_TOOL_RESULT_BYTES) {
                abort?.();
                throw new Error(COMMAND_FAILED);
            }
            chunks.push(Buffer.from(chunk));
        }
        return responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    })();
}

export function prepareHttp(
    http: z.output<typeof httpSchema>,
    context: Environment,
): BindTransport {
    const target = new URL(http.url);
    if (
        !['http:', 'https:'].includes(target.protocol) ||
        target.username ||
        target.password ||
        target.hash ||
        !http.allowedOrigins.includes(target.origin)
    )
        throw new Error(COMMAND_FAILED);
    if (
        http.method === 'POST'
            ? http.postReadUrl !== http.url || target.search || http.query
            : http.postReadUrl || http.body
    )
        throw new Error(COMMAND_FAILED);
    const headers = new Headers();
    for (const [key, val] of Object.entries(http.headers ?? {})) {
        headers.set(key, typeof val === 'string' ? val : resolveSecret(val.env, context));
    }
    const query = Object.entries(http.query ?? {}).map(
        ([key, v]) => [key, bind(v, context)] as const,
    );
    const body = Object.entries(http.body ?? {}).map(
        ([key, v]) => [key, bind(v, context)] as const,
    );
    if (http.body) headers.set('content-type', 'application/json');
    return (args) => async (signal) => {
        const url = new URL(target);
        for (const [key, get] of query) url.searchParams.set(key, get(args));
        const response = await fetch(url, {
            method: http.method,
            headers,
            signal,
            redirect: 'error',
            credentials: 'omit',
            body: http.body
                ? JSON.stringify(Object.fromEntries(body.map(([key, get]) => [key, get(args)])))
                : undefined,
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error(COMMAND_FAILED);
        }
        return response.body ? readBounded(response.body) : {status: response.status};
    };
}

export function prepareExec(
    exec: z.output<typeof execSchema>,
    context: Environment,
): BindTransport {
    const executable = EXECUTABLE_PATH_PATTERN.test(exec.executable)
        ? path.resolve(context.directory, exec.executable)
        : exec.executable;
    const separator = exec.args.indexOf('--');
    const bindings = exec.args.map((v, index) => {
        const get = bind(v, context);
        if (typeof v === 'string' || (separator !== -1 && index > separator)) return get;
        return (args: Args) => {
            const text = get(args);
            if (text.startsWith('-')) throw new ToolError(COMMAND_OPTION_ARGUMENT);
            return text;
        };
    });
    const input = exec.stdin === undefined ? undefined : bind(exec.stdin, context);
    const env = Object.fromEntries(
        Object.entries(exec.env ?? {}).map(([key, val]) => [key, resolveSecret(val.env, context)]),
    );
    async function run(
        argv: string[],
        stdin: string | undefined,
        signal: AbortSignal,
        owner?: string,
    ) {
        signal.throwIfAborted();
        const child = spawn(executable, argv, {
            cwd: context.directory,
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            env: owner ? {...env, SCREENCASTER_OPERATION_ID: owner} : env,
            stdio: ['pipe', 'pipe', 'ignore'],
        });
        const stopGroup = trackProcessGroup(child);
        const stop = () => stopGroup('SIGKILL');
        signal.addEventListener('abort', stop, {once: true});
        const completion = new Promise<void>((resolve, reject) => {
            child.on('error', () => reject(new Error(COMMAND_FAILED)));
            child.once('close', (code) =>
                code === 0 ? resolve() : reject(new Error(COMMAND_FAILED)),
            );
        });
        child.stdin.on('error', stop);
        child.stdin.end(stdin);
        try {
            const [result] = await Promise.all([readBounded(child.stdout, stop), completion]);
            signal.throwIfAborted();
            return result;
        } catch {
            stop();
            await completion.catch(() => {});
            throw new Error(COMMAND_FAILED);
        } finally {
            signal.removeEventListener('abort', stop);
        }
    }
    return (args) => {
        const argv = bindings.map((get) => get(args));
        const stdin = input?.(args);
        return (signal, owner) => run(argv, stdin, signal, owner);
    };
}
