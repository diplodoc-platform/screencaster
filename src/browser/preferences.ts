import {z} from 'zod';

import {DEFAULT_VIEWPORT} from './config.js';

// Applied when the owned browser context is created, before its first navigation.
export const browserPreferencesSchema = z
    .object({
        locale: z.string().min(1).optional(),
        colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
    })
    .strict();

export type BrowserPreferences = z.infer<typeof browserPreferencesSchema>;

export const browserEnvironmentSchema = browserPreferencesSchema.extend({
    headless: z.boolean().optional(),
    viewport: z
        .object({width: z.number().int().positive(), height: z.number().int().positive()})
        .strict()
        .optional(),
    deviceScaleFactor: z.number().positive().optional(),
});

type BrowserEnvironment = z.infer<typeof browserEnvironmentSchema>;

// The low-level API includes host state, callbacks and paths. Only copy browser
// settings into the environment, before an asynchronous authentication step.
export function prepareBrowserEnvironment(options: BrowserEnvironment) {
    const {
        headless = true,
        viewport = DEFAULT_VIEWPORT,
        locale,
        colorScheme,
        deviceScaleFactor = 1,
    } = options;
    const environment = browserEnvironmentSchema.parse({
        headless,
        viewport,
        locale,
        colorScheme,
        deviceScaleFactor,
    });
    if (environment.viewport) Object.freeze(environment.viewport);
    return Object.freeze(environment);
}
