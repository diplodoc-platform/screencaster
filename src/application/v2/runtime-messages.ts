export const RUNTIME_ERRORS = {
    directory: 'runtime.directory must be writable and support private per-run folders',
    agent: 'adapters.agent.options.executable is unavailable',
    ffmpeg: 'runtime.executables.ffmpeg is required for recording',
} as const;
