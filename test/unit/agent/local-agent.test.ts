import type {LocalAgentOptions} from '../../../src/agent/local-agent.js';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {prepareLocalAgent} from '../../../src/agent/local-agent.js';
import {runProcess} from '../../../src/agent/local/process.js';
import {AgentEvents} from '../../../src/agent/local/protocol.js';
import {
    CLAUDE_ENVIRONMENT_KEYS,
    CLAUDE_FLAGS,
    CODEX_FLAGS,
    MAX_AGENT_EVENT_BYTES,
} from '../../../src/agent/local/config.js';

let directory: string;
const controller = new AbortController();
const input = {
    prompt: 'private synthetic task',
    signal: controller.signal,
    mcp: {command: process.execPath, args: ['test bridge.mjs', 'quoted "argument"']},
};

beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'screencaster-agent-'));
    for (const key of CLAUDE_ENVIRONMENT_KEYS) vi.stubEnv(key, undefined);
});
afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(directory, {force: true, recursive: true});
});

async function fixture(
    provider: LocalAgentOptions['provider'],
    run: string,
    options: {version?: string; help?: string; authenticated?: boolean} = {},
) {
    const codex = provider === 'codex';
    const version = options.version ?? (codex ? 'codex-cli 0.172.0' : '2.1.204 (Claude Code)');
    const help = options.help ?? (codex ? CODEX_FLAGS : CLAUDE_FLAGS).join(' ');
    const executable = path.join(directory, provider + '.mjs');
    await fs.writeFile(
        executable,
        `#!/usr/bin/env node
import fs from 'node:fs/promises';
const args=process.argv.slice(2);
if(args[0]==='--version'){console.log(${JSON.stringify(version)});}
else if(args.includes('--help')){console.log(${JSON.stringify(help)});}
else if(args[0]==='auth'||args[0]==='login'){
    console.log(JSON.stringify({loggedIn:${options.authenticated !== false},private:'synthetic-diagnostic'}));
    process.exitCode=${codex && options.authenticated === false ? 1 : 0};
}else{
    let prompt='';
    for await(const piece of process.stdin)prompt+=piece;
    ${run}
}`,
        {mode: 0o700},
    );
    return {provider, cwd: directory, signal: controller.signal, executable};
}

