import {afterEach, expect, it, vi} from 'vitest';

import {RunResources} from '../../../src/application/run-resources.js';
import {MAX_CLEANUP_MS} from '../../../src/application/config.js';

afterEach(() => {
    vi.useRealTimers();
});

it('joins an early release only once and keeps unwinding on failure', async () => {
    const resources = new RunResources();
    const order: string[] = [];
    resources.defer(() => {
        order.push('first');
    });
    const closeTools = resources.defer(async () => {
        order.push('tools');
    });
    resources.defer(() => {
        order.push('last');
        throw new Error('test');
    });
    expect(await closeTools()).toBe(true);
    expect(await Promise.all([resources.close(), resources.close()])).toEqual([false, false]);
    expect(order).toEqual(['tools', 'last', 'first']);
});

it('bounds early and final cleanup with one shared time budget', async () => {
    vi.useFakeTimers();
    const resources = new RunResources();
    const last = vi.fn();
    resources.defer(last);
    resources.defer(() => new Promise<void>(() => {}));
    const closeBridge = resources.defer(() => new Promise<void>(() => {}));
    const pending = closeBridge();
    await vi.advanceTimersByTimeAsync(MAX_CLEANUP_MS);
    expect(await pending).toBe(false);
    const closing = resources.close();
    await vi.advanceTimersByTimeAsync(1);
    expect(await closing).toBe(false);
    expect(last).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});
