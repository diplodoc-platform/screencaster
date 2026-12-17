#!/usr/bin/env node
import {parseArgs} from 'node:util';

import {CLI_USAGE} from './application/cli-messages.js';
import {serveStdio} from './server/mcp/index.js';
import {loadLaunch} from './application/launch-options.js';
import {exitCodes} from './application/v2/runtime.js';
import {V2_ERRORS} from './application/v2/messages.js';
import {runPreparedConfig} from './run.js';

function flags() {
    try {
        return parseArgs({
            options: {
                help: {type: 'boolean'},
                config: {type: 'string'},
                directory: {type: 'string'},
                providers: {type: 'string'},
                storageState: {type: 'string'},
                policy: {type: 'string'},
            },
        }).values;
    } catch {
        throw new Error(CLI_USAGE);
    }
}

async function main() {
    const values = flags();
    if (values.help) {
        process.stdout.write(CLI_USAGE);
        return;
    }
    const launch = await loadLaunch(values);
    if (launch.version === 1) {
        const runtime = await serveStdio(launch.options);
        const stop = () =>
            runtime.close().catch(() => {
                process.exitCode = 1;
            });
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        return;
    }
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
        const report = await runPreparedConfig(
            launch.config,
            launch.baseDirectory,
            controller.signal,
        );
        process.stdout.write(JSON.stringify(report) + '\n');
        if (report.result.error) process.stderr.write(report.result.error + '\n');
        process.exitCode = exitCodes[report.result.status];
    } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
    }
}

await main().catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : V2_ERRORS.preparation) + '\n');
    process.exitCode = exitCodes.invalid;
});