describe.skipIf(process.platform === 'win32')('local CLI processes', () => {
    it.each([0, 1])('stops background descendants after exit code %i', async (code) => {
        const script = `
            const {spawn} = require('node:child_process');
            const worker = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], {stdio: 'ignore'});
            worker.unref();
            console.log(worker.pid);
            process.exitCode = ${code};
        `;
        const signal = AbortSignal.timeout(3000);
        const chunks: Buffer[] = [];
        const success = await runProcess(
            {provider: 'codex', executable: process.execPath, cwd: directory, signal},
            {args: ['-e', script], signal, limit: 1024, receive: (chunk) => chunks.push(chunk)},
        );
        expect(success).toBe(code === 0);
        const pid = Number(Buffer.concat(chunks).toString('utf8'));
        expect(pid).toBeGreaterThan(0);
        await vi.waitFor(() => {
            expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({code: 'ESRCH'}));
        });
    });

    it.each(['codex', 'claude'] as const)(
        'uses isolated MCP settings, a private stdin prompt and structured %s events',
        async (provider) => {
            vi.stubEnv('UNRELATED_AGENT_SECRET', 'hidden');
            const options = await fixture(
                provider,
                `
            const file=args[args.indexOf('--mcp-config')+1];
            const connection=args.includes('--mcp-config')?JSON.parse(await fs.readFile(file,'utf8')).mcpServers.screencaster:
            Object.fromEntries(args.filter(s=>s.startsWith('mcp_servers.screencaster.')).map(s=>[s.slice(25,s.indexOf('=')),JSON.parse(s.slice(s.indexOf('=')+1))]));
            const mode=args.includes('--mcp-config')?(await fs.stat(file)).mode&0o777:undefined;
            await fs.writeFile('event.json',JSON.stringify({args,connection,prompt,mode,secret:process.env.UNRELATED_AGENT_SECRET}));
            console.log('{"type":"progress"}');
            console.log(JSON.stringify({type:${JSON.stringify(provider === 'codex' ? 'turn.completed' : 'result')},subtype:'success',is_error:false,usage:{input_tokens:4,output_tokens:2}}));
        `,
            );
            const agent = await prepareLocalAgent(options);
            expect(await agent.run(input)).toEqual({
                success: true,
                usage: {inputTokens: 4, outputTokens: 2},
            });
            const observed = JSON.parse(
                await fs.readFile(path.join(directory, 'event.json'), 'utf8'),
            );
            expect(observed.prompt).toBe(input.prompt);
            expect(observed.args.join(' ')).not.toContain(input.prompt);
            expect(observed).not.toHaveProperty('secret');
            expect(observed.connection).toMatchObject(input.mcp);
            if (provider === 'codex') {
                expect(observed.args).toEqual(
                    expect.arrayContaining([
                        'exec',
                        '--json',
                        '--ephemeral',
                        '--ignore-user-config',
                        'shell_tool',
                        'read-only',
                    ]),
                );
                expect(observed.connection.required).toBe(true);
            } else {
                expect(observed.args).toEqual(
                    expect.arrayContaining([
                        '--strict-mcp-config',
                        '--no-session-persistence',
                        'dontAsk',
                        'mcp__screencaster__*',
                    ]),
                );
                expect(observed.args[observed.args.indexOf('--tools') + 1]).toBe('');
                expect(observed.mode).toBe(0o600);
                expect(
                    (await fs.readdir(directory)).some((name) => name.startsWith('.screencaster-')),
                ).toBe(false);
            }
        },
    );
    it('rejects missing executables, incompatible flags, incompatible versions and logged-out agents', async () => {
        await expect(
            prepareLocalAgent({
                provider: 'claude',
                executable: path.join(directory, 'missing'),
                signal: controller.signal,
                cwd: directory,
            }),
        ).rejects.toThrow('unavailable');
        for (const provider of ['codex', 'claude'] as const) {
            for (const settings of [
                {version: 'unknown'},
                {help: 'only --json'},
                {authenticated: false},
            ]) {
                const options = await fixture(
                    provider,
                    "throw new Error('never call model')",
                    settings,
                );
                await expect(prepareLocalAgent(options)).rejects.toThrow(
                    'authenticated' in settings ? 'authentication' : 'Unsupported',
                );
            }
        }
    });
    it('refuses malformed events without forwarding child diagnostics', async () => {
        const options = await fixture(
            'codex',
            "console.log('private-diagnostic');console.error('private-error')",
        );
        const agent = await prepareLocalAgent(options);
        await expect(agent.run(input)).rejects.toThrow(
            /^Local agent returned an invalid event stream$/,
        );
    });
    it('requires both a successful terminal event and a clean exit', async () => {
        const options = await fixture(
            'codex',
            `console.log('{"type":"turn.completed"}');process.exitCode=1;`,
        );
        const agent = await prepareLocalAgent(options);
        expect(await agent.run(input)).toEqual({success: false});
    });
    it('cancels a running process, waits for shutdown and removes temporary config', async () => {
        const options = await fixture(
            'claude',
            `
            process.on('SIGTERM',async()=>{await fs.writeFile('stopped','yes');process.exit(0)});
            await fs.writeFile('ready','yes');
            setInterval(()=>{},1000);
        `,
        );
        const agent = await prepareLocalAgent(options);
        const control = new AbortController();
        const active = agent.run({...input, signal: control.signal});
        try {
            await vi.waitFor(
                async () =>
                    expect(await fs.readFile(path.join(directory, 'ready'), 'utf8')).toBe('yes'),
                {timeout: 3000},
            );
        } finally {
            control.abort();
        }
        await expect(active).rejects.toThrow('cancelled');
        expect(await fs.readFile(path.join(directory, 'stopped'), 'utf8')).toBe('yes');
        expect(
            (await fs.readdir(directory)).some((name) => name.startsWith('.screencaster-')),
        ).toBe(false);
        await expect(agent.run({...input, signal: control.signal})).rejects.toThrow('cancelled');
    });
});

it('parses split UTF-8 events and rejects malformed, failed or missing final events', () => {
    const split = new AgentEvents('codex');
    for (const byte of Buffer.from('{"type":"progress","text":"語"}\r\n{"type":"turn.completed"}'))
        split.receive(Buffer.from([byte]));
    expect(split.result(true).success).toBe(true);
    for (const event of [
        '{"type":"progress"}',
        '{"type":"turn.failed"}\n{"type":"turn.completed"}',
        '{"type":"result","subtype":"success","is_error":false}',
    ]) {
        const stream = new AgentEvents('codex');
        stream.receive(Buffer.from(event));
        expect(stream.result(true).success).toBe(false);
    }
    const failed = new AgentEvents('claude');
    failed.receive(Buffer.from('{"type":"result","subtype":"error","is_error":true}'));
    expect(failed.result(true).success).toBe(false);
    const denied = new AgentEvents('claude');
    denied.receive(
        Buffer.from(
            '{"type":"result","subtype":"success","is_error":false,"permission_denials":[{}]}',
        ),
    );
    expect(denied.result(true).success).toBe(false);
    expect(() => new AgentEvents('codex').receive(Buffer.alloc(MAX_AGENT_EVENT_BYTES + 1))).toThrow(
        'invalid event stream',
    );
});
