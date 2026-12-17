import type * as PlaywrightModule from 'playwright';

import fs from 'node:fs';
import {createRequire} from 'node:module';

import {BROWSER_INSTALL_REQUIRED} from './messages.js';

const require = createRequire(import.meta.url);

// Check the binary belonging to the MCP driver's Playwright version.
export function isDriverBrowserInstalled(): boolean {
    try {
        const driverRequire = createRequire(require.resolve('@playwright/mcp/package.json'));
        const {chromium} = driverRequire('playwright') as typeof PlaywrightModule;
        const executable = chromium.executablePath();
        fs.accessSync(executable, fs.constants.X_OK);
        return fs.statSync(executable).isFile();
    } catch {
        return false;
    }
}

// Installation is an explicit host step. A launch never downloads another driver.
export function assertDriverBrowserInstalled(): void {
    if (!isDriverBrowserInstalled()) throw new Error(BROWSER_INSTALL_REQUIRED);
}
