import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, it, onTestFinished} from 'vitest';

import {RunAdapters} from '../../../src/application/v2/adapters.js';
import {parseV2Config} from '../../../src/application/v2/validation.js';
import {resolveBrowserPolicy} from '../../../src/application/v2/policy.js';
const task = {url: 'https://example.org/', instruction: {text: 'Capture page'}};
async function setup(extra: Record<string, unknown>) {
    const baseDirectory = await mkdtemp(path.join(tmpdir(), 'v2-adapters-'));
    onTestFinished(() => rm(baseDirectory, {recursive: true, force: true}));
    const adapters = {agent: {provider: 'codex'}, ...extra};
    const config = parseV2Config({
        version: 2,
        task,
        adapters,
        outputs: {screenshots: {required: true}},
    });
    const policy = await resolveBrowserPolicy(config, baseDirectory);
    const instance = new RunAdapters({
        baseDirectory,
        targetUrl: task.url,
        signal: new AbortController().signal,
        env: {STATE: 'state.json', TEST_KEY: 'test-placeholder'},
    });
    return {baseDirectory, instance, start: () => instance.initialize(config, policy)};
}
it('resolves state files and built-in TTS secrets from the run environment', async () => {
    const {baseDirectory, start} = await setup({
        authentication: {provider: 'storage-state', options: {path: {env: 'STATE'}}},
        tts: {provider: 'speechkit', options: {apiKey: {env: 'TEST_KEY'}}},
    });
    const file = path.join(baseDirectory, 'state.json');
    await writeFile(file, '{}', {mode: 0o600});
    const result = await start();
    expect(result.storageStatePath).toBe(file);
    expect(result.tts?.synthesize).toBeTypeOf('function');
});
it('rejects missing private state files', async () => {
    const {start} = await setup({
        authentication: {provider: 'storage-state', options: {path: {env: 'MISSING'}}},
    });
    await expect(start()).rejects.toThrow('authentication.options.path');
});
it('cleans earlier factories once and masks private provider failures', async () => {
    const {instance, start, baseDirectory} = await setup({
        instructionLoader: {module: 'source.mjs'},
        skillLoader: {module: 'failed.mjs'},
    });
    await writeFile(
        path.join(baseDirectory, 'source.mjs'),
        `import {appendFile} from 'node:fs/promises';
 export function createLoader(_,ctx){ return Object.assign(async()=>({content:"ok"}),{close:()=>appendFile(ctx.baseDirectory+"/closed","x")}) }`,
    );
    await writeFile(
        path.join(baseDirectory, 'failed.mjs'),
        'export function createLoader(){throw new Error("private marker")}',
    );
    await expect(start()).rejects.toThrow(
        /^adapters: expected a supported trusted factory and valid options$/,
    );
    await instance.close();
    expect(await readFile(path.join(baseDirectory, 'closed'), 'utf8')).toBe('x');
});
