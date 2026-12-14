import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { moveDirectory, moveFile, removeTree, renameSyncWithRetry, renameWithRetry, replaceFile, replaceFileSync } from '../../DownloadEngine/util/files';

function failure(code: string): NodeJS.ErrnoException {
    return Object.assign(new Error(code), { code });
}

describe('renameWithRetry', () => {
    it('retries a rename that a virus scanner or an indexer holds up on Windows', async () => {
        let calls = 0;
        await renameWithRetry('a', 'b', {
            platform: 'win32',
            baseDelayMs: 1,
            rename: async () => {
                if (++calls < 4) {
                    throw failure(['EPERM', 'EBUSY', 'EACCES'][calls - 1]);
                }
            }
        });
        assert.strictEqual(calls, 4);
    });

    it('gives up after the retries and fails at once for other errors', async () => {
        let calls = 0;
        await assert.rejects(() => renameWithRetry('a', 'b', {
            platform: 'win32',
            baseDelayMs: 1,
            retries: 3,
            rename: async () => { calls++; throw failure('EPERM'); }
        }), /EPERM/);
        assert.strictEqual(calls, 4);

        calls = 0;
        await assert.rejects(() => renameWithRetry('a', 'b', {
            platform: 'win32',
            baseDelayMs: 1,
            rename: async () => { calls++; throw failure('ENOENT'); }
        }), /ENOENT/);
        assert.strictEqual(calls, 1);
    });

    it('does not retry on other platforms', async () => {
        let calls = 0;
        await assert.rejects(() => renameWithRetry('a', 'b', {
            platform: 'linux',
            rename: async () => { calls++; throw failure('EPERM'); }
        }), /EPERM/);
        assert.strictEqual(calls, 1);
    });
});

describe('renameSyncWithRetry', () => {
    it('retries a rename that a virus scanner or an indexer holds up on Windows, and waits between the attempts', () => {
        let calls = 0;
        const waits: number[] = [];
        renameSyncWithRetry('a', 'b', {
            platform: 'win32',
            rename: () => {
                if (++calls < 4) {
                    throw failure(['EPERM', 'EBUSY', 'EACCES'][calls - 1]);
                }
            },
            sleep: milliseconds => waits.push(milliseconds)
        });
        assert.strictEqual(calls, 4);
        assert.strictEqual(waits.length, 3);
        assert.ok(waits.every(wait => wait > 0 && wait <= 1000));
    });

    it('gives up after the retries and fails at once for other errors and on other platforms', () => {
        let calls = 0;
        assert.throws(() => renameSyncWithRetry('a', 'b', { platform: 'win32', retries: 3, rename: () => { calls++; throw failure('EPERM'); }, sleep: () => undefined }), /EPERM/);
        assert.strictEqual(calls, 4);

        calls = 0;
        assert.throws(() => renameSyncWithRetry('a', 'b', { platform: 'win32', rename: () => { calls++; throw failure('ENOENT'); }, sleep: () => undefined }), /ENOENT/);
        assert.strictEqual(calls, 1);

        calls = 0;
        assert.throws(() => renameSyncWithRetry('a', 'b', { platform: 'linux', rename: () => { calls++; throw failure('EPERM'); } }), /EPERM/);
        assert.strictEqual(calls, 1);
    });
});

