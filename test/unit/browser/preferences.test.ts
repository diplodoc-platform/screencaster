import fs from 'node:fs/promises';
import {afterEach, expect, it, vi} from 'vitest';

import {BrowserRuntime} from '../../../src/browser/runtime.js';
import {BrowserSession} from '../../../src/browser/session.js';
import {prepareBrowserEnvironment} from '../../../src/browser/preferences.js';
import {BrowserPolicy} from '../../../src/browser/policy.js';
import {McpStdioClient} from '../../../src/transport/mcp/client.js';

const directories: string[] = [];
afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
        directories.splice(0).map((directory) => fs.rm(directory, {recursive: true, force: true})),
    );
});

it.each([undefined, 'light', 'dark', 'no-preference'] as const)(
    'forwards locale and %s scheme to the owned driver context, preserving omitted defaults',
    async (colorScheme) => {
        let configuration:
            {outputDir: string; browser: {contextOptions: Record<string, unknown>}} | undefined;
        vi.spyOn(McpStdioClient.prototype, 'start').mockImplementation(async (_command, args) => {
            configuration = JSON.parse(
                await fs.readFile(args[args.indexOf('--config') + 1], 'utf8'),
            );
            if (configuration) directories.push(configuration.outputDir);
            throw new Error('fixture stops before driver startup');
        });
        vi.spyOn(McpStdioClient.prototype, 'stop').mockResolvedValue();
        const runtime = new BrowserRuntime({policy: new BrowserPolicy([])});
        const preferences = colorScheme ? {locale: 'ru-RU', colorScheme} : {};
        await expect(runtime.start(preferences)).rejects.toThrow();
        expect(configuration).toBeDefined();
        if (colorScheme) {
            expect(configuration?.browser.contextOptions).toMatchObject(preferences);
        } else {
            expect(configuration?.browser.contextOptions).not.toHaveProperty('colorScheme');
            expect(configuration?.browser.contextOptions).not.toHaveProperty('locale');
        }
    },
);

it('rejects invalid direct API preferences before starting a driver or authenticating', async () => {
    const start = vi
        .spyOn(McpStdioClient.prototype, 'start')
        .mockRejectedValue(new Error('unexpected driver start'));
    const runtime = new BrowserRuntime({policy: new BrowserPolicy([])});
    await expect(runtime.start({locale: ''})).rejects.toThrow();
    expect(runtime.phase).not.toBe('starting');
    expect(() => new BrowserSession({url: 'https://example.test', locale: ''})).toThrow();
    expect(start).not.toHaveBeenCalled();
});

it.each([
    {width: 0, height: 720},
    {width: 640.5, height: 480},
    {width: 800, height: Number.NaN},
    {width: 640, height: Infinity},
    {width: 800, height: undefined as unknown as number},
])('rejects invalid viewport %j before any browser startup', async (viewport) => {
    const driver = vi
        .spyOn(McpStdioClient.prototype, 'start')
        .mockRejectedValue(new Error('unexpected driver start'));
    const runtime = new BrowserRuntime({policy: new BrowserPolicy([])});
    await expect(runtime.start({viewport})).rejects.toThrow();
    expect(() => new BrowserSession({url: 'https://example.test', viewport})).toThrow();
    expect(driver).not.toHaveBeenCalled();
});

it('retains the initial viewport even if host code later mutates its input', async () => {
    const start = vi.spyOn(BrowserRuntime.prototype, 'start').mockResolvedValue();
    vi.spyOn(BrowserRuntime.prototype, 'goto').mockResolvedValue();
    const viewport = {width: 800, height: 600};
    const session = new BrowserSession({url: 'https://example.test', viewport});
    viewport.width = 100;
    await session.start();
    expect(start.mock.calls[0][0]?.viewport).toEqual({width: 800, height: 600});
});

it('keeps effective environment defaults independent and immutable without driver startup', () => {
    const environment = prepareBrowserEnvironment({});
    expect(environment).toMatchObject({
        headless: true,
        viewport: {width: 1280, height: 720},
        deviceScaleFactor: 1,
    });
    expect(Object.isFrozen(environment)).toBe(true);
    expect(Object.isFrozen(environment.viewport)).toBe(true);
    expect(environment.viewport).not.toBe(prepareBrowserEnvironment({}).viewport);
});
