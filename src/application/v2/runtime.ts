import type {V2Config} from './schema.js';

import {constants} from 'node:fs';
import {access, mkdir, mkdtemp, realpath, stat} from 'node:fs/promises';
import path from 'node:path';

import {PRIVATE_DIRECTORY_MODE} from '../../shared/config.js';
import {writePrivateJson} from '../../shared/private-files.js';
import {loadLaunchEnvironment} from '../launch-environment.js';

import {RUNTIME_ERRORS} from './runtime-messages.js';

export const exitCodes = {
    completed: 0,
    failed: 1,
    invalid: 2,
    needsInput: 3,
    limit: 4,
    cancelled: 130,
} as const;
export type RunResult = {
    version: 1;
    status: keyof typeof exitCodes;
    phase: string;
    error?: string;
    usage?: {inputTokens: number; outputTokens: number};
    agent?: 'codex' | 'claude';
    browser?: NonNullable<V2Config['browser']>;
    recording?: boolean;
    taskComplete: boolean;
    outputsComplete: boolean;
    verified: boolean;
    visual: 'pending';
    publication: 'draft';
    cleanup: 'complete' | 'failed';
    tools?: {source: 'baseline' | 'explicit'; names: readonly string[]; calls: number};
    artifacts: Array<{path: string; kind: string; sha256: string}>;
};

export function saveResult(directory: string, result: RunResult) {
    writePrivateJson(path.join(directory, 'result.json'), result);
}

export async function createWorkspace(baseDirectory: string, config: V2Config) {
    try {
        const root = path.resolve(baseDirectory, config.runtime.directory);
        await mkdir(root, {mode: PRIVATE_DIRECTORY_MODE, recursive: true});
        return await mkdtemp(path.join(await realpath(root), 'run-'));
    } catch {
        throw new Error(RUNTIME_ERRORS.directory);
    }
}

export async function resolveExecutable(name: string, baseDirectory: string) {
    const named = name.includes('/') || (process.platform === 'win32' && name.includes('\\'));
    const roots = named
        ? [baseDirectory]
        : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    const extensions =
        process.platform === 'win32' && !path.extname(name) ? ['.exe', '.com'] : [''];
    for (const root of roots) {
        for (const extension of extensions) {
            const file = path.resolve(root, name + extension);
            try {
                await access(file, constants.X_OK);
                if ((await stat(file)).isFile()) return file;
            } catch {
                /* Try the next entry in PATH. */
            }
        }
    }
    return undefined;
}

export async function prepareRuntime(config: V2Config, baseDirectory: string) {
    const env: NodeJS.ProcessEnv = Object.assign(Object.create(null), process.env);
    await loadLaunchEnvironment(config.runtime.envFile, baseDirectory, env);
    const {provider, options} = config.adapters.agent;
    const executable = await resolveExecutable(options?.executable ?? provider, baseDirectory);
    if (!executable) throw new Error(RUNTIME_ERRORS.agent);
    let ffmpeg = config.runtime.executables.ffmpeg;
    if (config.capture?.video || config.outputs.video) {
        const found = await resolveExecutable(ffmpeg, baseDirectory);
        if (!found) throw new Error(RUNTIME_ERRORS.ffmpeg);
        ffmpeg = found;
    }
    return {env, executable, ffmpeg};
}
