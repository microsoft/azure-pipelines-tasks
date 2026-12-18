import * as fs from 'fs';
import * as path from 'path';
import { withRetry } from './concurrency';

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** On Windows an antivirus scanner or an indexer can hold a freshly written file for a moment, which fails the rename. */
export async function renameWithRetry(
    from: string,
    to: string,
    options: { rename?: (from: string, to: string) => Promise<void>; platform?: NodeJS.Platform; retries?: number; baseDelayMs?: number } = {}
): Promise<void> {
    const rename = options.rename ?? fs.promises.rename;
    if ((options.platform ?? process.platform) !== 'win32') {
        await rename(from, to);
        return;
    }
    await withRetry(() => rename(from, to), {
        retries: options.retries ?? 10,
        baseDelayMs: options.baseDelayMs ?? 50,
        maxDelayMs: 1000,
        shouldRetry: error => TRANSIENT_RENAME_CODES.has((error as NodeJS.ErrnoException | undefined)?.code ?? '')
    });
}

function blockingSleep(milliseconds: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** The permissions of a file that is replaced: the agent plugin wrote into the existing file, which kept them, such as an executable bit. */
function replacedMode(existing: fs.Stats | undefined): number | undefined {
    return process.platform !== 'win32' && existing?.isFile() ? (existing.mode & 0o777) | 0o200 : undefined;
}

/**
 * Renames a new file to `destination`. A file that is there already is replaced, and the new file keeps its permissions, made writable for
 * the owner. A link at the destination is replaced, not written through.
 */
export async function replaceFile(temporary: string, destination: string): Promise<void> {
    const mode = replacedMode(await fs.promises.lstat(destination).catch(() => undefined));
    if (mode !== undefined) {
        await fs.promises.chmod(temporary, mode);
    }
    await renameWithRetry(temporary, destination);
}

/** The same as replaceFile for a thread that may block, such as a worker thread. */
export function replaceFileSync(temporary: string, destination: string): void {
    const mode = replacedMode(fs.lstatSync(destination, { throwIfNoEntry: false }));
    if (mode !== undefined) {
        fs.chmodSync(temporary, mode);
    }
    renameSyncWithRetry(temporary, destination);
}

/**
 * Deletes a file, or a folder with everything in it. Like the agent (IOUtil.DeleteDirectory), read-only folders and files do not stop it:
 * when the deletion is refused, they are made writable for the owner and it is tried again. Links are deleted, not followed.
 */
export async function removeTree(target: string): Promise<void> {
    try {
        await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 1000 });
        return;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'EACCES' && code !== 'EPERM') {
            throw error;
        }
    }
    await makeWritable(target);
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 1000 });
}

async function makeWritable(target: string): Promise<void> {
    const stat = await fs.promises.lstat(target).catch(() => undefined);
    if (!stat || stat.isSymbolicLink()) {
        return;
    }
    // On Windows the owner write bit is the read-only attribute, which also blocks the deletion of a file; elsewhere only folders matter.
    if ((stat.mode & 0o200) === 0 && (stat.isDirectory() || process.platform === 'win32')) {
        await fs.promises.chmod(target, (stat.mode & 0o7777) | 0o200).catch(() => undefined);
    }
    if (stat.isDirectory()) {
        for (const entry of await fs.promises.readdir(target).catch(() => [] as string[])) {
            await makeWritable(path.join(target, entry));
        }
    }
}

/**
 * Moves a file or a symbolic link. A rename cannot cross file systems (EXDEV), and the temporary folder of the agent and the destination are on
 * different ones when the destination exists only inside a job container, for example. Then the entry is copied and the original removed.
 */
export async function moveFile(from: string, to: string, options: Parameters<typeof renameWithRetry>[2] = {}): Promise<void> {
    try {
        await renameWithRetry(from, to, options);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EXDEV') {
            throw error;
        }
    }
    const stat = await fs.promises.lstat(from);
    // A rename replaces the entry that is at the destination; it does not write through a link that is there.
    await fs.promises.rm(to, { force: true });
    if (stat.isSymbolicLink()) {
        await fs.promises.symlink(await fs.promises.readlink(from), to);
    } else {
        await fs.promises.copyFile(from, to);
        await fs.promises.chmod(to, stat.mode & 0o7777);
    }
    await fs.promises.unlink(from);
}

/**
 * Moves a folder with everything in it. A rename keeps the permissions of the folder and of everything in it. When the destination is on another
 * file system (EXDEV), the folder is made there, its entries are moved one by one, it gets the permissions of the original, and the original is
 * removed.
 */
export async function moveDirectory(from: string, to: string, options: Parameters<typeof renameWithRetry>[2] = {}): Promise<void> {
    try {
        await renameWithRetry(from, to, options);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EXDEV') {
            throw error;
        }
    }
    const stat = await fs.promises.lstat(from);
    await fs.promises.mkdir(to);
    for (const entry of await fs.promises.readdir(from, { withFileTypes: true })) {
        const source = path.join(from, entry.name);
        const target = path.join(to, entry.name);
        if (entry.isDirectory()) {
            await moveDirectory(source, target, options);
        } else {
            await moveFile(source, target, options);
        }
    }
    // Set last, so that a folder without write permission can still be filled.
    await fs.promises.chmod(to, stat.mode & 0o7777);
    await fs.promises.rmdir(from);
}

/** The same as renameWithRetry for a thread that may block, such as a worker thread: the waits between the attempts block the thread. */
export function renameSyncWithRetry(
    from: string,
    to: string,
    options: { rename?: (from: string, to: string) => void; platform?: NodeJS.Platform; retries?: number; baseDelayMs?: number; sleep?: (milliseconds: number) => void } = {}
): void {
    const rename = options.rename ?? fs.renameSync;
    if ((options.platform ?? process.platform) !== 'win32') {
        rename(from, to);
        return;
    }
    const retries = options.retries ?? 10;
    const baseDelay = options.baseDelayMs ?? 50;
    const sleep = options.sleep ?? blockingSleep;
    for (let attempt = 0; ; attempt++) {
        try {
            rename(from, to);
            return;
        } catch (error) {
            if (attempt >= retries || !TRANSIENT_RENAME_CODES.has((error as NodeJS.ErrnoException | undefined)?.code ?? '')) {
                throw error;
            }
            const backoff = Math.min(1000, baseDelay * 2 ** attempt);
            sleep(Math.round(backoff / 2 + Math.random() * backoff / 2));
        }
    }
}
