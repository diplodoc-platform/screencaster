import type {LaunchFlags} from '../launch-options.js';
import type {V2Config, V2Input} from './schema.js';

import path from 'node:path';
import {z} from 'zod';

import {schemaDiagnostic} from '../../shared/schema-diagnostics.js';
import {AMBIGUOUS_LAUNCH_CAPABILITIES, INVALID_LAUNCH_CONFIG_PREFIX} from '../cli-messages.js';
import {launchConfigPropertyNames, launchConfigSchema} from '../launch-schema.js';

import {MIGRATION_ERRORS, V2_ERRORS} from './messages.js';
import {LaunchValidationError, parseV2Config} from './validation.js';

type Legacy = z.output<typeof launchConfigSchema>;
type Draft = Omit<Partial<V2Input>, 'version' | 'task' | 'adapters'> & {
    task?: Partial<V2Input['task']>;
    adapters?: Partial<V2Input['adapters']>;
};

export type MigrationOptions = {
    /** The absolute working directory of the v1 command. */
    cwd: string;
    /** JSON locations, absolute or relative to cwd. */
    sourceDirectory: string;
    targetDirectory: string;
    flags?: Omit<LaunchFlags, 'config'>;
    /** New v2 fields use paths relative to targetDirectory. */
    task?: Partial<V2Input['task']>;
    agent?: V2Input['adapters']['agent'];
    requireScreenshots?: boolean;
    /** Pass the v1 FFMPEG_PATH explicitly when used. */
    ffmpegPath?: string;
};

export type MigrationResult =
    | {complete: true; config: V2Config; issues: []}
    | {complete: false; draft: Draft; issues: string[]; providerModule?: string};

function paths({cwd, sourceDirectory, targetDirectory}: MigrationOptions) {
    const source = path.resolve(cwd, sourceDirectory);
    const target = path.resolve(cwd, targetDirectory);
    function move(file: string, base = source) {
        return path.relative(target, path.resolve(base, file)) || '.';
    }
    function override(flag?: string, file?: string) {
        if (flag !== undefined) return move(flag, cwd);
        return file === undefined ? undefined : move(file);
    }
    function executable(file: string) {
        if (path.basename(file) === file) return file;
        const relative = move(file, cwd);
        return path.basename(relative) === relative ? '.' + path.sep + relative : relative;
    }
    return {move, override, executable};
}

function migrateTts(tts: NonNullable<Legacy['tts']>, move: (file: string) => string) {
    if ('module' in tts) return {...tts, module: move(tts.module)};
    // Only the built-in provider defines file references. Custom options stay opaque.
    const options = tts.options;
    let secret;
    if ('apiKey' in options) secret = options.apiKey;
    else if ('iamToken' in options) secret = options.iamToken;
    else if ('serviceAccountKey' in options) secret = options.serviceAccountKey;
    else secret = options.serviceAccount.privateKey;
    if (typeof secret !== 'string' && 'file' in secret) secret.file = move(secret.file);
    return tts;
}

function adaptersFor(config: Legacy, options: MigrationOptions, issues: string[]) {
    const {move, override} = paths(options);
    const adapters: Partial<V2Input['adapters']> = {};
    if (options.agent) adapters.agent = options.agent;
    else issues.push(MIGRATION_ERRORS.agent);
    const {storageState, authentication, tts} = config;
    const state =
        override(
            options.flags?.storageState,
            typeof storageState === 'string' ? storageState : undefined,
        ) ?? storageState;
    if (authentication && state) issues.push(AMBIGUOUS_LAUNCH_CAPABILITIES);
    else if (authentication)
        adapters.authentication = {...authentication, module: move(authentication.module)};
    else if (state) adapters.authentication = {provider: 'storage-state', options: {path: state}};
    if (tts) adapters.tts = migrateTts(tts, move);
    return adapters;
}