describe('moveFile', () => {
    let directory: string;
    const crossDevice = async () => { throw failure('EXDEV'); };

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'move-file-'));
    });

    afterEach(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('renames the file when it can', async () => {
        const from = path.join(directory, 'from.txt');
        const to = path.join(directory, 'to.txt');
        fs.writeFileSync(from, 'content');
        await moveFile(from, to);
        assert.strictEqual(fs.readFileSync(to, 'utf8'), 'content');
        assert.ok(!fs.existsSync(from));
    });

    it('copies the file and removes the original when the rename crosses file systems', async () => {
        const from = path.join(directory, 'from.txt');
        const to = path.join(directory, 'to.txt');
        fs.writeFileSync(from, 'content');
        await moveFile(from, to, { rename: crossDevice });
        assert.strictEqual(fs.readFileSync(to, 'utf8'), 'content');
        assert.ok(!fs.existsSync(from));
    });

    it('keeps the mode of a file that it copies', async function () {
        if (process.platform === 'win32') {
            this.skip();
            return;
        }
        const from = path.join(directory, 'run.sh');
        const to = path.join(directory, 'copied.sh');
        fs.writeFileSync(from, '#!/bin/sh\n');
        fs.chmodSync(from, 0o755);
        await moveFile(from, to, { rename: crossDevice });
        assert.strictEqual(fs.statSync(to).mode & 0o777, 0o755);
    });

    it('moves a symbolic link as a link, also when its target does not exist', async function () {
        if (process.platform === 'win32') {
            this.skip();
            return;
        }
        const from = path.join(directory, 'link');
        const to = path.join(directory, 'moved-link');
        fs.symlinkSync('missing/target.txt', from);
        await moveFile(from, to, { rename: crossDevice });
        assert.strictEqual(fs.readlinkSync(to), 'missing/target.txt');
        assert.ok(!fs.existsSync(from) && fs.lstatSync(to).isSymbolicLink() === true);
    });

    it('replaces what is at the destination, as a rename does, and does not write through a link that is there', async function () {
        if (process.platform === 'win32') {
            this.skip();
            return;
        }
        const from = path.join(directory, 'from.txt');
        const untouched = path.join(directory, 'untouched.txt');
        const to = path.join(directory, 'to.txt');
        fs.writeFileSync(from, 'new');
        fs.writeFileSync(untouched, 'old');
        fs.symlinkSync(untouched, to);
        await moveFile(from, to, { rename: crossDevice });
        assert.strictEqual(fs.readFileSync(to, 'utf8'), 'new');
        assert.ok(!fs.lstatSync(to).isSymbolicLink());
        assert.strictEqual(fs.readFileSync(untouched, 'utf8'), 'old');
    });

    it('fails for other errors and leaves the original', async () => {
        const from = path.join(directory, 'from.txt');
        fs.writeFileSync(from, 'content');
        await assert.rejects(() => moveFile(from, path.join(directory, 'to.txt'), { platform: 'linux', rename: async () => { throw failure('EPERM'); } }), /EPERM/);
        assert.strictEqual(fs.readFileSync(from, 'utf8'), 'content');
    });
});

describe('moveDirectory', () => {
    let directory: string;
    const crossDevice = async () => { throw failure('EXDEV'); };
    const modeOf = (file: string) => fs.statSync(file).mode & 0o777;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'move-directory-'));
    });

    afterEach(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    // A folder with a sub folder and a script, and where it can be made, a link. The folders have permissions that a new folder would not get.
    function makeFolder(): string {
        const from = path.join(directory, 'from');
        fs.mkdirSync(path.join(from, 'private'), { recursive: true });
        fs.writeFileSync(path.join(from, 'run.sh'), '#!/bin/sh\n');
        fs.writeFileSync(path.join(from, 'private', 'key.txt'), 'key');
        if (process.platform !== 'win32') {
            fs.chmodSync(path.join(from, 'run.sh'), 0o755);
            fs.symlinkSync('run.sh', path.join(from, 'run-link'));
            fs.chmodSync(path.join(from, 'private'), 0o700);
            fs.chmodSync(from, 0o750);
        }
        return from;
    }

    function assertMoved(from: string, to: string): void {
        assert.ok(!fs.existsSync(from), 'the original is removed');
        assert.strictEqual(fs.readFileSync(path.join(to, 'run.sh'), 'utf8'), '#!/bin/sh\n');
        assert.strictEqual(fs.readFileSync(path.join(to, 'private', 'key.txt'), 'utf8'), 'key');
        if (process.platform !== 'win32') {
            assert.strictEqual(modeOf(to), 0o750);
            assert.strictEqual(modeOf(path.join(to, 'private')), 0o700);
            assert.strictEqual(modeOf(path.join(to, 'run.sh')), 0o755);
            assert.strictEqual(fs.readlinkSync(path.join(to, 'run-link')), 'run.sh');
        }
    }

    it('renames the folder with everything in it when it can', async () => {
        const from = makeFolder();
        const to = path.join(directory, 'to');
        await moveDirectory(from, to);
        assertMoved(from, to);
    });

    it('copies the folder when the rename crosses file systems, with the permissions of its folders and files and with its links', async () => {
        const from = makeFolder();
        const to = path.join(directory, 'to');
        await moveDirectory(from, to, { rename: crossDevice });
        assertMoved(from, to);
    });

    it('fails for other errors and leaves the original', async () => {
        const from = makeFolder();
        await assert.rejects(() => moveDirectory(from, path.join(directory, 'to'), { platform: 'linux', rename: async () => { throw failure('EPERM'); } }), /EPERM/);
        assert.strictEqual(fs.readFileSync(path.join(from, 'private', 'key.txt'), 'utf8'), 'key');
    });
});

