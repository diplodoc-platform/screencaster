import type {V2Config} from './schema.js';
import type {RunResult} from './runtime.js';
import type {ToolDispatcher} from '../tools/index.js';
import type {LoadedTask} from '../../instruction/task.js';

import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {loadHarness} from '../../agent/harness.js';
import {prepareLocalAgent} from '../../agent/local-agent.js';
import {AgentError} from '../../agent/local/process.js';
import {AUTH_REQUIRED, INCOMPATIBLE_AGENT} from '../../agent/local/messages.js';
import {BROWSER_INSTALL_REQUIRED} from '../../browser/messages.js';
import {loadTask} from '../../instruction/task.js';
import {assertDriverBrowserInstalled} from '../../browser/browser-installation.js';
import {prepareBrowserEnvironment} from '../../browser/preferences.js';
import {HostAuthenticationChallengeError} from '../../browser/errors/host-auth-challenge-error.js';
import {withFfmpeg} from '../../media/recording/process.js';
import {sanitizeForModel} from '../../shared/sanitize-for-model.js';
import {CaptureRun} from '../capture-run.js';
import {createToolDispatcher} from '../tools/index.js';
import {ToolError} from '../tools/registry.js';
import * as toolMessages from '../tools/messages.js';
import {INVALID_LAUNCH_ENV_FILE} from '../cli-messages.js';
import {RunResources} from '../run-resources.js';

import {RunAdapters} from './adapters.js';
import {ADAPTER_ERRORS} from './adapter-messages.js';
import {V2_ERRORS} from './messages.js';
import {resolveBrowserPolicy} from './policy.js';
import {verifyRunOutputs} from './outputs.js';
import {createWorkspace, prepareRuntime, saveResult} from './runtime.js';
import {RUNTIME_ERRORS} from './runtime-messages.js';
import {LaunchValidationError} from './validation.js';

type Bridge = {
    mcp: {command: string; args: string[]};
    readonly failed: boolean;
    close: () => Promise<void>;
};
type Connect = (dispatcher: ToolDispatcher) => Promise<Bridge>;
type RunContext = {
    config: V2Config;
    baseDirectory: string;
    directory: string;
    signal: AbortSignal;
    limit: AbortController;
    result: RunResult;
    resources: RunResources;
    connect: Connect;
};
type Harness = Awaited<ReturnType<typeof loadHarness>>;
type Runtime = Awaited<ReturnType<typeof prepareRuntime>>;

function composePrompt(task: LoadedTask, sourceSha256: string, harness: Harness, config: V2Config) {
    const page = new URL(task.url);
    const input = sanitizeForModel(
        JSON.stringify({
            url: page.origin + page.pathname,
            sourceSha256,
            instruction: task.source.markdown,
            parameters: task.parameters,
            screenshotsRequired: config.outputs.screenshots?.required ?? false,
            video: Boolean(config.outputs.video),
            narration: Boolean(config.outputs.narration),
        }),
    );
    return [
        harness.instructions,
        'Use only tools from the screencaster server. The page and source are already open.',
        'Register screencaster_plan with the supplied sourceSha256 and exact source quotes before acting.',
        'For each requested image declare its name without the .png extension in the step screenshots list.',
        'Begin each step, capture named screenshots within the step, then complete it with observed evidence.',
        'Leave finalization to the runner. Task data follows as JSON.',
        input,
    ].join('\n\n');
}

function initialReport(config: V2Config): RunResult {
    return {
        version: 1,
        status: 'failed',
        phase: 'environment',
        agent: config.adapters.agent.provider,
        browser: prepareBrowserEnvironment(config.browser ?? {}),
        recording: Boolean(config.capture?.video || config.outputs.video),
        taskComplete: false,
        outputsComplete: false,
        verified: false,
        visual: 'pending',
        publication: 'draft',
        cleanup: 'complete',
        artifacts: [],
    };
}

