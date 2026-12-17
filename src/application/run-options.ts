import {z} from 'zod';

import {browserEnvironmentSchema, browserPreferencesSchema} from '../browser/preferences.js';

const {headless, viewport, deviceScaleFactor} = browserEnvironmentSchema.shape;
export const browserRunSchema = browserPreferencesSchema
    .extend({
        url: z.string().url(),
        video: z.boolean().optional(),
        headless,
        viewport,
        deviceScaleFactor,
    })
    .strict();

export type BrowserRunDefaults = Partial<z.infer<typeof browserRunSchema>>;
