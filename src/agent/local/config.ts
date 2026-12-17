export const PROBE_TIMEOUT_MS = 15_000;
export const PROBE_OUTPUT_BYTES = 128 * 1024;
export const MAX_AGENT_STREAM_BYTES = 32 * 1024 * 1024;
export const MAX_AGENT_EVENT_BYTES = 2 * 1024 * 1024;
export const MAX_AGENT_PROMPT_BYTES = 4 * 1024 * 1024;
export const TERMINATE_GRACE_MS = 1_000;
export const KILL_WAIT_MS = 5_000;

export const ENVIRONMENT_KEYS = [
    'PATH',
    'HOME',
    'USER',
    'USERPROFILE',
    'SystemRoot',
    'LOCALAPPDATA',
    'APPDATA',
    'XDG_CONFIG_HOME',
    'TMP',
    'TMPDIR',
    'TEMP',
    'LANG',
    'LC_ALL',
];

export const CODEX_FLAGS = [
    '--ignore-user-config',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    '--json',
    '--config',
    '--disable',
];
export const CLAUDE_FLAGS = [
    '--print',
    '--output-format',
    '--verbose',
    '--tools',
    '--allowedTools',
    '--permission-mode',
    '--strict-mcp-config',
    '--mcp-config',
    '--no-session-persistence',
    '--setting-sources',
    '--disable-slash-commands',
    '--no-chrome',
];

export const CLAUDE_ENVIRONMENT_KEYS = [
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
];
