export const V2_ERRORS = {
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
