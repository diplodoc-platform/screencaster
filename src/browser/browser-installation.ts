import fs from 'node:fs';
import {chromium} from 'playwright';

import {BROWSER_INSTALL_REQUIRED} from './messages.js';

// The npm package supplies the driver. Installing browsers is an explicit host step.
export function isDriverBrowserInstalled(): boolean {
    return fs.existsSync(chromium.executablePath());
}

export function assertDriverBrowserInstalled(): void {
    if (!isDriverBrowserInstalled()) {
        throw new Error(BROWSER_INSTALL_REQUIRED);
    }
}
