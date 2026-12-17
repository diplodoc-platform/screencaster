export const MAX_PROVIDER_TOOLS = 128;
export const MAX_COMMAND_MANIFEST_BYTES = 1024 * 1024;
export const MAX_TOOL_DESCRIPTION_CHARS = 2048;
export const MAX_TOOL_RESULT_BYTES = 64 * 1024;
export const MAX_TOOL_INPUT_BYTES = 64 * 1024;
export const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
export const MAX_COMMAND_TIMEOUT_MS = 120_000;
export const MAX_COMMAND_BINDINGS = 128;
export const MAX_REFERENCE_PATH_CHARS = 2048;

// This reviewed set does not expand when additional tools are registered.
export const BASELINE_ACTIONS = [
    'screencaster_help',
    'screencaster_plan',
    'screencaster_step',
    'browser_snapshot',
    'browser_tools',
    'browser_action',
    'screencaster_screenshot',
    'screencaster_resolve',
    'screencaster_edit_proposal',
    'screencaster_state',
] as const;
