import type {Browser, BrowserContext, BrowserContextOptions, Page} from 'playwright';
import type {McpResult} from '../transport/mcp/types.js';
import type {NetworkOrigins} from './driver-network.js';

import vm from 'node:vm';
import {chromium} from 'playwright';

import {writePrivateJson} from '../shared/private-files.js';
import {McpToolError} from '../transport/mcp/result.js';

import {BROWSER_CLOSE_TIMEOUT_MS, DEFAULT_TIMEOUT, MCP_NAVIGATION_TIMEOUT_MS} from './config.js';
import {
    BROWSER_CLOSURE_COULD_NOT_BE_CONFIRMED,
    BROWSER_DRIVER_ACTION_FAILED,
    BROWSER_DRIVER_START_FAILED,
    BROWSER_DRIVER_TIMEOUT,
} from './messages.js';
import {ToolDispatchRejectedError} from './errors/tool-dispatch-rejected-error.js';
import {BrowserContextLostError} from './errors/browser-context-lost-error.js';
import {assertDriverBrowserInstalled} from './browser-installation.js';
import {driverSchemas} from './driver-tools.js';
import {DriverPage} from './driver-page.js';
import {installOriginRules} from './driver-network.js';

type StartOptions = {
    headless: boolean;
    contextOptions: BrowserContextOptions;
    network: NetworkOrigins;
};
type Reply = NonNullable<McpResult>;
const text = (value: string): Reply => ({content: [{type: 'text', text: value}]});
const result = (value: unknown) => text('### Result\n' + JSON.stringify(value ?? null) + '\n');

async function bounded<T>(pending: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(BROWSER_DRIVER_TIMEOUT)), timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

// One driver instance owns exactly one browser, context and capture page.
// Tool calls share the receipt format used by the public Screencaster server.
export class BrowserDriver {
    private browser?: Browser;
    private context?: BrowserContext;
    private current?: DriverPage;
    private startup?: Promise<void>;
    private closing?: Promise<void>;

    isStopped() {
        return !this.browser && !this.startup;
    }

    async start(options: StartOptions) {
        assertDriverBrowserInstalled();
        this.closing = undefined;
        this.startup = this.open(options);
        try {
            await this.startup;
        } catch {
            throw new Error(BROWSER_DRIVER_START_FAILED);
        } finally {
            this.startup = undefined;
        }
    }

    stop() {
        this.closing ??= this.close();
        return this.closing;
    }

    // Only the typed program serializer and trusted host observers reach this
    // entry point. The native action dispatcher has no driver-code operation.
    async runProgram(code: string, timeoutMs = MCP_NAVIGATION_TIMEOUT_MS): Promise<Reply> {
        const {page} = this.active();
        try {
            const program = vm.runInNewContext('(' + code + ')', {
                URL,
                setTimeout,
                clearTimeout,
            }) as (page: Page) => Promise<unknown>;
            return result(await bounded(program(page), timeoutMs));
        } catch (error) {
            if (error instanceof ToolDispatchRejectedError) throw error;
            this.active();
            throw new McpToolError(BROWSER_DRIVER_ACTION_FAILED);
        }
    }

    async callTool(
        name: string,
        args: Record<string, unknown>,
        timeoutMs = MCP_NAVIGATION_TIMEOUT_MS,
    ): Promise<Reply> {
        try {
            if (name === 'browser_close') {
                await this.stop();
                return text('Browser closed');
            }
            const current = this.active();
            return await bounded(this.dispatch(current, name, args), timeoutMs);
        } catch (error) {
            if (
                error instanceof ToolDispatchRejectedError ||
                error instanceof BrowserContextLostError
            )
                throw error;
            throw new McpToolError(BROWSER_DRIVER_ACTION_FAILED);
        }
    }

    private async open({headless, contextOptions, network}: StartOptions) {
        this.browser = await chromium.launch({headless, args: ['--enable-cursor-compositing']});
        this.context = await this.browser.newContext(contextOptions);
        this.context.setDefaultTimeout(DEFAULT_TIMEOUT);
        this.context.setDefaultNavigationTimeout(MCP_NAVIGATION_TIMEOUT_MS);
        await installOriginRules(this.context, network);
        this.current = new DriverPage(await this.context.newPage());
        await this.current.verifySupported();
    }

