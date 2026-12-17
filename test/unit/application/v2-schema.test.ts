import {expect, it} from 'vitest';
import {z} from 'zod';

import {v2Schema} from '../../../src/application/v2/schema.js';

const input = {
    version: 2,
    task: {url: 'https://example.org/', instruction: {text: 'Capture the page.'}},
    adapters: {agent: {provider: 'codex'}},
    outputs: {screenshots: {required: true}},
};
it('describes the single-file input and applies only v2 defaults', () => {
    const config = v2Schema.parse(input);
    expect(config.runtime.directory).toBe('./runs');
    expect(config.agent.maxToolCalls).toBeGreaterThan(0);
    expect(config.capture).toBeUndefined();
    expect(config.actions).toBeUndefined();
    expect(z.toJSONSchema(v2Schema, {io: 'input'}).required).toEqual([
        'version',
        'task',
        'adapters',
    ]);
    const extended = v2Schema.parse({
        ...input,
        adapters: {agent: {provider: 'claude'}},
        outputs: {video: {}},
        browser: {colorScheme: 'light'},
    });
    expect(extended.outputs.video?.name).toBe('walkthrough');
});
it.each([
    {version: 1},
    {directory: 'legacy'},
    {browser: {url: 'https://example.org'}},
    {browser: {video: true}},
    {task: {...input.task, url: 'https://a:b@example.org'}},
    {task: {...input.task, instruction: {text: 'a', file: 'b'}}},
    {adapters: {agent: {provider: 'other'}}},
    {agent: {timeoutMs: 0}},
    {policy: {browser: {file: 'a', inline: {}}}},
    {harness: {skills: [{file: 'a', url: 'https://example.org'}]}},
    {outputs: {screenshots: {required: null}}},
])('rejects invalid and ambiguous v2 input %#', (patch) => {
    expect(v2Schema.safeParse({...input, ...patch}).success).toBe(false);
});