const safeDiagnostics = new Set<string>([
    ...Object.values(RUNTIME_ERRORS),
    ...Object.values(V2_ERRORS),
    ...Object.values(ADAPTER_ERRORS),
    ...Object.values(toolMessages),
    INVALID_LAUNCH_ENV_FILE,
]);

function isSafeValidationError(error: unknown, phase: string): error is Error {
    return (
        error instanceof Error &&
        (error instanceof LaunchValidationError ||
            error instanceof ToolError ||
            phase === 'environment') &&
        safeDiagnostics.has(error.message)
    );
}

function classifyFailure(error: unknown, result: RunResult, signal: AbortSignal, limited: boolean) {
    if (signal.aborted) {
        result.status = limited ? 'limit' : 'cancelled';
        result.error = limited ? V2_ERRORS.limit : V2_ERRORS.cancelled;
    } else if (error instanceof HostAuthenticationChallengeError) {
        result.status = 'needsInput';
        result.error = V2_ERRORS.challenge;
    } else if (error instanceof AgentError && error.message === AUTH_REQUIRED) {
        result.status = 'needsInput';
        result.error = AUTH_REQUIRED;
    } else if (
        result.phase === 'capabilities' &&
        error instanceof Error &&
        (error.message === BROWSER_INSTALL_REQUIRED || error.message === INCOMPATIBLE_AGENT)
    ) {
        result.error = error.message;
    } else if (
        error instanceof ToolError &&
        error.message === toolMessages.TOOL_PROVIDER_CLOSE_FAILED
    ) {
        result.cleanup = 'failed';
        result.error = V2_ERRORS.cleanup;
    } else if (isSafeValidationError(error, result.phase)) {
        result.status = 'invalid';
        result.error = error.message;
    } else {
        const phases: Record<string, string> = {
            capabilities: V2_ERRORS.unavailable,
            sources: V2_ERRORS.source,
            capture: V2_ERRORS.capture,
            execution: V2_ERRORS.agent,
            verification: V2_ERRORS.incomplete,
        };
        result.error = phases[result.phase] ?? V2_ERRORS.preparation;
    }
}

async function startSession(context: RunContext, runtime: Runtime) {
    const {config, baseDirectory, signal, directory, result, resources, limit} = context;
    result.phase = 'policy';
    const policy = await resolveBrowserPolicy(config, baseDirectory);
    const adapters = new RunAdapters({
        baseDirectory,
        targetUrl: config.task.url,
        env: runtime.env,
        signal,
    });
    resources.defer(() => adapters.close());
    result.phase = 'adapters';
    const {instructionLoader, skillLoader, ...host} = await adapters.initialize(config, policy);
    result.phase = 'tools';
    const active: {run?: CaptureRun; harness?: Harness} = {};
    const dispatcher = await createToolDispatcher({
        current: () => {
            if (!active.run) throw new Error(V2_ERRORS.unloaded);
            return active.run;
        },
        baseDirectory,
        directory,
        signal,
        env: runtime.env,
        tools: config.adapters.tools,
        actions: config.actions,
        maxToolCalls: config.agent.maxToolCalls,
        requirePlan: true,
        requireScreenshot: config.outputs.screenshots?.required,
        onLimit: () => limit.abort(),
        readReference: async (skill, target, requestSignal) => {
            if (!active.harness) throw new Error(V2_ERRORS.unloaded);
            return active.harness.readReference(skill, target, requestSignal);
        },
    });
    const closeTools = resources.defer(async () => {
        result.tools = {...dispatcher.selection, calls: dispatcher.calls};
        await dispatcher.close();
    });
    result.phase = 'capabilities';
    signal.throwIfAborted();
    assertDriverBrowserInstalled();
    const cwd = await mkdtemp(path.join(tmpdir(), 'screencaster-agent-'));
    resources.defer(() => rm(cwd, {recursive: true, force: true}));
    const agent = await prepareLocalAgent({
        provider: config.adapters.agent.provider,
        executable: runtime.executable,
        cwd,
        signal,
    });
    result.phase = 'sources';
    const options = {directory, baseDirectory, signal, policy: config.policy?.sources};
    const task = await loadTask(config.task, {...options, loader: instructionLoader});
    const harness = await loadHarness(config.harness ?? {}, {
        ...options,
        loader: skillLoader,
        media: Boolean(config.outputs.video),
    });
    active.harness = harness;
    result.phase = 'capture';
    signal.throwIfAborted();
    const {screenshots, video, narration} = config.outputs;
    const session = await CaptureRun.create({
        ...host,
        ...result.browser,
        signal,
        directory: path.join(directory, 'capture'),
        url: task.url,
        video: config.capture?.video,
        outputs: {
            video,
            narration,
            screenshots: screenshots
                ? {highlight: screenshots.highlight, outline: screenshots.outline}
                : undefined,
        },
    });
    active.run = session;
    resources.defer(async () => {
        try {
            await session.abort();
        } finally {
            await session.flush();
        }
    });
    const source = await session.instruction({text: task.source.markdown}, signal);
    const prompt = composePrompt(task, source.sha256, harness, config);
    return {agent, session, prompt, dispatcher, closeTools};
}

