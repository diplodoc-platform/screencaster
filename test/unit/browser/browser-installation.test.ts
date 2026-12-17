import type * as PlaywrightModule from 'playwright';

import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';

import {
    assertDriverBrowserInstalled,
    isDriverBrowserInstalled,
} from '../../../src/browser/browser-installation.js';
import {BROWSER_INSTALL_REQUIRED} from '../../../src/browser/messages.js';

// The driver can have a different Playwright version from the package root.
// Only stub the path lookup on that version. No browser or MCP process is started.
const mcpPackage = createRequire(import.meta.url).resolve('@playwright/mcp/package.json');
const {chromium} = createRequire(mcpPackage)('playwright') as typeof PlaywrightModule;

afterEach(() => vi.restoreAllMocks());

it('accepts a regular executable resolved by the MCP driver dependency', () => {
    const lookup = vi.spyOn(chromium, 'executablePath').mockReturnValue(process.execPath);
    const access = vi.spyOn(fs, 'accessSync');
    expect(isDriverBrowserInstalled()).toBe(true);
    expect(lookup).toHaveBeenCalledOnce();
    expect(access).toHaveBeenCalledWith(process.execPath, fs.constants.X_OK);
    expect(assertDriverBrowserInstalled).not.toThrow();
});

it('rejects directories even when they are accessible', () => {
    vi.spyOn(chromium, 'executablePath').mockReturnValue(path.dirname(process.execPath));
    expect(isDriverBrowserInstalled()).toBe(false);
    expect(assertDriverBrowserInstalled).toThrow(BROWSER_INSTALL_REQUIRED);
});

it('rejects a missing binary without attempting installation', () => {
    vi.spyOn(chromium, 'executablePath').mockReturnValue(path.join(process.execPath, 'absent'));
    expect(isDriverBrowserInstalled()).toBe(false);
    expect(assertDriverBrowserInstalled).toThrow(BROWSER_INSTALL_REQUIRED);
});

it('rejects a file that cannot be executed without disclosing the underlying error', () => {
    vi.spyOn(chromium, 'executablePath').mockReturnValue(process.execPath);
    const access = vi.spyOn(fs, 'accessSync').mockImplementation(() => {
        throw new Error('private executable path');
    });
    expect(isDriverBrowserInstalled()).toBe(false);
    expect(access).toHaveBeenCalledWith(process.execPath, fs.constants.X_OK);
    expect(assertDriverBrowserInstalled).toThrow(new Error(BROWSER_INSTALL_REQUIRED));
});
