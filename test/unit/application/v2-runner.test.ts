import type {RunResult} from '../../../src/application/v2/runtime.js';
import type {V2Config} from '../../../src/application/v2/schema.js';

import {mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {prepareLocalAgent} from '../../../src/agent/local-agent.js';
import {AgentError} from '../../../src/agent/local/process.js';
import {AUTH_REQUIRED, INCOMPATIBLE_AGENT} from '../../../src/agent/local/messages.js';
import {BROWSER_INSTALL_REQUIRED} from '../../../src/browser/messages.js';
import {CaptureRun} from '../../../src/application/capture-run.js';
import {
    INVALID_SELECTION,
    PLAN_SELECTION_REQUIRED,
    SCREENSHOT_SELECTION_REQUIRED,
} from '../../../src/application/tools/messages.js';
import {V2_ERRORS} from '../../../src/application/v2/messages.js';
import {runAutonomous} from '../../../src/application/v2/runner.js';
import {RUNTIME_ERRORS} from '../../../src/application/v2/runtime-messages.js';
import {parseV2Config} from '../../../src/application/v2/validation.js';
import {assertDriverBrowserInstalled} from '../../../src/browser/browser-installation.js';

vi.mock('../../../src/application/capture-run.js', () => ({CaptureRun: {create: vi.fn()}}));
vi.mock('../../../src/browser/browser-installation.js', () => ({
    assertDriverBrowserInstalled: vi.fn(),
}));
vi.mock('../../../src/agent/local-agent.js', () => ({prepareLocalAgent: vi.fn()}));

const secret = 'private-runner-marker';
const agent = {provider: 'codex', options: {executable: process.execPath}};
const connect = vi.fn(async () => {
    throw new Error('Unexpected connection');
});
let root: string;

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'screencaster-runner-')));
    vi.clearAllMocks();
});
afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, {force: true, recursive: true});
});

function config(overrides: Record<string, unknown> = {}) {
    return parseV2Config({
        version: 2,
        adapters: {agent},
        task: {url: 'https://example.test/', instruction: {text: secret}},
        outputs: {screenshots: {required: true}},
        ...overrides,
    });
}

async function failure(
    input: V2Config,
    expected: Pick<RunResult, 'phase' | 'status' | 'error'> & Partial<RunResult>,
    signal?: AbortSignal,
) {
    const {directory, result} = await runAutonomous(input, root, connect, signal);
    expect(CaptureRun.create).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(path.dirname(directory)).toBe(path.join(root, 'runs'));
    expect(await readdir(directory)).toEqual(['result.json']);
    const file = path.join(directory, 'result.json');
    const report = await readFile(file, 'utf8');
    expect(report).not.toContain(secret);
    expect(JSON.parse(report)).toEqual(result);
    expect(result).toMatchObject({
        version: 1,
        taskComplete: false,
        outputsComplete: false,
        verified: false,
        visual: 'pending',
        publication: 'draft',
        artifacts: [],
        cleanup: 'complete',
        ...expected,
    });
    if (process.platform !== 'win32') {
        expect((await stat(file)).mode % 0o1000).toBe(0o600);
        expect((await stat(directory)).mode % 0o1000).toBe(0o700);
    }
    return directory;
}

it('keeps concurrent missing-agent and cancelled reports separate and preserves the input environment', async () => {
    vi.stubEnv('SCREENCASTER_RUNNER_TEST', undefined);
    const envFile = path.join(root, 'fixture.env');
    const contents = 'SCREENCASTER_RUNNER_TEST=' + secret;
    await writeFile(envFile, contents, {mode: 0o600});
    const input = config({
        adapters: {agent: {...agent, options: {executable: './' + secret}}},
        runtime: {envFile: 'fixture.env'},
    });
    const [missing, cancelled] = await Promise.all([
        failure(input, {phase: 'environment', status: 'invalid', error: RUNTIME_ERRORS.agent}),
        failure(
            input,
            {phase: 'environment', status: 'cancelled', error: V2_ERRORS.cancelled},
            AbortSignal.abort(new Error(secret)),
        ),
    ]);
    expect(missing).not.toBe(cancelled);
    expect(await readFile(envFile, 'utf8')).toBe(contents);
    expect(process.env.SCREENCASTER_RUNNER_TEST).toBeUndefined();
    expect(assertDriverBrowserInstalled).not.toHaveBeenCalled();
    expect(prepareLocalAgent).not.toHaveBeenCalled();
});

