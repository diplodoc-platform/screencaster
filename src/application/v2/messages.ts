export const V2_ERRORS = {
    unloaded: 'No active capture session',
    unavailable: 'Agent or browser unavailable. Check the installed executables and agent sign-in.',
    preparation: 'Could not prepare the requested run',
    source: 'Check the task and harness sources, their permissions and any configured hashes',
    capture: 'Browser setup or capture failed',
    agent: 'Agent did not complete successfully',
    tools: 'A selected tool failed or was refused',
    incomplete: 'The registered evidence or requested outputs are incomplete',
    cancelled: 'Run cancelled',
    limit: 'Run exceeded its time or tool call budget',
    challenge: 'Authentication requires manual input',
    cleanup: 'Could not confirm resource cleanup',
    result: 'Could not persist the run report',
    configRequired: 'This entry point requires a version 2 configuration file',
    policyInput: 'policy.browser: expected a valid inline policy or readable policy file',
    target: 'task.url is outside the configured browser or network policy',
    authTarget: 'adapters.authentication does not allow the task.url origin',
    guard: 'capture.screenshots.redaction requires a network guard in policy.browser',
    config: 'Invalid v2 configuration',
    product: 'outputs: request screenshots.required, video or capture.video: true',
    recording:
        'outputs.video requires recording. Remove capture.video: false or omit outputs.video',
    privacy:
        'capture.screenshots.redaction cannot protect video. Disable capture.video and omit outputs.video',
    narration: 'outputs.narration requires outputs.video and adapters.tts',
    names: 'outputs.narration.name and outputs.video.name must differ',
    policy: 'policy.browser conflicts with adapters.browserPolicy. Choose one source',
    screenshotPolicy:
        'capture.screenshots conflicts with adapters.screenshotPolicy. Choose one source',
    duplicate: 'actions.allow must contain unique tool names',
    nested: 'policy.browser: move capture.networkAllowedOrigins alongside rules',
    wrongVersion: 'version: expected 1 for stdio or 2 for an autonomous run',
    override:
        'Use runtime.directory, adapters.authentication, adapters and policy.browser instead of v1 overrides',
} as const;

export const MIGRATION_ERRORS = {
    cwd: 'cwd must be the absolute directory used for the v1 command',
    providers:
        'providers requires manual mapping to individual adapters, including adapters.instructionLoader for a loader',
    directory: 'Specify the v1 directory or its CLI override to preserve the run root',
    url: 'Provide task.url or the original browser.url',
    instruction: 'Provide task.instruction to define the work for this run',
    agent: 'Select adapters.agent.provider explicitly',
    nested: 'Review policy.capture.networkAllowedOrigins. V1 ignored this field. Place intended restrictions alongside rules in policy.browser.inline',
    invalid: 'Expected a JSON v1 launch configuration',
} as const;