describe('replaceFile', () => {
    let directory: string;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'replace-file-'));
    });

    afterEach(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    const variants: Array<[string, (temporary: string, destination: string) => Promise<void>]> = [
        ['replaceFile', replaceFile],
        ['replaceFileSync', async (temporary, destination) => replaceFileSync(temporary, destination)]
    ];
    for (const [name, replace] of variants) {
        it(`${name}: keeps the permissions of the file it replaces, as writing into it would, and replaces a link instead of writing through it`, async function () {
            if (process.platform === 'win32') {
                this.skip();
                return;
            }
            const destination = path.join(directory, 'tool.sh');
            const temporary = path.join(directory, 'new.tmp');
            fs.writeFileSync(destination, 'old');
            fs.chmodSync(destination, 0o755);
            fs.writeFileSync(temporary, 'new');
            fs.chmodSync(temporary, 0o644);
            await replace(temporary, destination);
            assert.strictEqual(fs.readFileSync(destination, 'utf8'), 'new');
            assert.strictEqual(fs.statSync(destination).mode & 0o777, 0o755);

            // The agent plugin made a read-only file writable to write into it.
            fs.chmodSync(destination, 0o444);
            fs.writeFileSync(temporary, 'newer');
            await replace(temporary, destination);
            assert.strictEqual(fs.statSync(destination).mode & 0o777, 0o644);

            const outside = path.join(directory, 'outside.txt');
            const link = path.join(directory, 'link.txt');
            fs.writeFileSync(outside, 'outside');
            fs.symlinkSync(outside, link);
            fs.writeFileSync(temporary, 'through');
            await replace(temporary, link);
            assert.ok(!fs.lstatSync(link).isSymbolicLink());
            assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'outside');
        });
    }
});

describe('removeTree', () => {
    let directory: string;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-tree-'));
    });

    afterEach(async () => {
        await removeTree(directory);
    });

    it('deletes read-only folders and files, like the agent', async () => {
        const root = path.join(directory, 'tree');
        const locked = path.join(root, 'locked');
        fs.mkdirSync(path.join(locked, 'inner'), { recursive: true });
        fs.writeFileSync(path.join(locked, 'inner', 'file.txt'), 'content');
        fs.writeFileSync(path.join(locked, 'read-only.txt'), 'content');
        fs.chmodSync(path.join(locked, 'read-only.txt'), 0o444);
        fs.chmodSync(path.join(locked, 'inner'), 0o555);
        fs.chmodSync(locked, 0o555);
        await removeTree(root);
        assert.ok(!fs.existsSync(root));
    });

    it('deletes a link to a read-only folder, and leaves that folder as it is', async function () {
        if (process.platform === 'win32') {
            this.skip();
            return;
        }
        const root = path.join(directory, 'tree');
        const outside = path.join(directory, 'outside');
        fs.mkdirSync(root);
        fs.mkdirSync(outside);
        fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
        fs.chmodSync(outside, 0o555);
        fs.symlinkSync(outside, path.join(root, 'link'));
        fs.chmodSync(root, 0o555);
        try {
            await removeTree(root);
            assert.ok(!fs.existsSync(root));
            assert.strictEqual(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep');
            assert.strictEqual(fs.statSync(outside).mode & 0o777, 0o555);
        } finally {
            fs.chmodSync(outside, 0o755);
        }
    });
});
