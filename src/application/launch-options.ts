import type {ServerOptions} from '../server/mcp/index.js';
import type {HostAuthenticationFactory, HostTtsFactory} from './host-providers.js';
import type {V2Config} from './v2/schema.js';
import type {z} from 'zod';

import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {BrowserPolicy} from '../browser/policy.js';
import {createTts} from '../providers/speechkit-factory.js';
import {speechkitOptionsError, speechkitOptionsSchema} from '../providers/speechkit-options.js';
import {PRIVATE_FILE_MODE} from '../shared/config.js';
import {schemaDiagnostic} from '../shared/schema-diagnostics.js';

import {MAX_CONFIG_BYTES} from './v2/config.js';
import {V2_ERRORS} from './v2/messages.js';
import {parseV2Config} from './v2/validation.js';
import {recordingEnabled} from './output-options.js';
import {loadLaunchEnvironment} from './launch-environment.js';
import {validateHostProviders} from './host-providers.js';
import {launchConfigPropertyNames, launchConfigSchema} from './launch-schema.js';
import {AUTOMATIC_NARRATION_REQUIRES_TTS} from './messages.js';
import {
    AMBIGUOUS_LAUNCH_CAPABILITIES,
    AUTH_FACTORY_FAILED,
    AUTH_FACTORY_MISSING,
    AUTH_MODULE_IMPORT_FAILED,
    HOST_PROVIDERS_LOAD_FAILED,
    INVALID_LAUNCH_CONFIG,
    INVALID_LAUNCH_CONFIG_PREFIX,
    LAUNCH_CONFIG_ENV_MISSING,
    LAUNCH_CONFIG_TOO_LARGE,
    PRIVATE_AUTH_CONFIG_REQUIRED,
    PRIVATE_V2_CONFIG_REQUIRED,
    SPECIFY_DIRECTORY_FOR_LOCAL_RUN_ARTIFACTS_USE_HELP,
    TTS_FACTORY_FAILED,
    TTS_FACTORY_MISSING,
    TTS_MODULE_IMPORT_FAILED,
    V2_CONFIG_REQUIRED,
} from './cli-messages.js';

export type LaunchFlags = {
    config?: string;
    directory?: string;
    providers?: string;
    storageState?: string;
    policy?: string;
};

// Only built-in schema keys and fixed reasons can enter initialization errors.
function builtInTtsDiagnostic(input: unknown): string | undefined {
    const tts = input && typeof input === 'object' && 'tts' in input ? input.tts : undefined;
    if (
        tts &&
        typeof tts === 'object' &&
        'provider' in tts &&
        tts.provider === 'speechkit' &&
        'options' in tts &&
        tts.options &&
        typeof tts.options === 'object' &&
        !Array.isArray(tts.options) &&
        !speechkitOptionsSchema.safeParse(tts.options).success
    ) {
        return speechkitOptionsError(tts.options as Record<string, unknown>);
    }
    return undefined;
}

type LaunchFile = {input: unknown; baseDirectory: string; privateFile: boolean};
type BatchLaunch = {version: 2; config: V2Config; baseDirectory: string};
type Launch = BatchLaunch | {version: 1; options: ServerOptions};

// Select the version and validate the contents from the same bounded file descriptor.
async function readLaunchConfig(flags: LaunchFlags, cwd: string): Promise<LaunchFile> {
    if (flags.config === undefined) {
        return {input: {version: 1}, baseDirectory: cwd, privateFile: false};
    }
    const file = path.resolve(cwd, flags.config);
    let handle: fs.FileHandle | undefined;
    try {
        const entry = await fs.lstat(file);
        // Legacy v1 without authentication or TTS can use a symlink.
        const follow = entry.isSymbolicLink();
        if (!follow && !entry.isFile()) throw new Error(INVALID_LAUNCH_CONFIG);
        handle = await fs.open(
            file,
            constants.O_RDONLY +
                (constants.O_NONBLOCK ?? 0) +
                (follow ? 0 : (constants.O_NOFOLLOW ?? 0)),
        );
        const info = await handle.stat();
        if (!info.isFile()) throw new Error(INVALID_LAUNCH_CONFIG);
        if (info.size > MAX_CONFIG_BYTES) throw new RangeError(LAUNCH_CONFIG_TOO_LARGE);
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const {bytesRead} = await handle.read(bytes, length, bytes.length - length, null);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== info.size) throw new Error(INVALID_LAUNCH_CONFIG);
        return {
            input: JSON.parse(bytes.toString('utf8', 0, length)),
            baseDirectory: path.dirname(file),
            privateFile:
                !follow &&
                (process.platform === 'win32' || info.mode % 0o1000 === PRIVATE_FILE_MODE),
        };
    } catch (error) {
        if (error instanceof RangeError && error.message === LAUNCH_CONFIG_TOO_LARGE) throw error;
        throw new Error(INVALID_LAUNCH_CONFIG);
    } finally {
        await handle?.close();
    }
}

