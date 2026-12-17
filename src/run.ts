import type {V2Config} from './application/v2/schema.js';

import {loadLaunch} from './application/launch-options.js';
import {runAutonomous} from './application/v2/runner.js';
import {openLocalBridge} from './server/mcp/local-bridge.js';

export function runPreparedConfig(config: V2Config, baseDirectory: string, signal?: AbortSignal) {
    return runAutonomous(config, baseDirectory, openLocalBridge, signal);
}

/**
 * Run a private v2 JSON file without starting the compatibility stdio server.
 * @param file Config path relative to the caller's working directory.
 * @param signal Optional caller cancellation signal.
 * @returns Run directory and verified local results.
 */
export async function runFromConfig(file: string, signal?: AbortSignal) {
    const launch = await loadLaunch({config: file}, process.cwd(), true);
    return runPreparedConfig(launch.config, launch.baseDirectory, signal);
}