    private async close() {
        await this.startup?.catch(() => {});
        const browser = this.browser;
        const context = this.context;
        try {
            try {
                if (context) await bounded(context.close(), BROWSER_CLOSE_TIMEOUT_MS);
            } finally {
                if (browser) await bounded(browser.close(), BROWSER_CLOSE_TIMEOUT_MS);
            }
        } catch {
            throw new Error(BROWSER_CLOSURE_COULD_NOT_BE_CONFIRMED);
        } finally {
            if (!browser?.isConnected()) {
                this.current = undefined;
                this.context = undefined;
                this.browser = undefined;
            }
        }
    }

    private active() {
        if (
            !this.current ||
            this.current.page.isClosed() ||
            !this.browser?.isConnected() ||
            this.current.page.context() !== this.context
        )
            throw new BrowserContextLostError();
        return this.current;
    }

    private async fillForm(current: DriverPage, args: Record<string, unknown>) {
        const {fields} = driverSchemas.browser_fill_form.parse(args);
        for (const {ref, type, value} of fields) {
            const locator = current.locator(ref);
            if (type === 'radio') await locator.check();
            else if (type === 'checkbox') await locator.setChecked(value === 'true');
            else if (type === 'combobox') await locator.selectOption({label: value});
            else await locator.fill(value);
        }
    }

    private async waitFor(page: Page, args: Record<string, unknown>) {
        const wait = driverSchemas.browser_wait_for.parse(args);
        if (wait.time !== undefined) await page.waitForTimeout(wait.time * 1000);
        if (wait.text) await page.getByText(wait.text).first().waitFor({state: 'visible'});
        if (wait.textGone) await page.getByText(wait.textGone).first().waitFor({state: 'hidden'});
    }

    private async dispatch(
        current: DriverPage,
        name: string,
        args: Record<string, unknown>,
    ): Promise<Reply> {
        const {page} = current;
        switch (name) {
            case 'browser_storage_state': {
                writePrivateJson(String(args.filename), await page.context().storageState());
                break;
            }
            case 'browser_snapshot':
                return text(await current.snapshot());
            case 'browser_navigate': {
                const {url} = driverSchemas.browser_navigate.parse(args);
                await current.interact(() => page.goto(url, {waitUntil: 'domcontentloaded'}));
                if (current.modal()) throw new McpToolError(BROWSER_DRIVER_ACTION_FAILED);
                break;
            }
            case 'browser_click': {
                const {ref, doubleClick, button, modifiers} =
                    driverSchemas.browser_click.parse(args);
                await current.interact(() =>
                    current
                        .locator(ref)
                        .click({button, modifiers, clickCount: doubleClick ? 2 : 1}),
                );
                break;
            }
            case 'browser_hover':
                await current.locator(driverSchemas.browser_hover.parse(args).ref).hover();
                break;
            case 'browser_press_key':
                await current.interact(() =>
                    page.keyboard.press(driverSchemas.browser_press_key.parse(args).key),
                );
                break;
            case 'browser_select_option': {
                const {ref, values} = driverSchemas.browser_select_option.parse(args);
                await current.interact(() => current.locator(ref).selectOption(values));
                break;
            }
            case 'browser_fill_form':
                await this.fillForm(current, args);
                break;
            case 'browser_wait_for':
                await this.waitFor(page, args);
                break;
            case 'browser_handle_dialog': {
                const {accept, promptText} = driverSchemas.browser_handle_dialog.parse(args);
                await current.answer(accept, promptText);
                break;
            }
            case 'browser_file_upload':
                await current.upload((args.paths ?? []) as string[]);
                break;
            case 'browser_take_screenshot': {
                const {
                    ref,
                    type = 'png',
                    fullPage,
                } = driverSchemas.browser_take_screenshot.parse(args);
                const bytes = ref
                    ? await current.locator(ref).screenshot({type})
                    : await page.screenshot({fullPage, type});
                return {
                    content: [
                        {type: 'image', data: bytes.toString('base64'), mimeType: 'image/' + type},
                    ],
                };
            }
            case 'browser_evaluate': {
                // User-authorized evaluation always runs inside the browser.
                const {ref, function: source} = driverSchemas.browser_evaluate.parse(args);
                if (ref)
                    return result(
                        await current.locator(ref).evaluate((element, body) => {
                            const evaluateElement = globalThis.eval('(' + body + ')') as (
                                element: Element,
                            ) => unknown;
                            return evaluateElement(element);
                        }, source),
                    );
                return result(await page.evaluate('(' + source + ')()'));
            }
            default:
                throw new ToolDispatchRejectedError(BROWSER_DRIVER_ACTION_FAILED);
        }
        return text(current.modal() ?? 'Browser operation completed');
    }
}
