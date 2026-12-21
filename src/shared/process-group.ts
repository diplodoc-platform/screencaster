import type {ChildProcess} from 'node:child_process';

// POSIX callers must spawn the child with detached: true so it owns its group.
export function trackProcessGroup(child: ChildProcess) {
    let released = false;
    function stop(signal: 'SIGTERM' | 'SIGKILL') {
        if (released || !child.pid) return;
        if (process.platform !== 'win32') {
            try {
                process.kill(-child.pid, signal);
                if (signal === 'SIGKILL') released = true;
                return;
            } catch {
                // The group may already be gone. Only signal a still-running leader.
            }
        }
        if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    }

    // A descendant can hold stdout open indefinitely, preventing the close event.
    child.once('exit', () => {
        stop('SIGKILL');
        released = true;
    });
    return stop;
}
