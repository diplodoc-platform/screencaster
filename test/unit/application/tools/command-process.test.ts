import {expect, it} from 'vitest';

import {execSchema, prepareExec} from '../../../../src/application/tools/command-transport.js';

it.skipIf(process.platform === 'win32')(
    'closes inherited stdout when a successful command leaves a descendant running',
    async () => {
        const script = `
            const {spawn} = require('node:child_process');
            const worker = spawn(process.execPath, ['-e', 'setTimeout(() => console.log("late"), 1000)'], {
                stdio: ['ignore', 'inherit', 'ignore'],
            });
            worker.unref();
            console.log(JSON.stringify({done: true}));
        `;
        const command = prepareExec(
            execSchema.parse({executable: process.execPath, args: ['-e', script]}),
            {directory: process.cwd(), env: {}, properties: new Set(), secrets: new Set()},
        );
        await expect(command({})(AbortSignal.timeout(3000))).resolves.toEqual({done: true});
    },
);
