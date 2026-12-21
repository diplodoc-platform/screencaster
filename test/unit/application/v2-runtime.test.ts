import {mkdtemp, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, it, onTestFinished} from 'vitest';

import {v2Schema} from '../../../src/application/v2/schema.js';
import {
    createWorkspace,
    prepareRuntime,
    resolveExecutable,
} from '../../../src/application/v2/runtime.js';

const input = {
    version: 2,
    adapters: {agent: {provider: 'codex', options: {executable: process.execPath}}},
    task: {url: 'https://example.org/', instruction: {text: 'capture'}},
    outputs: {screenshots: {required: true}},
};
it('isolates environment and paths and avoids FFmpeg for images', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'v2-runtime-'));
    onTestFinished(() => rm(root, {recursive: true, force: true}));
    const dirs = await Promise.all(
        ['first', 'second'].map(async (value) => {
            const file = value + '.env';
            await writeFile(path.join(root, file), 'SCREENCASTER_LAUNCH_TEST_VALUE=' + value, {
                mode: 0o600,
            });
            const config = v2Schema.parse({
                ...input,
                runtime: {envFile: file, executables: {ffmpeg: './missing'}},
            });
            const runtime = await prepareRuntime(config, root);
            expect(runtime.env.SCREENCASTER_LAUNCH_TEST_VALUE).toBe(value);
            return createWorkspace(root, config);
        }),
    );
    expect(process.env.SCREENCASTER_LAUNCH_TEST_VALUE).toBeUndefined();
    expect(new Set(dirs).size).toBe(2);
    for (const d of dirs) {
        expect(path.basename(path.dirname(d))).toBe('runs');
        if (process.platform !== 'win32') expect((await stat(d)).mode % 0o100).toBe(0);
    }
});
it('fails early for unavailable executables needed by a run', async () => {
    const config = v2Schema.parse({
        ...input,
        outputs: {video: {}},
        runtime: {executables: {ffmpeg: './missing'}},
    });
    await expect(prepareRuntime(config, '.')).rejects.toThrow('runtime.executables.ffmpeg');
    expect(await resolveExecutable('./missing', '.')).toBeUndefined();
});
