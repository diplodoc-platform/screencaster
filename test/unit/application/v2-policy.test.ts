import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, it, onTestFinished} from 'vitest';

import {parseV2Config} from '../../../src/application/v2/validation.js';
import {
    assertTargetAccess,
    checkCaptureProtection,
    resolveBrowserPolicy,
} from '../../../src/application/v2/policy.js';
const origin = 'https://example.org';
const url = origin + '/docs/';
const config = {
    version: 2,
    task: {url, instruction: {text: 'Capture page'}},
    adapters: {agent: {provider: 'codex'}},
    outputs: {screenshots: {required: true}},
};
const rules = [{origin, actions: ['read'], pathPrefix: '/docs/'}];
it('isolates scoped policy files and inline policies from same-origin defaults', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'v2-policy-'));
    onTestFinished(() => rm(root, {recursive: true, force: true}));
    const file = 'policy.json';
    await writeFile(path.join(root, file), JSON.stringify({rules}));
    const [standard, inline, fromFile] = await Promise.all(
        [undefined, {browser: {inline: {rules}}}, {browser: {file}}].map((policy) =>
            resolveBrowserPolicy(parseV2Config({...config, policy}), root),
        ),
    );
    expect(standard?.allows(url, 'act')).toBe(true);
    expect(standard?.allows(url, 'evaluate')).toBe(false);
    for (const p of [inline, fromFile]) {
        expect(p?.allows(url, 'read')).toBe(true);
        expect(p?.allows(origin + '/other', 'read')).toBe(false);
        expect(p?.allows(url, 'act')).toBe(false);
    }
    await writeFile(
        path.join(root, file),
        JSON.stringify({rules, capture: {networkAllowedOrigins: [origin]}}),
    );
    await expect(
        resolveBrowserPolicy(parseV2Config({...config, policy: {browser: {file}}}), root),
    ).rejects.toThrow('networkAllowedOrigins');
});
it('refuses target and protection conflicts before authentication', async () => {
    const denied = parseV2Config({
        ...config,
        policy: {browser: {inline: {rules, networkAllowedOrigins: ['https://other.example']}}},
    });
    await expect(resolveBrowserPolicy(denied, '.')).rejects.toThrow('task.url');
    const policy = await resolveBrowserPolicy(parseV2Config(config), '.');
    if (!policy) throw new Error('Expected default policy');
    expect(() =>
        assertTargetAccess(url, policy, {
            allowedOrigins: [],
            authenticate: async () => {
                throw new Error('never');
            },
        }),
    ).toThrow('authentication');
    expect(() => checkCaptureProtection(policy, false, {redaction: {hide: ['.user']}})).toThrow(
        'network',
    );
});