function parseV1({input, privateFile}: LaunchFile) {
    const parsed = launchConfigSchema.safeParse(input);
    if (!parsed.success) {
        const diagnostic = builtInTtsDiagnostic(input);
        if (diagnostic) throw new Error(diagnostic);
        throw new Error(
            schemaDiagnostic(parsed.error, launchConfigPropertyNames, INVALID_LAUNCH_CONFIG_PREFIX),
        );
    }
    const config = parsed.data;
    if ((config.authentication || config.tts) && !privateFile) {
        throw new Error(PRIVATE_AUTH_CONFIG_REQUIRED);
    }
    return config;
}

async function configuredAuthentication(
    config: z.infer<typeof launchConfigSchema>['authentication'],
    baseDirectory: string,
) {
    if (!config) {
        return undefined;
    }
    let module;
    try {
        module = await import(pathToFileURL(path.resolve(baseDirectory, config.module)).href);
    } catch {
        throw new Error(AUTH_MODULE_IMPORT_FAILED);
    }
    if (typeof module.createAuthentication !== 'function') throw new Error(AUTH_FACTORY_MISSING);
    try {
        const factory = module.createAuthentication as HostAuthenticationFactory;
        return validateHostProviders({
            authentication: await factory(config.options, {baseDirectory}),
        }).authentication;
    } catch {
        throw new Error(AUTH_FACTORY_FAILED);
    }
}

async function configuredTts(
    config: z.infer<typeof launchConfigSchema>['tts'],
    baseDirectory: string,
) {
    if (!config) {
        return undefined;
    }
    if ('provider' in config) {
        return createTts(config.options, {baseDirectory});
    }
    let module;
    try {
        module = await import(pathToFileURL(path.resolve(baseDirectory, config.module)).href);
    } catch {
        throw new Error(TTS_MODULE_IMPORT_FAILED);
    }
    if (typeof module.createTts !== 'function') throw new Error(TTS_FACTORY_MISSING);
    try {
        const factory = module.createTts as HostTtsFactory;
        return validateHostProviders({tts: await factory(config.options, {baseDirectory})}).tts;
    } catch {
        throw new Error(TTS_FACTORY_FAILED);
    }
}

function statePath(value: z.infer<typeof launchConfigSchema>['storageState']) {
    if (!value || typeof value === 'string') {
        return value;
    }
    const state = process.env[value.env];
    if (!state) {
        throw new Error(LAUNCH_CONFIG_ENV_MISSING);
    }
    return state;
}

function inlinePolicy(value: z.infer<typeof launchConfigSchema>['policy']) {
    if (!value || typeof value === 'string') {
        return undefined;
    }
    try {
        const policy = new BrowserPolicy(
            value.rules,
            value.networkAllowedOrigins,
            value.readOnlyNetwork,
            value.capture,
        );
        return () => policy;
    } catch {
        throw new Error(INVALID_LAUNCH_CONFIG);
    }
}