function runtimeFor(config: Legacy, options: MigrationOptions, issues: string[]) {
    const {override, executable, move} = paths(options);
    const {flags, ffmpegPath} = options;
    const directory = override(flags?.directory, config.directory);
    if (!directory) issues.push(MIGRATION_ERRORS.directory);
    return {
        ...(directory && {directory}),
        ...(config.envFile && {envFile: move(config.envFile)}),
        ...(ffmpegPath && {executables: {ffmpeg: executable(ffmpegPath)}}),
    };
}

function policyFor(config: Legacy, options: MigrationOptions, issues: string[]) {
    const {override} = paths(options);
    const file = override(
        options.flags?.policy,
        typeof config.policy === 'string' ? config.policy : undefined,
    );
    if (file) return {browser: {file}};
    if (!config.policy || typeof config.policy === 'string') return undefined;
    if (config.policy.capture?.networkAllowedOrigins) issues.push(MIGRATION_ERRORS.nested);
    return {browser: {inline: config.policy}};
}

function mapLegacy(config: Legacy, options: MigrationOptions, issues: string[]): Draft {
    const {move} = paths(options);
    const {requireScreenshots} = options;
    const {url, video, ...browser} = config.browser ?? {};
    const task = {...(url && {url}), ...options.task};
    if (!task.url) issues.push(MIGRATION_ERRORS.url);
    if (!task.instruction) issues.push(MIGRATION_ERRORS.instruction);
    const draft: Draft = {
        runtime: runtimeFor(config, options, issues),
        task,
        adapters: adaptersFor(config, options, issues),
    };
    if (config.$schema !== undefined) {
        draft.$schema =
            URL.canParse(config.$schema) || !config.$schema ? config.$schema : move(config.$schema);
    }
    if (Object.keys(browser).length) draft.browser = browser;
    if (video !== undefined || config.screenshotPolicy) {
        draft.capture = {
            ...(video !== undefined && {video}),
            ...(config.screenshotPolicy && {screenshots: config.screenshotPolicy}),
        };
    }
    if (config.outputs) draft.outputs = config.outputs;
    if (requireScreenshots) {
        draft.outputs = {
            ...draft.outputs,
            screenshots: {...draft.outputs?.screenshots, required: true},
        };
    }
    if (!video && !draft.outputs?.video && !requireScreenshots) issues.push(V2_ERRORS.product);
    const policy = policyFor(config, options, issues);
    if (policy) draft.policy = policy;
    return draft;
}

// Convert host-owned JSON in memory without loading modules, secrets or files.
// An incomplete draft intentionally has no version and cannot launch a job.
export function migrateLaunch(input: unknown, options: MigrationOptions): MigrationResult {
    if (!path.isAbsolute(options.cwd)) {
        return {complete: false, draft: {}, issues: [MIGRATION_ERRORS.cwd]};
    }
    if (!z.json().safeParse(input).success) {
        return {complete: false, draft: {}, issues: [MIGRATION_ERRORS.invalid]};
    }
    const legacy = launchConfigSchema.safeParse(input);
    if (!legacy.success) {
        const diagnostic = schemaDiagnostic(
            legacy.error,
            launchConfigPropertyNames,
            INVALID_LAUNCH_CONFIG_PREFIX,
        );
        return {complete: false, draft: {}, issues: [diagnostic]};
    }
    const issues: string[] = [];
    const draft = mapLegacy(legacy.data, options, issues);
    const providerModule = paths(options).override(options.flags?.providers, legacy.data.providers);
    if (providerModule) {
        return {
            complete: false,
            draft,
            providerModule,
            issues: [...issues, MIGRATION_ERRORS.providers],
        };
    }
    if (issues.length) return {complete: false, draft, issues};
    try {
        return {complete: true, config: parseV2Config({...draft, version: 2}), issues: []};
    } catch (error) {
        if (!(error instanceof LaunchValidationError)) throw error;
        return {complete: false, draft, issues: [...error.issues]};
    }
}
