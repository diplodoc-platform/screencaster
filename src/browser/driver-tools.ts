import {z} from 'zod';

import {DEFAULT_TIMEOUT, MAX_INPUT_EXPECTATIONS, MAX_INPUT_VALUE_CHARS} from './config.js';
import {ARIA_REF_ARGUMENT_PATTERN} from './patterns.js';

const ref = z.string().regex(ARIA_REF_ARGUMENT_PATTERN);
const target = {ref, element: z.string().optional()};
const text = z.string().max(MAX_INPUT_VALUE_CHARS);
const field = z.strictObject({
    name: z.string(),
    type: z.enum(['textbox', 'checkbox', 'radio', 'combobox', 'slider']),
    ref,
    value: text,
});

// This is the entire public native action surface. Trusted instrumentation,
// storage, file chooser access and shutdown have no model-callable schema.
export const driverSchemas = {
    browser_snapshot: z.strictObject({}),
    browser_navigate: z.strictObject({url: z.string().url()}),
    browser_click: z.strictObject({
        ...target,
        doubleClick: z.boolean().optional(),
        button: z.enum(['left', 'right', 'middle']).optional(),
        modifiers: z.array(z.enum(['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'])).optional(),
    }),
    browser_hover: z.strictObject(target),
    browser_type: z.strictObject({...target, text, submit: z.boolean().optional()}),
    browser_fill_form: z.strictObject({
        fields: z.array(field).nonempty().max(MAX_INPUT_EXPECTATIONS),
    }),
    browser_select_option: z.strictObject({...target, values: z.array(z.string()).nonempty()}),
    browser_press_key: z.strictObject({key: z.string().min(1)}),
    browser_handle_dialog: z.strictObject({accept: z.boolean(), promptText: z.string().optional()}),
    browser_wait_for: z.strictObject({
        text: text.optional(),
        textGone: text.optional(),
        time: z
            .number()
            .min(0)
            .max(DEFAULT_TIMEOUT / 1000)
            .optional(),
    }),
    browser_take_screenshot: z.strictObject({
        ...target,
        ref: ref.optional(),
        type: z.enum(['png', 'jpeg']).optional(),
        fullPage: z.boolean().optional(),
    }),
    browser_evaluate: z.strictObject({...target, ref: ref.optional(), function: text}),
};

const descriptions: Record<keyof typeof driverSchemas, string> = {
    browser_snapshot: 'Read a fresh accessibility snapshot.',
    browser_navigate: 'Open a permitted URL.',
    browser_click: 'Click an observed element.',
    browser_hover: 'Hover an observed element.',
    browser_type: 'Replace editable text and optionally press Enter.',
    browser_fill_form: 'Fill observed fields in order.',
    browser_select_option: 'Select options by value.',
    browser_press_key: 'Press a keyboard key or shortcut.',
    browser_handle_dialog: 'Accept or dismiss the pending native dialog.',
    browser_wait_for: 'Wait for text to appear, disappear or for a bounded delay.',
    browser_take_screenshot: 'Read a screenshot preview.',
    browser_evaluate: 'Run an authorized expression in the page.',
};

export function driverTools() {
    return Object.entries(driverSchemas).map(([name, schema]) => ({
        name,
        description: descriptions[name as keyof typeof driverSchemas],
        inputSchema: z.toJSONSchema(schema),
    }));
}
