export {
    MAX_SOURCE_BYTES,
    SOURCE_TIMEOUT_MS as INSTRUCTION_FETCH_TIMEOUT_MS,
} from '../shared/sources/config.js';

export const MAX_PLAN_STEPS = 200;
export const MAX_PLAN_ACTION_CHARS = 20_000;
export const MAX_EXPECTED_RESULT_CHARS = 4000;
export const MAX_SOURCE_QUOTE_CHARS = 20_000;

export const MARKDOWN_ACCEPT_HEADER = 'text/markdown, text/plain;q=0.9';

export const MAX_TASK_PARAMETERS_BYTES = 64 * 1024;
export const MAX_HTML_DEPTH = 100;
export const IGNORED_TAGS = new Set([
    'script',
    'style',
    'template',
    'svg',
    'iframe',
    'noscript',
    'object',
    'embed',
    'canvas',
]);
export const BLOCK_TAGS = new Set([
    'p',
    'section',
    'article',
    'main',
    'div',
    'header',
    'footer',
    'address',
    'blockquote',
    'ul',
    'ol',
    'table',
    'dl',
]);
