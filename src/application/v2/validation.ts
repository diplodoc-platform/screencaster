import type {V2Config} from './schema.js';

import {z} from 'zod';

import {schemaDiagnostic, schemaPropertyNames} from '../../shared/schema-diagnostics.js';

import {v2Schema} from './schema.js';
import {V2_ERRORS} from './messages.js';

const keys = schemaPropertyNames(z.toJSONSchema(v2Schema, {io: 'input'}));

export class LaunchValidationError extends Error {
    readonly issues: readonly string[];
    constructor(issues: readonly string[]) {
        super(issues.join('\n'));
        this.issues = issues;
    }
}

function validateProducts({outputs, capture, adapters}: V2Config) {
    const issues: string[] = [];
    if (!outputs.video && !outputs.screenshots?.required && !capture?.video)
        issues.push(V2_ERRORS.product);
    if (outputs.video && capture?.video === false) issues.push(V2_ERRORS.recording);
    if (outputs.narration) {
        if (!outputs.video || !adapters.tts) issues.push(V2_ERRORS.narration);
        if (outputs.narration.name === outputs.video?.name) issues.push(V2_ERRORS.names);
    }
    const redaction = capture?.screenshots?.redaction;
    if (
        (redaction?.replacements.length || redaction?.hide.length) &&
        (outputs.video || capture?.video)
    )
        issues.push(V2_ERRORS.privacy);
    return issues;
}

export function parseV2Config(input: unknown): V2Config {
    const parsed = v2Schema.safeParse(input);
    if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) =>
            schemaDiagnostic(new z.ZodError([issue]), keys, V2_ERRORS.config),
        );
        throw new LaunchValidationError([...new Set(issues)]);
    }
    const config = parsed.data;
    const {capture, adapters, policy, actions} = config;
    const issues = validateProducts(config);
    if (policy?.browser && adapters.browserPolicy) issues.push(V2_ERRORS.policy);
    if (
        policy?.browser &&
        'inline' in policy.browser &&
        policy.browser.inline.capture?.networkAllowedOrigins
    )
        issues.push(V2_ERRORS.nested);
    if (capture?.screenshots && adapters.screenshotPolicy) issues.push(V2_ERRORS.screenshotPolicy);
    if (actions && new Set(actions.allow).size !== actions.allow.length)
        issues.push(V2_ERRORS.duplicate);
    if (issues.length) throw new LaunchValidationError(issues);
    return config;
}
