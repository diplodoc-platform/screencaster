import {chromium} from 'playwright';
import {afterEach, expect, it, vi} from 'vitest';

import {BrowserRuntime} from '../../../src/browser/runtime.js';
import {BrowserSession} from '../../../src/browser/session.js';
import {BrowserContextGuard} from '../../../src/browser/browser-context-guard.js';
import {createBrowserPolicy, createCapturePolicy} from '../../../src/browser/policy.js';
import {BrowserDriver} from '../../../src/browser/driver.js';
import {sanitizeForModel} from '../../../src/shared/sanitize-for-model.js';

afterEach(() => vi.restoreAllMocks());
const url = 'https://capture.example.test/';
const screenshotPolicy = {
    requireRedaction: true,
    redaction: {replacements: [{from: 'synthetic-person-canary', to: 'Example person'}]},
};

it('masks known source strings before the first observation and refuses native screenshot bypasses', async () => {
    class PrivateRuntime extends BrowserRuntime {
        constructor() {
            super({policy: createCapturePolicy(url), screenshotPolicy});
            this.lifecycle.start(true);
            this.lifecycle.ready();
        }
    }
    const runtime = new PrivateRuntime();
    const dispatch = vi.spyOn(BrowserDriver.prototype, 'callTool');
    expect(sanitizeForModel('synthetic-person-canary')).not.toContain('synthetic-person-canary');
    await expect(runtime.callTool('browser_take_screenshot', {})).rejects.toThrow('policy-checked');
    expect(dispatch).not.toHaveBeenCalled();
});

it('rejects raw video with a DOM screenshot policy at both public startup boundaries', async () => {
    const start = vi.spyOn(BrowserDriver.prototype, 'start');
    const runtime = new BrowserRuntime({policy: createCapturePolicy(url), screenshotPolicy});
    await expect(runtime.start({videoDir: '/tmp/unused-private-video'})).rejects.toThrow(
        'cannot protect',
    );
    const session = new BrowserSession({
        url,
        screenshotPolicy,
        videoDir: '/tmp/unused-private-video',
    });
    await expect(session.start()).rejects.toThrow('cannot protect');
    expect(start).not.toHaveBeenCalled();
});

it('refuses missing network protection or a conflicting video before host authentication', async () => {
    const authenticate = vi.fn();
    const authentication = {allowedOrigins: [new URL(url).origin], authenticate};
    const options = {url, authentication, screenshotPolicy};
    expect(() => new BrowserSession({...options, policy: createBrowserPolicy(url)})).toThrow(
        'network guard',
    );
    const session = new BrowserSession({...options, videoDir: '/tmp/unused-private-video'});
    await expect(session.start()).rejects.toThrow('cannot protect');
    expect(authenticate).not.toHaveBeenCalled();
});

it('refuses unavailable recording before invoking a host authenticator', async () => {
    vi.spyOn(chromium, 'executablePath').mockReturnValue('/missing-screencaster-fixture/chromium');
    const authenticate = vi.fn();
    const session = new BrowserSession({
        url,
        authentication: {allowedOrigins: [new URL(url).origin], authenticate},
        videoDir: '/tmp/unused-private-video',
    });
    await expect(session.start()).rejects.toThrow('Chromium is unavailable');
    expect(authenticate).not.toHaveBeenCalled();
});

it.each([
    null,
    {recording: '/tmp/clock/raw.webm', startMs: 3, endMs: 2},
    {recording: '/tmp/clock/raw.webm', startMs: 3, endMs: 3},
    {recording: '/tmp/clock/wrong.png', startMs: 1, endMs: 3},
    {recording: '/tmp/elsewhere/raw.webm', startMs: 1, endMs: 3},
])('fails closed before navigation on a missing or invalid recording clock %j', async (clock) => {
    vi.spyOn(BrowserDriver.prototype, 'start').mockResolvedValue();
    vi.spyOn(BrowserContextGuard.prototype, 'install').mockResolvedValue();
    const reply = clock === null ? null : JSON.stringify(clock);
    vi.spyOn(BrowserDriver.prototype, 'runProgram').mockResolvedValue({
        content: [{type: 'text', text: '### Result\n' + JSON.stringify(reply) + '\n'}],
    });
    const dispatch = vi.spyOn(BrowserDriver.prototype, 'callTool');
    const runtime = new BrowserRuntime({policy: createBrowserPolicy(url)});
    await expect(runtime.start({videoDir: '/tmp/clock'})).rejects.toThrow(
        'Media clock unavailable',
    );
    expect(dispatch.mock.calls.map(([name]) => name)).toEqual(['browser_close']);
    expect(runtime.phase).toBe('failed');
});
