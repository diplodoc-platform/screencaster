// Preloaded in the tested CLI process only. Resolve against its actual build
// directory so the very same fixture exercises a standalone npm installation.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {registerHooks, syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const cli = pathToFileURL(realpathSync(process.argv[1]));
assert.equal(process.argv[2], '--config');
const root = path.dirname(process.argv[3]);
const agents = new Set(['codex.mjs', 'claude.mjs'].map((name) => path.join(root, name)));
const replacements = new Set([
    new URL('./browser/session.js', cli).href,
    new URL('./browser/browser-installation.js', cli).href,
]);
const replaced = new Set();
const fixture = {url: import.meta.url, shortCircuit: true};

registerHooks({
    resolve(specifier, context, nextResolve) {
        // The optional preview generator imports chromium during CLI startup.
        if (specifier === 'playwright') return fixture;
        if (/^(?:@playwright\/|playwright(?:-core)?(?:\/|$))/.test(specifier)) {
            throw new Error('Unexpected browser dependency in the synthetic run');
        }
        const resolved = nextResolve(specifier, context);
        if (replacements.has(resolved.url)) {
            replaced.add(resolved.url);
            return fixture;
        }
        if (/\/browser\/(?:session|browser-installation|runtime|driver)\.js$/.test(resolved.url)) {
            throw new Error('Unexpected browser module in the synthetic run');
        }
        return resolved;
    },
});

// Fail closed if either replacement stops matching. The local agent fixture
// alone may spawn the packaged stdio relay in its own process.
const spawn = childProcess.spawn;
childProcess.spawn = (executable, args, options) => {
    assert.equal(replaced.size, replacements.size, 'Browser seams must both be replaced');
    assert(agents.has(executable) && options.shell === false, 'Unexpected child process');
    return spawn(executable, args, options);
};
syncBuiltinESMExports();

export const chromium = Object.freeze({});
export function assertDriverBrowserInstalled() {
    assert.equal(replaced.size, replacements.size);
}

export class BrowserSession {
    constructor({url, videoDir}) {
        assert.equal(url, 'https://fixture.invalid/');
        assert.equal(videoDir, undefined);
    }
    async start() {
        this.active = true;
    }
    async snapshot() {
        assert(this.active);
        return '- heading "Screencaster fixture" [level=1]';
    }
    async screenshot(file) {
        assert(this.active);
        const {encodePng} = await import(new URL('./shared/raster.js', cli));
        const png = encodePng({width: 1, height: 1, data: Buffer.from([32, 96, 160, 255])});
        await writeFile(file, png, {mode: 0o600, flag: 'wx'});
        return {
            pixelWidth: 1,
            pixelHeight: 1,
            original: {path: file, sha256: createHash('sha256').update(png).digest('hex')},
        };
    }
    async close() {
        this.active = false;
    }
    async abort() {
        this.active = false;
    }
}
