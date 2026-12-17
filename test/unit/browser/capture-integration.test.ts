import path from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';

import {BrowserRuntime} from '../../../src/browser/runtime.js';
import {BrowserSession} from '../../../src/browser/session.js';
import {BrowserContextGuard} from '../../../src/browser/browser-context-guard.js';
import {createBrowserPolicy, createCapturePolicy} from '../../../src/browser/policy.js';
import * as installation from '../../../src/browser/browser-installation.js';
import {McpStdioClient} from '../../../src/transport/mcp/client.js';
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
    const dispatch = vi.spyOn(McpStdioClient.prototype, 'callTool');
    expect(sanitizeForModel('synthetic-person-canary')).not.toContain('synthetic-person-canary');
    await expect(runtime.callTool('browser_take_screenshot', {})).rejects.toThrow('policy-checked');
    expect(dispatch).not.toHaveBeenCalled();
});

it('rejects raw video with a DOM screenshot policy at both public startup boundaries', async () => {
    const start = vi
        .spyOn(McpStdioClient.prototype, 'start')
        .mockRejectedValue(new Error('unexpected driver start'));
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
    vi.spyOn(installation, 'assertDriverBrowserInstalled').mockImplementation(() => {
        throw new Error('Chromium is unavailable');
    });
    const authenticate = vi.fn();
    const session = new BrowserSession({
        url,
        authentication: {allowedOrigins: [new URL(url).origin], authenticate},
        videoDir: '/tmp/unused-private-video',
    });
    await expect(session.start()).rejects.toThrow('Chromium is unavailable');
    expect(authenticate).not.toHaveBeenCalled();
});

const videoDir = path.resolve('/tmp/clock');
const recording = path.join(videoDir, 'raw.webm');

function clockResult(value: unknown) {
    return {content: [{type: 'text', text: '### Result\n' + JSON.stringify(value) + '\n'}]};
}

// Nothing in this suite spawns a process or requires a browser installation.
function stubRecordingDriver() {
    vi.spyOn(installation, 'assertDriverBrowserInstalled').mockImplementation(() => {});
    vi.spyOn(McpStdioClient.prototype, 'start').mockResolvedValue();
    vi.spyOn(McpStdioClient.prototype, 'listTools').mockResolvedValue({tools: []});
    vi.spyOn(BrowserContextGuard.prototype, 'install').mockResolvedValue();
    return vi.spyOn(McpStdioClient.prototype, 'callTool');
}

it.each([
    null,
    {recording, startMs: 3, endMs: 2},
    {recording, startMs: 3, endMs: 3},
    {recording: path.join(videoDir, 'wrong.png'), startMs: 1, endMs: 3},
    {recording: path.resolve('/tmp/elsewhere/raw.webm'), startMs: 1, endMs: 3},
])('fails closed before navigation on a missing or invalid recording clock %j', async (clock) => {
    const reply = clock === null ? null : JSON.stringify(clock);
    const dispatch = stubRecordingDriver().mockResolvedValue(clockResult(reply));
    const runtime = new BrowserRuntime({policy: createBrowserPolicy(url)});
    await expect(runtime.start({videoDir})).rejects.toThrow('Media clock unavailable');
    const names = dispatch.mock.calls.map(([name]) => name);
    expect(names[0]).toBe('browser_run_code');
    expect(names.at(-1)).toBe('browser_close');
    expect(names).not.toContain('browser_navigate');
    expect(names).not.toContain('browser_install');
    expect(runtime.phase).toBe('failed');
});

it.each([true, false])(
    'checks MCP clock and recording identity on close (same file=%s)',
    async (sameFile) => {
        const file = sameFile ? recording : path.join(videoDir, 'unrelated.webm');
        const dispatch = stubRecordingDriver()
            .mockResolvedValueOnce(clockResult(JSON.stringify({recording, startMs: 1, endMs: 2})))
            .mockResolvedValueOnce(clockResult(JSON.stringify({recording, startMs: 3, endMs: 4})))
            .mockResolvedValueOnce(clockResult(file))
            .mockResolvedValue(clockResult('closed'));
        const runtime = new BrowserRuntime({policy: createBrowserPolicy(url)});
        const observer = vi.fn();
        runtime.setMediaClockObserver(observer);
        await runtime.start({videoDir});
        await runtime.captureMediaClock();
        expect(observer).toHaveBeenCalledTimes(1);
        if (sameFile) await runtime.stop();
        else await expect(runtime.stop()).rejects.toThrow('finalization failed');
        expect(observer).toHaveBeenCalledTimes(2);
        expect(runtime.getRecordedVideoFile()).toBe(sameFile ? 'raw.webm' : undefined);
        expect(dispatch.mock.calls.map(([name]) => name)).toEqual([
            'browser_run_code',
            'browser_run_code',
            'browser_run_code',
            'browser_close',
        ]);
    },
);
