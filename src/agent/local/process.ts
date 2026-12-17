import {spawn} from 'node:child_process';
import path from 'node:path';

import {
    CLAUDE_ENVIRONMENT_KEYS,
    ENVIRONMENT_KEYS,
    KILL_WAIT_MS,
    TERMINATE_GRACE_MS,
} from './config.js';
import {
    AGENT_CANCELLED,
    AGENT_CLEANUP_FAILED,
    AGENT_FAILED,
    AGENT_OUTPUT_LIMIT,
    AGENT_PROTOCOL_ERROR,
    AGENT_UNAVAILABLE,
} from './messages.js';

export type LocalAgentOptions = {
    provider: 'codex' | 'claude';
    executable: string;
    cwd: string;
    signal: AbortSignal;
};

export class AgentError extends Error {}

function environment(provider: LocalAgentOptions['provider']) {
    // Keep platform paths and the provider's own login discovery. No launch dotenv,
    // shell startup options, unrelated model keys or target credentials cross this boundary.
    const env: NodeJS.ProcessEnv = {};
    const keys = [
        ...ENVIRONMENT_KEYS,
        ...(provider === 'codex' ? ['CODEX_HOME'] : CLAUDE_ENVIRONMENT_KEYS),
    ];
    for (const key of keys) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    return env;
}

export type AgentProcess = {
    args: string[];
    signal: AbortSignal;
    limit: number;
    input?: string;
    receive: (chunk: Buffer) => void;
};

export async function runProcess(
    options: LocalAgentOptions,
    input: AgentProcess,
): Promise<boolean> {
    const {signal} = input;
    if (signal.aborted) throw new AgentError(AGENT_CANCELLED);
    const windows = process.platform === 'win32';
    const env = environment(options.provider);
    return new Promise<boolean>((resolve, reject) => {
        const child = spawn(options.executable, input.args, {
            cwd: options.cwd,
            env,
            stdio: ['pipe', 'pipe', 'ignore'],
            shell: false,
            detached: !windows,
            windowsHide: true,
        });
        let bytes = 0;
        let failure: AgentError | undefined;
        let escalate: NodeJS.Timeout | undefined;
        let deadline: NodeJS.Timeout | undefined;
        const stop = (force: boolean) => {
            if (!child.pid) return;
            if (windows) {
                // Stop the owned subtree, including a bridge that inherited its pipes.
                const killer = spawn(
                    path.join(env.SystemRoot ?? String.raw`C:\Windows`, 'System32', 'taskkill.exe'),
                    ['/T', '/PID', String(child.pid), ...(force ? ['/F'] : [])],
                    {env, stdio: 'ignore', windowsHide: true},
                );
                killer.on('error', () => child.kill('SIGKILL'));
                return;
            }
            try {
                process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
            } catch {
                child.kill(force ? 'SIGKILL' : 'SIGTERM');
            }
        };
        const release = () => {
            clearTimeout(escalate);
            clearTimeout(deadline);
            signal.removeEventListener('abort', cancel);
        };
        function fail(reason: string) {
            if (failure) return;
            failure = new AgentError(reason);
            stop(false);
            escalate = setTimeout(() => stop(true), TERMINATE_GRACE_MS);
            deadline = setTimeout(() => {
                release();
                child.stdin.destroy();
                child.stdout.destroy();
                child.unref();
                reject(new AgentError(AGENT_CLEANUP_FAILED));
            }, TERMINATE_GRACE_MS + KILL_WAIT_MS);
        }
        function cancel() {
            fail(AGENT_CANCELLED);
        }
        signal.addEventListener('abort', cancel, {once: true});
        child.on('error', () => fail(AGENT_UNAVAILABLE));
        child.stdout.on('error', () => fail(AGENT_FAILED));
        child.stdin.on('error', () => fail(AGENT_FAILED));
        child.stdout.on('data', (chunk: Buffer) => {
            if (failure) return;
            bytes += chunk.byteLength;
            if (bytes > input.limit) {
                fail(AGENT_OUTPUT_LIMIT);
                return;
            }
            try {
                input.receive(chunk);
            } catch {
                fail(AGENT_PROTOCOL_ERROR);
            }
        });
        child.once('close', (code) => {
            release();
            if (failure) {
                // A stubborn descendant may have closed its inherited pipes before exiting.
                if (!windows) stop(true);
                reject(failure);
            } else {
                resolve(code === 0);
            }
        });
        child.stdin.end(input.input ?? '');
    }).catch((error) => {
        throw error instanceof AgentError ? error : new AgentError(AGENT_UNAVAILABLE);
    });
}
