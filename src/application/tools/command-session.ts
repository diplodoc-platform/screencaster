import type {Transport} from './command-transport.js';

import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {z} from 'zod';

import {readJson, writePrivateJson} from '../../shared/private-files.js';

import {HASH_PATTERN} from './patterns.js';
import {COMMAND_CLEANUP_FAILED, COMMAND_UNCONFIRMED} from './messages.js';
import {ToolError} from './registry.js';

const receipt = z
    .object({
        id: z.string().regex(HASH_PATTERN),
        tool: z.string(),
        owner: z.uuid(),
        state: z.enum(['pending', 'confirmed', 'cleaning', 'cleaned']),
        result: z.string().optional(),
    })
    .strict();
const journal = z
    .object({
        version: z.literal(1),
        manifest: z.string().regex(HASH_PATTERN),
        operations: z.array(receipt),
    })
    .strict();

type Operation = z.infer<typeof receipt>;
export type Ownership = {check: Transport; cleanup: Transport; timeoutMs: number};

export function hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
}

// Persisted operation IDs use UTF-16 code unit order across all host locales.
function compareKeys(left: string, right: string) {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

// Never store provider options, raw results or arguments in the recovery file.
export class CommandSession {
    private readonly file: string;
    private readonly operations: Operation[] = [];
    private readonly handlers = new Map<string, Ownership>();
    private readonly manifest: string;

    constructor(directory: string, manifest: string) {
        this.manifest = manifest;
        this.file = path.join(directory, 'commands-' + manifest + '.json');
        if (existsSync(this.file)) {
            const saved = journal.parse(readJson(this.file));
            if (saved.manifest !== manifest) throw new ToolError(COMMAND_UNCONFIRMED);
            this.operations = saved.operations;
        }
    }

    register(name: string, ownership: Ownership) {
        this.handlers.set(name, ownership);
    }

    async execute(
        tool: string,
        step: number,
        args: Record<string, unknown>,
        apply: (owner: string) => Promise<string>,
    ) {
        const id = hash(
            JSON.stringify([tool, step, args], (_key, v) =>
                v && typeof v === 'object' && !Array.isArray(v)
                    ? Object.fromEntries(
                          Object.keys(v)
                              .sort(compareKeys)
                              .map((key) => [key, v[key]]),
                      )
                    : v,
            ),
        );
        const found = this.operations.find((entry) => entry.id === id);
        if (found?.state === 'confirmed' && found.result !== undefined) return found.result;
        if (
            found ||
            this.operations.some((entry) => entry.state === 'pending' || entry.state === 'cleaning')
        )
            throw new ToolError(COMMAND_UNCONFIRMED);
        const operation: Operation = {id, tool, owner: randomUUID(), state: 'pending'};
        this.operations.push(operation);
        this.flush();
        try {
            const result = await apply(operation.owner);
            operation.result = result;
            operation.state = 'confirmed';
            this.flush();
            return result;
        } catch {
            operation.state = 'pending';
            throw new ToolError(COMMAND_UNCONFIRMED);
        }
    }

    async close() {
        let failed = false;
        for (const entry of [...this.operations].reverse()) {
            if (entry.state === 'cleaned') continue;
            try {
                const handler = this.handlers.get(entry.tool);
                if (!handler) throw new ToolError(COMMAND_CLEANUP_FAILED);
                const signal = AbortSignal.timeout(handler.timeoutMs);
                const inspect = async () => {
                    const response = await handler.check({}, signal, entry.owner);
                    if (response.owner !== entry.owner) throw new ToolError(COMMAND_CLEANUP_FAILED);
                    return response.state;
                };
                const state = await inspect();
                if (state === 'owned' && entry.state !== 'cleaning') {
                    entry.state = 'cleaning';
                    this.flush();
                    await handler.cleanup({}, signal, entry.owner);
                    if ((await inspect()) !== 'absent') throw new ToolError(COMMAND_CLEANUP_FAILED);
                } else if (state !== 'absent' || entry.state === 'pending') {
                    throw new ToolError(COMMAND_CLEANUP_FAILED);
                }
                entry.state = 'cleaned';
                this.flush();
            } catch {
                failed = true;
            }
        }
        if (failed) throw new ToolError(COMMAND_CLEANUP_FAILED);
    }

    private flush() {
        writePrivateJson(this.file, {
            version: 1,
            manifest: this.manifest,
            operations: this.operations,
        });
    }
}
