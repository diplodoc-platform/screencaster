import type {BrowserContextOptions} from 'playwright';

import {afterEach, expect, it, vi} from 'vitest';

import {BrowserRuntime} from '../../../src/browser/runtime.js';
import {BrowserSession} from '../../../src/browser/session.js';
import {BrowserPolicy} from '../../../src/browser/policy.js';
import {BrowserDriver} from '../../../src/browser/driver.js';

afterEach(async () => {
    vi.restoreAllMocks();
});

it.each([undefined, 'light', 'dark', 'no-preference'] as const)(
    'forwards locale and %s scheme to the owned driver context, preserving omitted defaults',
    async (colorScheme) => {
        let configuration: BrowserContextOptions | undefined;
        vi.spyOn(BrowserDriver.prototype, 'start').mockImplementation(async (options) => {
            configuration = options.contextOptions;
            throw new Error('fixture stops before driver startup');
        });
        vi.spyOn(BrowserDriver.prototype, 'stop').mockResolvedValue();
        const runtime = new BrowserRuntime({policy: new BrowserPolicy([])});
        const preferences = colorScheme ? {locale: 'ru-RU', colorScheme} : {};
        await expect(runtime.start(preferences)).rejects.toThrow();
        expect(configuration).toBeDefined();
        if (colorScheme) {
            expect(configuration).toMatchObject(preferences);
        } else {
            expect(configuration).not.toHaveProperty('colorScheme');
            expect(configuration).not.toHaveProperty('locale');
        }
    },
);

it('rejects invalid direct API preferences before starting a driver or authenticating', async () => {
    const start = vi.spyOn(BrowserDriver.prototype, 'start');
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
    const driver = vi.spyOn(BrowserDriver.prototype, 'start');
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