it('checks the requested target before loading authentication or checking executables', async () => {
    const input = config({
        adapters: {agent, authentication: {module: 'must-not-load.mjs'}},
        policy: {browser: {inline: {rules: [{origin: 'https://other.test', actions: ['read']}]}}},
    });
    await failure(input, {phase: 'policy', status: 'invalid', error: V2_ERRORS.target});
    expect(assertDriverBrowserInstalled).not.toHaveBeenCalled();
    expect(prepareLocalAgent).not.toHaveBeenCalled();
});

it.each([
    {allow: ['unknown'], error: INVALID_SELECTION},
    {allow: ['screencaster_screenshot'], error: PLAN_SELECTION_REQUIRED},
    {allow: ['screencaster_plan', 'screencaster_step'], error: SCREENSHOT_SELECTION_REQUIRED},
])('refuses unusable action selections before any agent probe %#', async ({allow, error}) => {
    await failure(config({actions: {allow}}), {phase: 'tools', status: 'invalid', error});
    expect(assertDriverBrowserInstalled).not.toHaveBeenCalled();
    expect(prepareLocalAgent).not.toHaveBeenCalled();
});

it.each([false, true])(
    'cleans an interrupted agent probe and releases earlier adapters once (cancelled=%s)',
    async (cancelled) => {
        const controller = new AbortController();
        await writeFile(
            path.join(root, 'loader.mjs'),
            `
        import {appendFile} from 'node:fs/promises';
        export function createLoader({name}, {baseDirectory}) {
            return Object.assign(async () => {}, {
                close: () => appendFile(baseDirectory + '/closed', name)
            });
        }
    `,
        );
        const input = config({
            adapters: {
                agent,
                instructionLoader: {module: 'loader.mjs', options: {name: 'first'}},
                skillLoader: {module: 'loader.mjs', options: {name: 'second'}},
            },
        });
        vi.mocked(prepareLocalAgent).mockImplementationOnce(async ({cwd}) => {
            await writeFile(path.join(cwd, 'owned-input'), secret);
            if (cancelled) controller.abort(new Error(secret));
            throw new Error(secret);
        });
        await failure(
            input,
            {
                phase: 'capabilities',
                status: cancelled ? 'cancelled' : 'failed',
                error: cancelled ? V2_ERRORS.cancelled : V2_ERRORS.unavailable,
                tools: expect.objectContaining({calls: 0}),
            },
            controller.signal,
        );
        expect(await readFile(path.join(root, 'closed'), 'utf8')).toBe('secondfirst');
        const [{cwd}] = vi.mocked(prepareLocalAgent).mock.calls[0];
        await expect(stat(cwd)).rejects.toMatchObject({code: 'ENOENT'});
    },
);

it('reports the Playwright MCP prerequisite before invoking an agent', async () => {
    vi.mocked(assertDriverBrowserInstalled).mockImplementationOnce(() => {
        throw new Error(BROWSER_INSTALL_REQUIRED);
    });
    await failure(config(), {
        phase: 'capabilities',
        status: 'failed',
        error: BROWSER_INSTALL_REQUIRED,
    });
    expect(prepareLocalAgent).not.toHaveBeenCalled();
});

it.each([
    {error: AUTH_REQUIRED, status: 'needsInput' as const},
    {error: INCOMPATIBLE_AGENT, status: 'failed' as const},
])('distinguishes login from an unsupported local CLI ($status)', async ({error, status}) => {
    vi.mocked(prepareLocalAgent).mockRejectedValueOnce(new AgentError(error));
    await failure(config(), {phase: 'capabilities', status, error});
});

it('reports failed disposal without exposing the adapter exception', async () => {
    await writeFile(
        path.join(root, 'loader.mjs'),
        `
        export function createLoader({marker}) {
            return Object.assign(async () => {}, {close() { throw new Error(marker); }});
        }
    `,
    );
    await failure(
        config({
            adapters: {agent, instructionLoader: {module: 'loader.mjs', options: {marker: secret}}},
            actions: {allow: []},
        }),
        {phase: 'tools', status: 'failed', cleanup: 'failed', error: V2_ERRORS.cleanup},
    );
    expect(prepareLocalAgent).not.toHaveBeenCalled();
});