// Configuration is trusted host input, never a model-facing MCP argument.
function assertHostSources(
    config: z.infer<typeof launchConfigSchema>,
    providers: ReturnType<typeof validateHostProviders>,
    storageStatePath: string | undefined,
    policy: z.infer<typeof launchConfigSchema>['policy'],
) {
    if (
        (policy && providers.policyFactory) ||
        (storageStatePath && (providers.authentication || config.authentication)) ||
        (providers.authentication && config.authentication) ||
        (config.screenshotPolicy && providers.screenshotPolicy) ||
        (config.tts && providers.tts)
    ) {
        throw new Error(AMBIGUOUS_LAUNCH_CAPABILITIES);
    }
}

export function loadLaunch(
    flags: LaunchFlags,
    cwd: string | undefined,
    v2Only: true,
): Promise<BatchLaunch>;
export function loadLaunch(flags: LaunchFlags, cwd?: string, v2Only?: boolean): Promise<Launch>;
export async function loadLaunch(
    flags: LaunchFlags,
    cwd = process.cwd(),
    v2Only = false,
): Promise<Launch> {
    const file = await readLaunchConfig(flags, cwd);
    const {input, baseDirectory} = file;
    const version =
        input && typeof input === 'object' && 'version' in input ? input.version : undefined;
    if (version === 2) {
        if (!file.privateFile) throw new Error(PRIVATE_V2_CONFIG_REQUIRED);
        if (
            [flags.directory, flags.providers, flags.storageState, flags.policy].some(
                (value) => value !== undefined,
            )
        ) {
            throw new Error(V2_ERRORS.override);
        }
        return {version, baseDirectory, config: parseV2Config(input)};
    }
    if (v2Only) throw new Error(V2_CONFIG_REQUIRED);
    if (version !== 1) throw new Error(V2_ERRORS.wrongVersion);
    return {version, options: await prepareV1(flags, cwd, file)};
}

export async function loadLaunchOptions(
    flags: LaunchFlags,
    cwd = process.cwd(),
): Promise<ServerOptions> {
    return prepareV1(flags, cwd, await readLaunchConfig(flags, cwd));
}

async function prepareV1(
    flags: LaunchFlags,
    cwd: string,
    file: LaunchFile,
): Promise<ServerOptions> {
    const base = file.baseDirectory;
    const config = parseV1(file);
    recordingEnabled(config.browser?.video, config.outputs ?? {});
    const resolveFile = (override: string | undefined, configured: string | undefined) => {
        if (override !== undefined) {
            return path.resolve(cwd, override);
        }
        if (configured !== undefined) {
            return path.resolve(base, configured);
        }
        return undefined;
    };
    const directory = resolveFile(flags.directory, config.directory);
    if (!directory) {
        throw new Error(SPECIFY_DIRECTORY_FOR_LOCAL_RUN_ARTIFACTS_USE_HELP);
    }
    await loadLaunchEnvironment(config.envFile, base);
    const storageStatePath = resolveFile(
        flags.storageState,
        flags.storageState === undefined ? statePath(config.storageState) : undefined,
    );
    const policy = flags.policy ?? config.policy;
    const policyFactory = inlinePolicy(policy);
    const providerPath = resolveFile(flags.providers, config.providers);
    let providers = {} as ReturnType<typeof validateHostProviders>;
    if (providerPath) {
        try {
            providers = validateHostProviders(await import(pathToFileURL(providerPath).href));
        } catch {
            throw new Error(HOST_PROVIDERS_LOAD_FAILED);
        }
    }
    assertHostSources(config, providers, storageStatePath, policy);
    const authentication = await configuredAuthentication(config.authentication, base);
    const tts = await configuredTts(config.tts, base);
    if (config.outputs?.narration && !tts && !providers.tts) {
        throw new Error(AUTOMATIC_NARRATION_REQUIRES_TTS);
    }
    return {
        ...providers,
        directory,
        storageStatePath,
        authentication: authentication ?? providers.authentication,
        tts: tts ?? providers.tts,
        policyPath:
            typeof policy === 'string'
                ? resolveFile(
                      flags.policy,
                      typeof config.policy === 'string' ? config.policy : undefined,
                  )
                : undefined,
        policyFactory: policyFactory ?? providers.policyFactory,
        screenshotPolicy: config.screenshotPolicy ?? providers.screenshotPolicy,
        runDefaults: config.browser,
        outputs: config.outputs,
    };
}
