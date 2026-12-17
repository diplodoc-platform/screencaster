import type {V2Config} from './schema.js';
import type {ScreenshotCapturePolicy} from '../../browser/capture/capture-policy.js';
import type {HostAuthenticator} from '../../browser/host-auth.js';

import path from 'node:path';
import {lstat, readFile} from 'node:fs/promises';

import {BrowserPolicy, browserPolicySchema, createBrowserPolicy} from '../../browser/policy.js';
import {exactOrigin} from '../../browser/network-guard-options.js';
import {prepareScreenshotCapturePolicy} from '../../browser/capture/capture-policy.js';

import {MAX_CONFIG_BYTES} from './config.js';
import {V2_ERRORS} from './messages.js';
import {LaunchValidationError} from './validation.js';

function refused(reason: string): never {
    throw new LaunchValidationError([reason]);
}

// Resolve explicit JSON before importing host modules. Factories run separately.
export async function resolveBrowserPolicy(config: V2Config, baseDirectory: string) {
    const source = config.policy?.browser;
    if (config.adapters.browserPolicy) {
        if (source) refused(V2_ERRORS.policy);
        return undefined;
    }
    try {
        if (!source) return createBrowserPolicy(config.task.url);
        let input: unknown;
        if ('file' in source) {
            const file = path.resolve(baseDirectory, source.file);
            const info = await lstat(file);
            if (!info.isFile() || info.size > MAX_CONFIG_BYTES) refused(V2_ERRORS.policyInput);
            input = JSON.parse(await readFile(file, 'utf8'));
        } else input = source.inline;
        const policy = browserPolicySchema.parse(input);
        if (policy.capture?.networkAllowedOrigins) refused(V2_ERRORS.nested);
        const resolved = new BrowserPolicy(
            policy.rules,
            policy.networkAllowedOrigins,
            policy.readOnlyNetwork,
            policy.capture,
        );
        assertTargetAccess(config.task.url, resolved);
        return resolved;
    } catch (error) {
        if (error instanceof LaunchValidationError) throw error;
        return refused(V2_ERRORS.policyInput);
    }
}

export function assertTargetAccess(
    url: string,
    policy: BrowserPolicy,
    authentication?: HostAuthenticator,
) {
    const origin = new URL(url).origin;
    if (
        !policy.allows(url, 'read') ||
        (policy.networkAllowedOrigins && !policy.networkAllowedOrigins.includes(origin))
    )
        refused(V2_ERRORS.target);
    if (authentication) {
        let permitted = false;
        try {
            permitted = authentication.allowedOrigins.map(exactOrigin).includes(origin);
        } catch {
            refused(V2_ERRORS.authTarget);
        }
        if (!permitted) refused(V2_ERRORS.authTarget);
    }
}

export function checkCaptureProtection(
    policy: BrowserPolicy,
    video: boolean,
    options?: ScreenshotCapturePolicy,
) {
    const prepared = prepareScreenshotCapturePolicy(options);
    const redaction = prepared.redaction;
    if (redaction?.hide.length || redaction?.replacements.length) {
        if (video) refused(V2_ERRORS.privacy);
        if (!policy.guardOptions) refused(V2_ERRORS.guard);
    }
    return prepared;
}
