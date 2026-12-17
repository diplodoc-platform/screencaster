import type {Dialog, FileChooser, Page} from 'playwright';
import type {ScriptPage} from './scripts/types.js';

import {BROWSER_DRIVER_SNAPSHOT_UNSUPPORTED, BROWSER_DRIVER_TARGET_CHANGED} from './messages.js';
import {DRIVER_REF_PATTERN, DRIVER_TITLE_WHITESPACE} from './patterns.js';
import {DEFAULT_TIMEOUT} from './config.js';
import {TargetLookupRejectedError} from './errors/tool-dispatch-rejected-error.js';

type SnapshotPage = Page & {
    ariaSnapshot?: (options: {mode: 'ai'; timeout: number}) => Promise<string>;
    _snapshotForAI?: (options: {timeout: number}) => Promise<{full: string}>;
};

// Playwright 1.58 exposes the ref-bearing page snapshot on its compatibility
// interface. Never substitute a plain ARIA tree without addressable targets.
function addressableSnapshot(page: SnapshotPage) {
    if (page.ariaSnapshot) return page.ariaSnapshot({mode: 'ai', timeout: DEFAULT_TIMEOUT});
    if (page._snapshotForAI)
        return page._snapshotForAI({timeout: DEFAULT_TIMEOUT}).then((value) => value.full);
    throw new Error(BROWSER_DRIVER_SNAPSHOT_UNSUPPORTED);
}

export class DriverPage {
    readonly page: Page;
    private epoch = 0;
    private refs = new Map<string, string>();
    private dialog?: Dialog;
    private chooser?: FileChooser;
    private suspended?: Promise<unknown>;

    constructor(page: Page) {
        this.page = page;
        (page as ScriptPage).__docsResolveRef = (ref) => this.resolve(ref);
        page.on('framenavigated', () => {
            this.epoch++;
            this.refs.clear();
        });
        page.on('dialog', (dialog) => {
            this.dialog = dialog;
        });
        page.on('filechooser', (chooser) => {
            this.chooser = chooser;
        });
    }

    locator(ref: string) {
        return this.page.locator('aria-ref=' + this.resolve(ref));
    }

    async verifySupported() {
        const tree = await addressableSnapshot(this.page);
        if (typeof tree !== 'string') throw new Error(BROWSER_DRIVER_SNAPSHOT_UNSUPPORTED);
    }

    modal() {
        if (this.dialog) {
            const message = JSON.stringify(this.dialog.message());
            return (
                this.pageHeader() +
                '### Modal state\n- ["' +
                this.dialog.type() +
                '" dialog with message ' +
                message +
                ']: can be handled by browser_handle_dialog\n'
            );
        }
        if (this.chooser)
            return (
                this.pageHeader() +
                '### Modal state\n- [File chooser]: can be handled by browser_file_upload\n'
            );
        return undefined;
    }

    async snapshot() {
        const modal = this.modal();
        if (modal) return modal;
        const epoch = this.epoch;
        const [title, tree] = await Promise.all([
            this.page.title(),
            addressableSnapshot(this.page),
        ]);
        if (epoch !== this.epoch) throw new Error(BROWSER_DRIVER_TARGET_CHANGED);
        const refs = new Map<string, string>();
        const rendered = tree.replace(DRIVER_REF_PATTERN, (_, native: string) => {
            const ref = epoch > 1 ? 'd' + epoch + '_' + native : native;
            refs.set(ref, native);
            return '[ref=' + ref + ']';
        });
        this.refs = refs;
        return (
            this.pageHeader() +
            '- Page Title: ' +
            title.replace(DRIVER_TITLE_WHITESPACE, ' ') +
            '\n### Snapshot\n```yaml\n' +
            rendered +
            '\n```'
        );
    }

    // A native dialog may suspend the operation that opened it. Yield its
    // ownership to the runtime, then join the original operation after answering.
    async interact(action: () => Promise<unknown>) {
        let notify!: () => void;
        const opened = new Promise<void>((resolve) => {
            notify = resolve;
        });
        this.page.once('dialog', notify);
        try {
            const running = action();
            await Promise.race([running, opened]);
            if (this.dialog) this.suspended = running;
        } finally {
            this.page.off('dialog', notify);
        }
    }

    async answer(accept: boolean, promptText?: string) {
        const dialog = this.dialog;
        if (!dialog) throw new Error(BROWSER_DRIVER_TARGET_CHANGED);
        this.dialog = undefined;
        const suspended = this.suspended;
        this.suspended = undefined;
        if (accept) await dialog.accept(promptText);
        else await dialog.dismiss();
        if (dialog.type() === 'beforeunload' && !accept) {
            await suspended?.catch(() => {});
        } else await suspended;
    }

    async upload(paths: string[]) {
        const chooser = this.chooser;
        if (!chooser) throw new Error(BROWSER_DRIVER_TARGET_CHANGED);
        this.chooser = undefined;
        await chooser.setFiles(paths);
    }

    private resolve(ref: string) {
        const native = this.refs.get(ref);
        if (!native) throw new TargetLookupRejectedError(BROWSER_DRIVER_TARGET_CHANGED);
        return native;
    }

    private pageHeader() {
        return '### Page\n- Page URL: ' + this.page.url() + '\n';
    }
}
