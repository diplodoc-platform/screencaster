import type {ToolDispatcher} from '../../../src/application/tools/index.js';

import {once} from 'node:events';
import {connect} from 'node:net';
import {createInterface} from 'node:readline';
import {setImmediate} from 'node:timers/promises';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {ErrorCode} from '@modelcontextprotocol/sdk/types.js';
import {afterEach, expect, it, vi} from 'vitest';

import {openLocalBridge} from '../../../src/server/mcp/local-bridge.js';
import {relayEndpoint} from '../../../src/server/mcp/relay-endpoint.js';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
    vi.restoreAllMocks();
});

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return {resolve, promise};
}

async function fixture(overrides: Partial<ToolDispatcher> = {}) {
    const bridge = await openLocalBridge({
        selection: {source: 'baseline', names: []},
        calls: 0,
        exhausted: false,
        listTools: () => [],
        callTool: async () => ({content: []}),
        close: async () => {},
        ...overrides,
    });
    cleanup.push(bridge.close);
    const {address} = relayEndpoint(bridge.mcp.args[1]);
    const socket = connect({path: address});
    cleanup.push(() => {
        socket.destroy();
    });
    await once(socket, 'connect');
    const replies = createInterface({input: socket})[Symbol.asyncIterator]();
    let id = 0;
    function send(method: string, params = {}) {
        socket.write(JSON.stringify({jsonrpc: '2.0', id: ++id, method, params}) + '\n');
    }
    async function request(method: string, params = {}) {
        send(method, params);
        const line = await replies.next();
        if (line.done) throw new Error('Bridge closed before replying');
        const reply = JSON.parse(line.value);
        expect(reply.id).toBe(id);
        return reply;
    }
    const initialized = await request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: {name: 'bridge-test', version: '1'},
    });
    expect(initialized.result.capabilities).toEqual({tools: {}});
    socket.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return {bridge, socket, request, send};
}

it.each([
    undefined,
    '',
    '8080',
    'http://localhost',
    '/tmp/socket',
    '../socket',
    String.raw`\\.\pipe\other`,
])('rejects relay destinations supplied as session IDs (%s)', (input) => {
    expect(() => relayEndpoint(input)).toThrow('Invalid local relay session');
});

it('gives each run a distinct private endpoint without passing its address to the agent', async () => {
    const a = await fixture();
    const b = await fixture();
    const id = a.bridge.mcp.args[1];
    const endpoint = relayEndpoint(id);
    expect(endpoint.address).not.toContain(id);
    expect(endpoint.address).not.toEqual(relayEndpoint(b.bridge.mcp.args[1]).address);
    expect(() => relayEndpoint(id + '/other')).toThrow('Invalid local relay session');
});

it('preserves the tool definitions and schemas supplied by the dispatcher', async () => {
    const tool = {
        name: 'snapshot',
        description: 'Read the page',
        inputSchema: {type: 'object' as const, additionalProperties: false},
    };
    const {request} = await fixture({listTools: () => [tool]});
    expect((await request('tools/list')).result.tools).toEqual([tool]);
});

it('allows the agent to correct a rejected tool call', async () => {
    const {bridge, request} = await fixture({
        callTool: async (name) => ({isError: name === 'unknown', content: []}),
    });
    expect((await request('tools/call', {name: 'unknown'})).result.isError).toBe(true);
    expect((await request('tools/call', {name: 'snapshot'})).result.isError).toBe(false);
    await bridge.close();
    expect(bridge.failed).toBe(false);
});

it.each(['tools/call', 'tools/list'])(
    'marks %s exceptions as fatal without returning diagnostics',
    async (method) => {
        const fail = () => {
            throw new Error('private diagnostic');
        };
        const {bridge, request} = await fixture({callTool: async () => fail(), listTools: fail});
        const reply = await request(method, method === 'tools/call' ? {name: 'snapshot'} : {});
        expect(reply.error.code).toBe(ErrorCode.InternalError);
        expect(JSON.stringify(reply)).not.toContain('private diagnostic');
        expect(bridge.failed).toBe(true);
    },
);

it('cancels outstanding calls and waits for their final work on shutdown', async () => {
    const started = deferred();
    const cancelled = deferred();
    const release = deferred();
    const {bridge, send} = await fixture({
        callTool: async (_name, _args, signal) => {
            signal?.addEventListener('abort', cancelled.resolve);
            started.resolve();
            await release.promise;
            throw new Error('late failure');
        },
    });
    cleanup.push(release.resolve);
    send('tools/call', {name: 'snapshot'});
    await started.promise;
    const closing = bridge.close();
    expect(bridge.close()).toBe(closing);
    const finished = vi.fn();
    const done = closing.then(finished);
    await cancelled.promise;
    await setImmediate();
    expect(finished).not.toHaveBeenCalled();
    release.resolve();
    await done;
    expect(bridge.failed).toBe(true);
});

it('joins the SDK shutdown even when the relay has already disconnected', async () => {
    const started = deferred();
    const release = deferred();
    const close = McpServer.prototype.close;
    vi.spyOn(McpServer.prototype, 'close').mockImplementation(async function (this: McpServer) {
        await close.call(this);
        started.resolve();
        await release.promise;
        throw new Error('shutdown failed');
    });
    const {bridge, socket} = await fixture();
    cleanup.push(release.resolve);
    socket.end();
    await started.promise;
    const finished = vi.fn();
    const done = bridge.close().then(finished);
    await setImmediate();
    expect(finished).not.toHaveBeenCalled();
    release.resolve();
    await done;
    expect(bridge.failed).toBe(true);
});
