import type {Socket} from 'node:net';
import type {ToolDispatcher} from '../../application/tools/index.js';

import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {
    CallToolRequestSchema,
    ErrorCode,
    ListToolsRequestSchema,
    McpError,
} from '@modelcontextprotocol/sdk/types.js';

import {TOOL_CANCELLED, TOOL_FAILED} from '../../application/tools/messages.js';
import {MCP_IDENTITY} from '../../shared/metadata.js';

// No listening TCP port. A fresh private directory (or an unguessable named pipe on Windows)
// ties agent reconnects to the same selection, budget, receipts and run.
export async function openLocalBridge(dispatcher: ToolDispatcher) {
    const directory = await mkdtemp(path.join(tmpdir(), 'sc-'));
    const address =
        process.platform === 'win32'
            ? '\\\\.\\pipe\\screencaster-' + randomUUID()
            : path.join(directory, 'mcp');
    const clients = new Map<Socket, Promise<void>>();
    const active = new Set<Promise<unknown>>();
    let closed = false;
    let failed = false;
    function markFailed() {
        failed = true;
    }

    async function dispatch<T>(invoke: () => T | Promise<T>) {
        if (closed) throw new McpError(ErrorCode.ConnectionClosed, TOOL_CANCELLED);
        const operation = Promise.resolve().then(invoke);
        active.add(operation);
        try {
            // A tool can reject an argument and let the agent retry. Only unexpected
            // exceptions indicate a bridge failure, and their details stay private.
            return await operation;
        } catch {
            failed = true;
            throw new McpError(ErrorCode.InternalError, TOOL_FAILED);
        } finally {
            active.delete(operation);
        }
    }

    const listener = createServer((socket) => {
        if (closed) {
            socket.destroy();
            return;
        }
        const server = new Server(MCP_IDENTITY, {capabilities: {tools: {}}});
        server.onerror = markFailed;
        socket.on('error', () => socket.destroy());
        const disconnected = new Promise<void>((resolve) => socket.once('close', () => resolve()));
        server.setRequestHandler(ListToolsRequestSchema, () =>
            dispatch(() => ({tools: dispatcher.listTools()})),
        );
        server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
            dispatch(() =>
                dispatcher.callTool(
                    request.params.name,
                    request.params.arguments ?? {},
                    extra.signal,
                ),
            ),
        );
        const transport = new StdioServerTransport(socket, socket);
        transport.onclose = () => socket.destroy();
        const connected = server.connect(transport).catch(() => {
            failed = true;
            socket.destroy();
        });
        // A relay may disconnect before the runner starts shutting down. Keep the
        // connection registered until the SDK has cancelled its request signals.
        const disposed = disconnected
            .then(async () => {
                await connected;
                await server.close();
            })
            .catch(markFailed)
            .finally(() => {
                clients.delete(socket);
            });
        clients.set(socket, disposed);
    });
    try {
        listener.listen(address);
        await once(listener, 'listening');
    } catch (error) {
        listener.close();
        await rm(directory, {force: true, recursive: true});
        throw error;
    }
    listener.on('error', markFailed);
    async function close() {
        closed = true;
        const stopped = new Promise<void>((resolve, reject) =>
            listener.close((error) => (error ? reject(error) : resolve())),
        );
        for (const socket of clients.keys()) socket.destroy();
        try {
            await stopped;
        } finally {
            await Promise.all(clients.values());
            // SDK cancellation is cooperative. Handlers can still be flushing
            // receipts after their transports have closed.
            await Promise.allSettled(active);
            await rm(directory, {force: true, recursive: true});
        }
    }
    let closing: Promise<void> | undefined;
    return {
        mcp: {
            command: process.execPath,
            args: [fileURLToPath(new URL('./relay.js', import.meta.url)), address],
        },
        get failed() {
            return failed;
        },
        close() {
            closing ??= close();
            return closing;
        },
    };
}
