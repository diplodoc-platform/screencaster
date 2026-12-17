import type {ScriptPage} from './types.js';

// The driver binds a snapshot ref to one document. Standalone script fixtures
// may supply ordinary Playwright refs without using a running BrowserSession.
export function targetLocator(page: ScriptPage, ref: string) {
    return page.locator('aria-ref=' + (page.__docsResolveRef?.(ref) ?? ref));
}
