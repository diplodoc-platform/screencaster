import type {SourceLoader} from '../../shared/sources/reader.js';
import type {HostAuthenticator} from '../../browser/host-auth.js';
import type {TtsProvider} from '../../media/audio/audio.js';
import type {V2Config} from './schema.js';

import {lstat} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {BrowserPolicy} from '../../browser/policy.js';
import {PRIVATE_FILE_MODE} from '../../shared/config.js';
import {createTts} from '../../providers/speechkit-factory.js';
import {validateHostProviders} from '../host-providers.js';

import {ADAPTER_ERRORS} from './adapter-messages.js';
import {assertTargetAccess, checkCaptureProtection} from './policy.js';
import {LaunchValidationError} from './validation.js';

type ModuleAdapter = {module: string; options: Record<string, unknown>};
export type AdapterContext = {
    baseDirectory: string;
    targetUrl: string;
    signal: AbortSignal;
    env: NodeJS.ProcessEnv;
};
type Cleanup = () => void | Promise<void>;
export class RunAdapters {
    private readonly disposers: Cleanup[] = [];
    private closing?: Promise<void>;
    private readonly context: AdapterContext;
    constructor(context: AdapterContext) {
        this.context = context;
    }

    async initialize(config: V2Config, explicitPolicy?: BrowserPolicy) {
        const {adapters} = config;
        try {
            this.context.signal.throwIfAborted();
            const policy = adapters.browserPolicy
                ? await this.create(adapters.browserPolicy, 'createBrowserPolicy')
                : explicitPolicy;
            if (!(policy instanceof BrowserPolicy))
                throw new LaunchValidationError([ADAPTER_ERRORS.policy]);
            assertTargetAccess(this.context.targetUrl, policy);
            const privacy = adapters.screenshotPolicy
                ? await this.create(adapters.screenshotPolicy, 'createScreenshotPolicy')
                : config.capture?.screenshots;
            if (adapters.screenshotPolicy && !privacy) throw new Error(ADAPTER_ERRORS.factory);
            const screenshotPolicy = checkCaptureProtection(
                policy,
                Boolean(config.outputs.video || config.capture?.video),
                privacy,
            );
            const session = await this.loadAuthentication(adapters.authentication);
            assertTargetAccess(this.context.targetUrl, policy, session.authentication);
            const tts = await this.loadTts(adapters.tts);
            const instructionLoader = await this.loadSource(adapters.instructionLoader);
            const skillLoader = await this.loadSource(adapters.skillLoader);
            this.context.signal.throwIfAborted();
            return {policy, screenshotPolicy, ...session, tts, instructionLoader, skillLoader};
        } catch (error) {
            await this.close();
            this.context.signal.throwIfAborted();
            if (error instanceof LaunchValidationError) throw error;
            throw new LaunchValidationError([ADAPTER_ERRORS.factory]);
        }
    }

    close() {
        this.closing ??= this.release();
        return this.closing;
    }

    private async create(descriptor: ModuleAdapter, name: string): Promise<unknown> {
        const {baseDirectory, signal} = this.context;
        signal.throwIfAborted();
        const module = await import(
            pathToFileURL(path.resolve(baseDirectory, descriptor.module)).href
        );
        signal.throwIfAborted();
        if (typeof module[name] !== 'function') throw new Error(ADAPTER_ERRORS.factory);
        const value = await module[name](descriptor.options, {
            ...this.context,
            env: {...this.context.env},
        });
        if (typeof value?.close === 'function') this.disposers.push(() => value.close());
        signal.throwIfAborted();
        return value;
    }

    private async loadSource(descriptor?: ModuleAdapter) {
        if (!descriptor) return undefined;
        const loader = await this.create(descriptor, 'createLoader');
        if (typeof loader !== 'function') throw new Error(ADAPTER_ERRORS.factory);
        return loader as SourceLoader;
    }

    private async loadAuthentication(adapter: V2Config['adapters']['authentication']) {
        let storageStatePath: string | undefined;
        let authentication: HostAuthenticator | undefined;
        if (adapter && 'provider' in adapter) {
            const source = adapter.options.path;
            const value = typeof source === 'string' ? source : this.context.env[source.env];
            try {
                if (!value) throw new Error();
                storageStatePath = path.resolve(this.context.baseDirectory, value);
                const info = await lstat(storageStatePath);
                if (
                    !info.isFile() ||
                    !info.size ||
                    (process.platform !== 'win32' && info.mode % 0o1000 !== PRIVATE_FILE_MODE)
                )
                    throw new Error();
            } catch {
                throw new LaunchValidationError([ADAPTER_ERRORS.state]);
            }
        } else if (adapter) {
            authentication = validateHostProviders({
                authentication: await this.create(adapter, 'createAuthentication'),
            }).authentication;
            if (!authentication) throw new Error(ADAPTER_ERRORS.factory);
        }
        return {authentication, storageStatePath};
    }

    private async loadTts(adapter: V2Config['adapters']['tts']): Promise<TtsProvider | undefined> {
        if (!adapter) return undefined;
        if ('provider' in adapter) return createTts(adapter.options, this.context);
        const {tts} = validateHostProviders({tts: await this.create(adapter, 'createTts')});
        if (!tts) throw new Error(ADAPTER_ERRORS.factory);
        return tts;
    }

    private async release() {
        let failed = false;
        for (const close of this.disposers.reverse()) {
            try {
                await close();
            } catch {
                failed = true;
            }
        }
        if (failed) throw new Error(ADAPTER_ERRORS.cleanup);
    }
}
