import type {CaptureRun} from '../../../../src/application/capture-run.js';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {
    type DispatcherOptions,
    createToolDispatcher,
} from '../../../../src/application/tools/index.js';
import {solidPng} from '../../../fixtures/images.js';

let directory: string;
let options: DispatcherOptions;
const snapshot = vi.fn(async () => ({text: 'example'}));
const action = vi.fn(async () => ({actionId: 1, result: {content: []}, snapshot: {}}));
const screenshot = vi.fn(async () => ({path: 'test.png'}));
beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'screencaster-actions-test-'));
    const run = {
        directory,
        manifest: {status: 'running', steps: []},
        snapshot,
        action,
        screenshot,
        flush: async () => {},
    };
    options = {
        current: () => run as unknown as CaptureRun,
        baseDirectory: directory,
        directory,
        env: {},
        maxToolCalls: 10,
    };
});
afterEach(async () => {
    vi.clearAllMocks();
    await fs.rm(directory, {recursive: true, force: true});
});

it('supports normal capture and leaves opening, source choice and finishing with the runner', async () => {
    await fs.writeFile(path.join(directory, 'test.png'), solidPng(8, 8, '#dddddd'));
    const dispatcher = await createToolDispatcher({
        ...options,
        requirePlan: true,
        requireScreenshot: true,
    });
    const names = dispatcher.listTools().map((t) => t.name);
    expect(dispatcher.selection).toEqual({source: 'baseline', names});
    expect(names).toEqual(
        expect.arrayContaining([
            'screencaster_plan',
            'screencaster_step',
            'browser_tools',
            'browser_snapshot',
            'browser_action',
            'screencaster_screenshot',
        ]),
    );
    for (const name of ['screencaster_open', 'screencaster_source', 'screencaster_finish']) {
        expect(names).not.toContain(name);
        expect((await dispatcher.callTool(name, {})).isError).toBe(true);
    }
    expect(
        (
            await dispatcher.callTool('browser_action', {
                name: 'browser_click',
                arguments: {ref: 'e3'},
            })
        ).isError,
    ).not.toBe(true);
    expect(action).toHaveBeenCalledWith('browser_click', {ref: 'e3'}, expect.any(AbortSignal));
    expect((await dispatcher.callTool('screencaster_screenshot', {})).isError).not.toBe(true);
    expect(screenshot).toHaveBeenCalledTimes(1);
    await dispatcher.close();
});

it('freezes explicit selection and checks it at dispatch, even with no visible tools', async () => {
    const readReference = vi.fn(async () => 'text');
    const actions = {allow: ['browser_snapshot']};
    const dispatcher = await createToolDispatcher({...options, actions, readReference});
    actions.allow.push('browser_action');
    const other = await createToolDispatcher({...options, actions: {allow: []}, readReference});
    expect(dispatcher.selection).toEqual({source: 'explicit', names: ['browser_snapshot']});
    expect(dispatcher.listTools().map((tool) => tool.name)).toEqual(['browser_snapshot']);
    expect(other.listTools()).toEqual([]);
    expect(
        (await dispatcher.callTool('screencaster_reference', {skill: 0, path: 'file'})).isError,
    ).toBe(true);
    expect(
        (
            await dispatcher.callTool('browser_action', {
                name: 'browser_click',
                arguments: {ref: 'e3'},
            })
        ).isError,
    ).toBe(true);
    expect((await other.callTool('browser_snapshot', {})).isError).toBe(true);
    expect(readReference).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    await Promise.all([dispatcher.close(), other.close()]);
});

it('does not expose extensions until selected and does not restore baseline on an explicit list', async () => {
    const command = {
        name: 'product_status',
        phase: 'capture',
        effect: 'read',
        description: 'Status',
        inputSchema: {type: 'object', additionalProperties: false},
        resultFields: ['ok'],
        exec: {
            executable: process.execPath,
            args: ['-e', 'console.log(JSON.stringify({ok:true}))'],
        },
    };
    options.tools = [{provider: 'commands', options: {inline: {version: 1, tools: [command]}}}];
    const baseline = await createToolDispatcher(options);
    const selected = await createToolDispatcher({...options, actions: {allow: ['product_status']}});
    expect((await baseline.callTool('product_status', {})).isError).toBe(true);
    expect(selected.listTools().map((t) => t.name)).toEqual(['product_status']);
    expect((await selected.callTool('product_status', {})).content).toEqual([
        {type: 'text', text: '{"ok":true}'},
    ]);
    await Promise.all([baseline.close(), selected.close()]);
});

it('rejects unknown, duplicate, unavailable and incomplete selections before acquiring a run', async () => {
    options.current = vi.fn(() => {
        throw new Error('should not start');
    });
    for (const allow of [
        ['unknown'],
        ['browser_action', 'browser_action'],
        ['screencaster_reference'],
        ['screencaster_open'],
        ['*'],
    ]) {
        await expect(createToolDispatcher({...options, actions: {allow}})).rejects.toThrow(
            'actions.allow',
        );
    }
    await expect(
        createToolDispatcher({
            ...options,
            requirePlan: true,
            actions: {allow: ['screencaster_plan']},
        }),
    ).rejects.toThrow('screencaster_step');
    await expect(
        createToolDispatcher({...options, requireScreenshot: true, actions: {allow: []}}),
    ).rejects.toThrow('outputs.screenshots.required');
    expect(options.current).not.toHaveBeenCalled();
});

it('accounts for invalid requests, signals exhaustion once and does not dispatch after close', async () => {
    const onLimit = vi.fn();
    const reference = vi.fn(async () => 'source');
    const dispatcher = await createToolDispatcher({
        ...options,
        maxToolCalls: 2,
        onLimit,
        readReference: reference,
    });
    expect((await dispatcher.callTool('denied', {})).isError).toBe(true);
    expect(
        (await dispatcher.callTool('screencaster_reference', {skill: 0, path: 'a.md'})).content,
    ).toEqual([{type: 'text', text: 'source'}]);
    expect(reference).toHaveBeenCalledWith(0, 'a.md', expect.any(AbortSignal));
    for (let i = 0; i < 2; i++)
        expect((await dispatcher.callTool('browser_snapshot', {})).isError).toBe(true);
    expect(dispatcher.calls).toBe(2);
    expect(dispatcher.exhausted).toBe(true);
    expect(onLimit).toHaveBeenCalledTimes(1);
    await dispatcher.close();
    expect((await dispatcher.callTool('browser_snapshot', {})).isError).toBe(true);
    expect(snapshot).not.toHaveBeenCalled();
});
