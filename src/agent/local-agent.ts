import type {LocalAgentOptions} from './local/process.js';
import type {LocalAgentResult} from './local/protocol.js';

import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

import {PRIVATE_FILE_MODE} from '../shared/config.js';

import {AgentError, runProcess} from './local/process.js';
import {AgentEvents} from './local/protocol.js';
import {CLAUDE_VERSION_PATTERN, CODEX_VERSION_PATTERN} from './local/patterns.js';
import {
    CLAUDE_FLAGS,
    CODEX_FLAGS,
    MAX_AGENT_PROMPT_BYTES,
    MAX_AGENT_STREAM_BYTES,
    PROBE_OUTPUT_BYTES,
    PROBE_TIMEOUT_MS,
} from './local/config.js';
import {
    AGENT_CANCELLED,
    AGENT_INPUT_LIMIT,
    AUTH_REQUIRED,
    INCOMPATIBLE_AGENT,
    MCP_CONFIG_FAILED,
} from './local/messages.js';

export type {LocalAgentOptions, LocalAgentResult};

export type LocalAgentInput = {
    prompt: string;
    mcp: {command: string; args: string[]; env?: {TMPDIR: string}};
    signal: AbortSignal;
};

export type LocalAgent = {
    run: (input: LocalAgentInput) => Promise<LocalAgentResult>;
};

async function probe(options: LocalAgentOptions, args: string[]) {
    const chunks: Buffer[] = [];
    const ok = await runProcess(options, {
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
        args,
        limit: PROBE_OUTPUT_BYTES,
        receive: (chunk) => chunks.push(chunk),
    });
    return ok ? Buffer.concat(chunks).toString('utf8').trim() : undefined;
}

async function checkAgent(options: LocalAgentOptions) {
    const codex = options.provider === 'codex';
    const version = await probe(options, ['--version']);
    const pattern = codex ? CODEX_VERSION_PATTERN : CLAUDE_VERSION_PATTERN;
    if (!version || !pattern.test(version)) throw new AgentError(INCOMPATIBLE_AGENT);
    const help = await probe(options, codex ? ['exec', '--help'] : ['--help']);
    if (!help || !(codex ? CODEX_FLAGS : CLAUDE_FLAGS).every((flag) => help.includes(flag)))
        throw new AgentError(INCOMPATIBLE_AGENT);
    const status = await probe(options, codex ? ['login', 'status'] : ['auth', 'status', '--json']);
    if (status === undefined) throw new AgentError(AUTH_REQUIRED);
    if (!codex) {
        try {
            if (JSON.parse(status)?.loggedIn === true) return;
        } catch {
            /* Authentication diagnostics are never forwarded. */
        }
        throw new AgentError(AUTH_REQUIRED);
    }
}

function codexArgs(mcp: LocalAgentInput['mcp']) {
    return [
        'exec',
        '--json',
        '--ephemeral',
        '--ignore-user-config',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '--disable',
        'shell_tool',
        '--disable',
        'plugins',
        '--disable',
        'apps',
        '--disable',
        'multi_agent',
        '-c',
        'web_search="disabled"',
        '-c',
        'mcp_servers.screencaster.required=true',
        '-c',
        'mcp_servers.screencaster.command=' + JSON.stringify(mcp.command),
        '-c',
        'mcp_servers.screencaster.args=' + JSON.stringify(mcp.args),
        ...(mcp.env
            ? ['-c', 'mcp_servers.screencaster.env.TMPDIR=' + JSON.stringify(mcp.env.TMPDIR)]
            : []),
        '-',
    ];
}

function claudeArgs(config: string) {
    return [
        '--print',
        '--verbose',
        '--output-format',
        'stream-json',
        '--no-session-persistence',
        '--tools',
        '',
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        'mcp__screencaster__*',
        '--disable-slash-commands',
        '--setting-sources',
        'project',
        '--no-chrome',
        '--strict-mcp-config',
        '--mcp-config',
        config,
    ];
}

async function execute(options: LocalAgentOptions, input: LocalAgentInput, args: string[]) {
    const events = new AgentEvents(options.provider);
    const ok = await runProcess(options, {
        signal: AbortSignal.any([options.signal, input.signal]),
        args,
        input: input.prompt,
        limit: MAX_AGENT_STREAM_BYTES,
        receive: (chunk) => events.receive(chunk),
    });
    return events.result(ok);
}

async function runAgent(options: LocalAgentOptions, input: LocalAgentInput) {
    if (options.signal.aborted || input.signal.aborted) throw new AgentError(AGENT_CANCELLED);
    if (!input.prompt.trim() || Buffer.byteLength(input.prompt) > MAX_AGENT_PROMPT_BYTES)
        throw new AgentError(AGENT_INPUT_LIMIT);
    if (options.provider === 'codex') return execute(options, input, codexArgs(input.mcp));
    const file = path.join(options.cwd, '.screencaster-' + randomUUID() + '.json');
    try {
        await fs.writeFile(file, JSON.stringify({mcpServers: {screencaster: input.mcp}}), {
            flag: 'wx',
            mode: PRIVATE_FILE_MODE,
        });
    } catch {
        throw new AgentError(MCP_CONFIG_FAILED);
    }
    try {
        return await execute(options, input, claudeArgs(file));
    } finally {
        await fs.unlink(file).catch(() => {
            throw new AgentError(MCP_CONFIG_FAILED);
        });
    }
}

export async function prepareLocalAgent(options: LocalAgentOptions): Promise<LocalAgent> {
    const selected = {...options};
    if (!['codex', 'claude'].includes(selected.provider)) throw new AgentError(INCOMPATIBLE_AGENT);
    await checkAgent(selected);
    return {run: (input) => runAgent(selected, input)};
}
