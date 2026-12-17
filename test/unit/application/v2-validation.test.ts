import {expect, it} from 'vitest';

import {parseV2Config} from '../../../src/application/v2/validation.js';
const task = {url: 'https://example.org/', instruction: {text: 'Capture page.'}};
const adapters = {agent: {provider: 'codex'}};
const base = {version: 2, task, adapters};
it('collects independent safe configuration errors before resolving anything', () => {
    const attempt = () =>
        parseV2Config({
            ...base,
            outputs: {video: {name: 'same'}, narration: {name: 'same'}},
            capture: {video: false},
            actions: {allow: ['marker', 'marker']},
        });
    for (const field of ['capture.video', 'adapters.tts', 'outputs.video.name', 'actions.allow'])
        expect(attempt).toThrow(field);
    expect(attempt).not.toThrow('marker');
    expect(() => parseV2Config({...base, marker: 'marker'})).not.toThrow('marker');
});
it.each([
    [{outputs: {screenshots: {highlight: true}}}, 'outputs'],
    [{capture: {video: true, screenshots: {redaction: {hide: ['.name']}}}}, 'redaction'],
    [
        {
            outputs: {video: {}},
            policy: {browser: {file: 'private'}},
            adapters: {...adapters, browserPolicy: {module: 'private'}},
        },
        'adapters.browserPolicy',
    ],
    [
        {
            outputs: {video: {}},
            policy: {
                browser: {
                    inline: {
                        rules: [{origin: 'https://example.org', actions: ['read']}],
                        capture: {networkAllowedOrigins: ['https://example.org']},
                    },
                },
            },
        },
        'networkAllowedOrigins',
    ],
    [
        {
            capture: {video: true, screenshots: {}},
            adapters: {...adapters, screenshotPolicy: {module: 'private'}},
        },
        'adapters.screenshotPolicy',
    ],
] as const)('rejects invalid combination %#', (changes, reason) => {
    expect(() => parseV2Config({...base, ...changes})).toThrow(reason);
});
it('supports explicit raw-only recording and default recording for exports', () => {
    expect(parseV2Config({...base, capture: {video: true}}).outputs).toEqual({});
    expect(parseV2Config({...base, outputs: {video: {}}}).outputs.video?.name).toBe('walkthrough');
});
