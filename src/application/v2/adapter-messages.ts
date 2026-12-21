export const ADAPTER_ERRORS = {
    factory: 'adapters: expected a supported trusted factory and valid options',
    state: 'adapters.authentication.options.path must resolve to a nonempty private storage state file',
    policy: 'adapters.browserPolicy must return a BrowserPolicy',
    cleanup: 'Adapter cleanup failed',
} as const;
