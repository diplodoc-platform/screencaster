#!/usr/bin/env node
// Synthetic agent CLI. Exercise the installed relay and real JSON-RPC tool calls.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createInterface} from 'node:readline';

const replyLine = (line) => process.stdout.write(line + '\n');
const args = process.argv.slice(2);
const codex = process.argv[1].endsWith('codex.mjs');
if (args.includes('--version')) {
    replyLine(codex ? 'codex-cli 0.172.0' : '2.1.204 (Claude Code)');
} else if (args.includes('--help')) {
    replyLine(
        codex
            ? '--ignore-user-config --ephemeral --skip-git-repo-check --sandbox --json --config --disable'
            : '--print --output-format --verbose --tools --allowedTools --permission-mode --strict-mcp-config --mcp-config --no-session-persistence --setting-sources --disable-slash-commands --no-chrome',
    );
} else if (args.includes('status')) {
    replyLine(JSON.stringify({loggedIn: true}));
} else {
    await run();
}

async function connection() {
    function option(key) {
        const prefix = 'mcp_servers.screencaster.' + key + '=';
        return JSON.parse(args.find((arg) => arg.startsWith(prefix)).slice(prefix.length));
    }
    if (codex)
        return {
            command: option('command'),
            args: option('args'),
            env: {TMPDIR: option('env.TMPDIR')},
        };
    const config = await readFile(args[args.indexOf('--mcp-config') + 1], 'utf8');
    return JSON.parse(config).mcpServers.screencaster;
}

async function run() {
    let prompt = '';
    for await (const chunk of process.stdin) prompt += chunk.toString();
    assert(prompt.includes('prepared autonomous run'));
    const data = JSON.parse(prompt.trim().split('\n').at(-1));
    assert.equal(data.screenshotsRequired, true);
    const mcp = await connection();
    assert.equal(mcp.command, process.execPath);
    assert.equal(mcp.args.length, 2);
    assert(path.isAbsolute(mcp.args[0]));
    assert(mcp.args[0].endsWith(path.join('server', 'mcp', 'relay.js')));
    assert(path.isAbsolute(mcp.env.TMPDIR));
    const child = spawn(mcp.command, mcp.args, {env: mcp.env, stdio: ['pipe', 'pipe', 'inherit']});
    const closed = once(child, 'close');
    const replies = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    let id = 0;
    const send = (message) =>
        child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
    async function request(method, params, rejected = false) {
        send({id: ++id, method, params});
        const reply = JSON.parse((await replies.next()).value);
        assert.equal(reply.id, id);
        assert(!reply.error);
        assert.equal(Boolean(reply.result.isError), rejected);
        return reply.result;
    }
    const tool = (name, input, rejected) =>
        request('tools/call', {name, arguments: input}, rejected);
    try {
        await request('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: {name: 'fixture', version: '1'},
        });
        send({method: 'notifications/initialized'});
        const {tools} = await request('tools/list', {});
        assert(!tools.some((t) => t.name === 'screencaster_open'));
        assert(tools.some((t) => t.name === 'screencaster_screenshot'));
        const step = {
            id: 1,
            sourceQuote: data.instruction,
            actionText: 'Observe',
            expectedResult: 'Visible heading',
            screenshots: ['heading'],
        };
        await tool('screencaster_plan', {plan: {sourceSha256: data.sourceSha256, steps: [step]}});
        await tool('screencaster_step', {id: 1});
        const snap = await tool('browser_snapshot', {});
        assert(JSON.stringify(snap).includes('Screencaster fixture'));
        if (data.parameters.scenario === 'retry') {
            await tool('screencaster_screenshot', {name: 'heading.png'}, true);
        }
        if (data.parameters.scenario !== 'missing') {
            const shot = await tool('screencaster_screenshot', {name: 'heading'});
            assert(
                shot.content.some(
                    (entry) => entry.type === 'image' && entry.mimeType === 'image/png',
                ),
            );
        }
        await tool('screencaster_step', {
            status: 'success',
            evidence: 'Screencaster fixture visible',
        });
    } finally {
        child.stdin.end();
        const [code] = await closed;
        assert.equal(code, 0);
    }
    const failed = data.parameters.scenario === 'refusal';
    const usage = {input_tokens: 1, output_tokens: 2};
    const result = codex
        ? {type: 'turn.completed', usage}
        : {
              type: 'result',
              subtype: failed ? 'error_during_execution' : 'success',
              is_error: failed,
              usage,
          };
    replyLine(JSON.stringify(result));
}
