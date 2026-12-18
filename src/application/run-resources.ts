import {MAX_CLEANUP_MS} from './config.js';

type Dispose = () => void | Promise<unknown>;

// Each disposer may also be joined early, e.g. to drain tool calls before export.
// Count only time spent in cleanup against the shared budget.
export class RunResources {
    private readonly disposers: Array<() => Promise<boolean>> = [];
    private remaining = MAX_CLEANUP_MS;
    private closing?: Promise<boolean>;

    defer(dispose: Dispose) {
        let pending: Promise<boolean> | undefined;
        const join = () => {
            pending ??= this.release(dispose);
            return pending;
        };
        this.disposers.push(join);
        return join;
    }

    close() {
        this.closing ??= this.drain();
        return this.closing;
    }

    private async drain() {
        let clean = true;
        for (const join of this.disposers.reverse()) {
            if (!(await join())) clean = false;
        }
        return clean;
    }

    private async release(dispose: Dispose) {
        const start = Date.now();
        let timer: NodeJS.Timeout | undefined;
        try {
            const expired = new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), this.remaining);
            });
            return await Promise.race([Promise.resolve(dispose()).then(() => true), expired]);
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            this.remaining = Math.max(0, this.remaining - Math.max(0, Date.now() - start));
        }
    }
}