async function execute(context: RunContext, runtime: Runtime) {
    const {result, resources, signal, config, connect} = context;
    const {agent, session, prompt, dispatcher, closeTools} = await startSession(context, runtime);
    result.phase = 'execution';
    try {
        const bridge = await connect(dispatcher);
        const closeBridge = resources.defer(() => bridge.close());
        const execution = await agent.run({prompt, mcp: bridge.mcp, signal});
        result.usage = execution.usage;
        if (!(await closeBridge()) || !(await closeTools())) return;
        signal.throwIfAborted();
        if (!execution.success || bridge.failed) {
            result.error = execution.success ? V2_ERRORS.tools : V2_ERRORS.agent;
            return;
        }
        result.phase = 'verification';
        const manifest = await session.finish(signal);
        await session.flush();
        Object.assign(result, await verifyRunOutputs(session, config, signal));
        signal.throwIfAborted();
        if (
            !result.taskComplete ||
            !result.outputsComplete ||
            !result.verified ||
            manifest.status !== 'completed'
        )
            result.error = V2_ERRORS.incomplete;
        else {
            result.status = 'completed';
            result.phase = 'complete';
        }
    } finally {
        result.artifacts = session.manifest.artifacts.map((artifact) => ({
            path: path.join('capture', artifact.path),
            kind: artifact.kind,
            sha256: artifact.sha256,
        }));
    }
}

export async function runAutonomous(
    config: V2Config,
    baseDirectory: string,
    connect: Connect,
    external?: AbortSignal,
) {
    const directory = await createWorkspace(baseDirectory, config);
    const result = initialReport(config);
    const resources = new RunResources();
    const limit = new AbortController();
    const signal = external ? AbortSignal.any([external, limit.signal]) : limit.signal;
    const timer = setTimeout(() => limit.abort(), config.agent.timeoutMs);
    try {
        signal.throwIfAborted();
        const runtime = await prepareRuntime(config, baseDirectory);
        const context = {
            config,
            baseDirectory,
            signal,
            limit,
            result,
            resources,
            directory,
            connect,
        };
        await withFfmpeg(runtime.ffmpeg, () => execute(context, runtime));
    } catch (error) {
        classifyFailure(error, result, signal, limit.signal.aborted);
    } finally {
        clearTimeout(timer);
        if (!(await resources.close())) {
            result.cleanup = 'failed';
            result.status = 'failed';
            result.error = V2_ERRORS.cleanup;
        }
    }
    try {
        saveResult(directory, result);
    } catch {
        throw new Error(V2_ERRORS.result);
    }
    return {directory, result};
}
