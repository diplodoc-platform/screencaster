import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {INVALID_RELAY_ID} from './messages.js';
import {RELAY_ID_PATTERN} from './patterns.js';

// Only an opaque session ID crosses the CLI boundary. Derive a short local
// name so no part of an argument can specify a port, host or filesystem path.
export function relayEndpoint(id: string | undefined) {
    if (!id || !RELAY_ID_PATTERN.test(id)) throw new Error(INVALID_RELAY_ID);
    const name = createHash('sha256').update(id).digest('base64url').slice(0, 22);
    const directory = path.resolve(tmpdir(), 'sc-' + name);
    const address =
        process.platform === 'win32'
            ? String.raw`\\.\pipe\screencaster-` + name
            : path.join(directory, 'mcp');
    return {directory, address};
}
