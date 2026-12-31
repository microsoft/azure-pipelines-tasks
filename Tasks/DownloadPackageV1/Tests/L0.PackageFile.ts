import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pipeline } from 'stream';
import * as zlib from 'zlib';

const tar = require('tar-fs');

// PackageFile constructor uses tl.getVariable('Agent.TempDirectory').
// We stub the task-lib module to avoid any real task-lib side effects.
import * as tl from 'azure-pipelines-task-lib/task';
import { PackageFile } from '../packagefile';

interface ZipEntryForTest {
    name: string;
    content: string;
    mode?: number;
}

function createZip(entries: ZipEntryForTest[]): Buffer {
    const localEntries: Buffer[] = [];
    const centralEntries: Buffer[] = [];
    let localEntriesSize = 0;

    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const content = Buffer.from(entry.content);
        const checksum = crc32(content);
        const localEntry = Buffer.alloc(30 + name.length + content.length);
        localEntry.writeUInt32LE(0x04034b50, 0);
        localEntry.writeUInt16LE(20, 4);
        localEntry.writeUInt32LE(checksum, 14);
        localEntry.writeUInt32LE(content.length, 18);
        localEntry.writeUInt32LE(content.length, 22);
        localEntry.writeUInt16LE(name.length, 26);
        name.copy(localEntry, 30);
        content.copy(localEntry, 30 + name.length);
        localEntries.push(localEntry);

        const centralEntry = Buffer.alloc(46 + name.length);
        centralEntry.writeUInt32LE(0x02014b50, 0);
        centralEntry.writeUInt16LE((3 << 8) | 20, 4);
        centralEntry.writeUInt16LE(20, 6);
        centralEntry.writeUInt32LE(checksum, 16);
        centralEntry.writeUInt32LE(content.length, 20);
        centralEntry.writeUInt32LE(content.length, 24);
        centralEntry.writeUInt16LE(name.length, 28);
        centralEntry.writeUInt32LE(((entry.mode || 0o100644) << 16) >>> 0, 38);
        centralEntry.writeUInt32LE(localEntriesSize, 42);
        name.copy(centralEntry, 46);
        centralEntries.push(centralEntry);
        localEntriesSize += localEntry.length;
    }

    const centralDirectory = Buffer.concat(centralEntries);
    const endOfCentralDirectory = Buffer.alloc(22);
    endOfCentralDirectory.writeUInt32LE(0x06054b50, 0);
    endOfCentralDirectory.writeUInt16LE(entries.length, 8);
    endOfCentralDirectory.writeUInt16LE(entries.length, 10);
    endOfCentralDirectory.writeUInt32LE(centralDirectory.length, 12);
    endOfCentralDirectory.writeUInt32LE(localEntriesSize, 16);

    return Buffer.concat([...localEntries, centralDirectory, endOfCentralDirectory]);
}

function crc32(content: Buffer): number {
    let checksum = 0xFFFFFFFF;
    for (const byte of content) {
        checksum ^= byte;
        for (let bit = 0; bit < 8; bit++) {
            checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xEDB88320 : 0);
        }
    }
    return (checksum ^ 0xFFFFFFFF) >>> 0;
}

describe('DownloadPackageV1 L0 Suite - PackageFile Unit Behavior', function () {
    const originalGetVariable = tl.getVariable;
    const originalGetPipelineFeature = tl.getPipelineFeature;
    let disableZipEntryValidation = false;

    beforeEach(() => {
        // Stub getVariable to return a known temp dir without touching the filesystem
        (tl as any).getVariable = (name: string) => {
            if (name === 'Agent.TempDirectory') return '/mock/agent/temp';
            return undefined;
        };
        disableZipEntryValidation = false;
        (tl as any).getPipelineFeature = (name: string) => {
            assert.strictEqual(name, 'DownloadPackage.DisableZipEntryValidation');
            return disableZipEntryValidation;
        };
    });

    afterEach(() => {
        (tl as any).getVariable = originalGetVariable;
        (tl as any).getPipelineFeature = originalGetPipelineFeature;
    });

    describe('Constructor path resolution', function () {
        it('places file in temp directory when extract is true', () => {
            const pf = new PackageFile(true, '/dest/output', 'mypackage.nupkg');

            assert.strictEqual(pf.downloadPath, path.resolve('/mock/agent/temp', 'mypackage.nupkg'));
        });

        it('places file in destination directory when extract is false', () => {
            const pf = new PackageFile(false, '/dest/output', 'mypackage.nupkg');

            assert.strictEqual(pf.downloadPath, path.resolve('/dest/output', 'mypackage.nupkg'));
        });

        it('allows nested relative package file paths', () => {
            const pf = new PackageFile(false, '/dest/output', 'lib/mypackage.jar');

            assert.strictEqual(pf.downloadPath, path.resolve('/dest/output', 'lib/mypackage.jar'));
        });

        it('handles .tgz extension the same way', () => {
            const pf = new PackageFile(true, '/dest', 'pkg.tgz');

            assert.strictEqual(pf.downloadPath, path.resolve('/mock/agent/temp', 'pkg.tgz'));
        });

        it('handles .crate extension the same way', () => {
            const pf = new PackageFile(true, '/dest', 'pkg.crate');

            assert.strictEqual(pf.downloadPath, path.resolve('/mock/agent/temp', 'pkg.crate'));
        });

        for (const filename of [
            '../outside.txt',
            'nested/../../outside.txt',
            '/etc/cron.d/package-task',
            'C:\\Windows\\Temp\\package-task',
            '\\\\server\\share\\package-task'
        ]) {
            it(`rejects unsafe package file path ${filename}`, () => {
                assert.throws(() => new PackageFile(false, '/dest/output', filename));
            });
        }
    });

    describe('process() behavior', function () {
        it('returns immediately when extract is false (no-op)', async () => {
            const pf = new PackageFile(false, '/dest', 'pkg.nupkg');

            // Should resolve without error — no extraction attempted
            await pf.process();
        });
    });

    describe('Link validation', function () {
        let testRoot: string;
        let destination: string;
        let outside: string;

        beforeEach(() => {
            testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'download-package-'));
            destination = path.join(testRoot, 'destination');
            outside = path.join(testRoot, 'outside');
            fs.mkdirSync(destination);
            fs.mkdirSync(outside);
        });

        afterEach(async () => {
            await fs.promises.rm(testRoot, { recursive: true, force: true, maxRetries: 3 });
        });

        function createDirectoryLink(target: string, linkPath: string): void {
            fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
        }

        function writePackageArchive(entries: ZipEntryForTest[]): string {
            const archivePath = path.join(testRoot, 'package.nupkg');
            fs.writeFileSync(archivePath, createZip(entries));
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return testRoot;
                return undefined;
            };
            return archivePath;
        }

        async function writeTarArchive(
            entries = [{ name: 'entry.txt', content: 'package contents' }],
            links: { name: string; target: string }[] = []
        ): Promise<string> {
            const input = path.join(testRoot, 'tar-input');
            fs.mkdirSync(input);
            for (const entry of entries) {
                const filePath = path.join(input, entry.name);
                fs.mkdirSync(path.dirname(filePath), { recursive: true });
                fs.writeFileSync(filePath, entry.content);
            }
            for (const link of links) {
                const linkPath = path.join(input, link.name);
                fs.mkdirSync(path.dirname(linkPath), { recursive: true });
                fs.symlinkSync(link.target, linkPath, 'file');
            }
            const archivePath = path.join(testRoot, 'package.tgz');
            await new Promise<void>((resolve, reject) => {
                pipeline(
                    tar.pack(input),
                    zlib.createGzip(),
                    fs.createWriteStream(archivePath),
                    error => error ? reject(error) : resolve()
                );
            });
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return testRoot;
                return undefined;
            };
            return archivePath;
        }

        it('waits for npm extraction and overwrites regular nested files', async () => {
            fs.mkdirSync(path.join(destination, 'lib'));
            fs.writeFileSync(path.join(destination, 'lib', 'target.txt'), 'original contents');
            await writeTarArchive([
                { name: 'lib/target.txt', content: 'replacement contents' },
                { name: '..cache/target.txt', content: 'nested contents' }
            ]);

            await new PackageFile(true, destination, 'package.tgz').process();

            assert.strictEqual(fs.readFileSync(path.join(destination, 'lib', 'target.txt'), 'utf8'), 'replacement contents');
            assert.strictEqual(fs.readFileSync(path.join(destination, '..cache', 'target.txt'), 'utf8'), 'nested contents');
        });

        for (const linkType of ['existing', 'dangling', 'chained', 'linked parent', 'dangling linked parent', 'empty member']) {
            it(`rejects a TAR write through an outside file link (${linkType})`, async () => {
                const sibling = path.join(testRoot, 'destination-sibling');
                fs.mkdirSync(sibling);
                const targetPath = path.join(sibling, 'target.txt');
                if (!linkType.startsWith('dangling')) {
                    fs.writeFileSync(targetPath, 'original contents');
                }
                let linkTarget = targetPath;
                if (linkType === 'chained') {
                    linkTarget = path.join(destination, 'forwarder');
                    fs.symlinkSync(targetPath, linkTarget, 'file');
                } else if (linkType.endsWith('linked parent')) {
                    createDirectoryLink(sibling, path.join(destination, 'target-parent'));
                    linkTarget = path.join(destination, 'target-parent', 'target.txt');
                }
                fs.mkdirSync(path.join(destination, 'nested'));
                fs.symlinkSync(linkTarget, path.join(destination, 'nested', 'entry.txt'), 'file');
                await writeTarArchive([{ name: 'nested/entry.txt', content: linkType === 'empty member' ? '' : 'package contents' }]);

                await assert.rejects(() => new PackageFile(true, destination, 'package.tgz').process(), /InvalidArchiveEntryLink/);

                if (linkType.startsWith('dangling')) {
                    assert.strictEqual(fs.existsSync(targetPath), false);
                } else {
                    assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'original contents');
                }
            });
        }

        for (const linkType of ['existing', 'dangling', 'chained dangling', 'linked parent']) {
            it(`allows a TAR write through an internal file link (${linkType})`, async () => {
                fs.mkdirSync(path.join(destination, '..cache'));
                const targetPath = path.join(destination, '..cache', 'target.txt');
                if (linkType === 'existing') {
                    fs.writeFileSync(targetPath, 'original contents');
                }
                let linkTarget = path.join('..cache', 'target.txt');
                if (linkType === 'chained dangling') {
                    fs.symlinkSync(linkTarget, path.join(destination, 'forwarder'), 'file');
                    linkTarget = 'forwarder';
                } else if (linkType === 'linked parent') {
                    createDirectoryLink(path.join(destination, '..cache'), path.join(destination, 'target-parent'));
                    linkTarget = path.join('target-parent', 'target.txt');
                }
                fs.symlinkSync(linkTarget, path.join(destination, 'entry.txt'), 'file');
                await writeTarArchive();

                await new PackageFile(true, destination, 'package.tgz').process();

                assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'package contents');
                assert.ok(fs.lstatSync(path.join(destination, 'entry.txt')).isSymbolicLink());
            });
        }

        describe('POSIX TAR link-target resolution', function () {
            before(function () {
                if (process.platform === 'win32') {
                    this.skip();
                }
            });

            for (const targetExists of [true, false]) {
                it(`rejects an outside target after a linked directory and parent segment (existing: ${targetExists})`, async () => {
                    fs.mkdirSync(path.join(outside, 'deep'));
                    const targetPath = path.join(outside, 'target.txt');
                    if (targetExists) {
                        fs.writeFileSync(targetPath, 'original contents');
                    }
                    const lexicalTarget = path.join(destination, 'target.txt');
                    fs.writeFileSync(lexicalTarget, 'internal contents');
                    createDirectoryLink(path.join(outside, 'deep'), path.join(destination, 'alias'));
                    fs.symlinkSync('alias/../target.txt', path.join(destination, 'entry.txt'), 'file');
                    await writeTarArchive();

                    await assert.rejects(() => new PackageFile(true, destination, 'package.tgz').process(), /InvalidArchiveEntryLink/);

                    assert.strictEqual(fs.readFileSync(lexicalTarget, 'utf8'), 'internal contents');
                    if (targetExists) {
                        assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'original contents');
                    } else {
                        assert.strictEqual(fs.existsSync(targetPath), false);
                    }
                });

                it(`allows an internal target after a linked directory and parent segment (existing: ${targetExists})`, async () => {
                    const parent = path.join(destination, 'real');
                    fs.mkdirSync(path.join(parent, 'deep'), { recursive: true });
                    const targetPath = path.join(parent, 'target.txt');
                    if (targetExists) {
                        fs.writeFileSync(targetPath, 'original contents');
                    }
                    const lexicalTarget = path.join(testRoot, 'target.txt');
                    fs.writeFileSync(lexicalTarget, 'outside contents');
                    createDirectoryLink(path.join(parent, 'deep'), path.join(testRoot, 'alias'));
                    fs.symlinkSync('../alias/../target.txt', path.join(destination, 'entry.txt'), 'file');
                    await writeTarArchive();

                    await new PackageFile(true, destination, 'package.tgz').process();

                    assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'package contents');
                    assert.strictEqual(fs.readFileSync(lexicalTarget, 'utf8'), 'outside contents');
                });
            }

            it('preserves internal symbolic links supplied by a TAR archive', async () => {
                await writeTarArchive(
                    [{ name: 'target.txt', content: 'package contents' }],
                    [{ name: 'entry.txt', target: 'target.txt' }]
                );

                await new PackageFile(true, destination, 'package.tgz').process();

                assert.ok(fs.lstatSync(path.join(destination, 'entry.txt')).isSymbolicLink());
                assert.strictEqual(fs.readFileSync(path.join(destination, 'entry.txt'), 'utf8'), 'package contents');
            });

            it('resolves linked ancestors physically before selecting the TAR extraction root', async () => {
                fs.mkdirSync(path.join(outside, 'deep'));
                fs.mkdirSync(path.join(outside, 'output'));
                createDirectoryLink(path.join(outside, 'deep'), path.join(testRoot, 'alias'));
                const linkedParent = path.join(testRoot, 'linked-parent');
                fs.symlinkSync('alias/..', linkedParent, 'dir');
                await writeTarArchive();

                await new PackageFile(true, path.join(linkedParent, 'output'), 'package.tgz').process();

                assert.strictEqual(fs.readFileSync(path.join(outside, 'output', 'entry.txt'), 'utf8'), 'package contents');
                assert.strictEqual(fs.existsSync(path.join(testRoot, 'output')), false);
            });
        });

        it('rejects a TAR write through a circular file link', async () => {
            fs.symlinkSync('forwarder', path.join(destination, 'entry.txt'), 'file');
            fs.symlinkSync('entry.txt', path.join(destination, 'forwarder'), 'file');
            await writeTarArchive();

            await assert.rejects(() => new PackageFile(true, destination, 'package.tgz').process(), /InvalidArchiveEntryLink/);
        });

        it('allows a link above a new TAR extraction destination', async () => {
            const linkedParent = path.join(testRoot, 'linked-parent');
            createDirectoryLink(outside, linkedParent);
            await writeTarArchive();

            await new PackageFile(true, path.join(linkedParent, 'new-output'), 'package.tgz').process();

            assert.strictEqual(fs.readFileSync(path.join(outside, 'new-output', 'entry.txt'), 'utf8'), 'package contents');
        });

        it('rejects a TAR write through an outside directory link', async () => {
            createDirectoryLink(outside, path.join(destination, 'nested'));
            await writeTarArchive([{ name: 'nested/entry.txt', content: 'package contents' }]);

            await assert.rejects(() => new PackageFile(true, destination, 'package.tgz').process());

            assert.strictEqual(fs.existsSync(path.join(outside, 'entry.txt')), false);
        });

        it('does not extract a TAR archive when extraction is disabled', async () => {
            const targetPath = path.join(outside, 'target.txt');
            fs.writeFileSync(targetPath, 'original contents');
            fs.symlinkSync(targetPath, path.join(destination, 'entry.txt'), 'file');
            await writeTarArchive();

            await new PackageFile(false, destination, 'package.tgz').process();

            assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'original contents');
        });

        for (const archiveType of ['missing', 'invalid gzip', 'truncated gzip', 'invalid tar']) {
            it(`propagates a TAR extraction error for ${archiveType}`, async () => {
                const archivePath = await writeTarArchive();
                if (archiveType === 'missing') {
                    fs.unlinkSync(archivePath);
                } else if (archiveType === 'invalid gzip') {
                    fs.writeFileSync(archivePath, 'not a gzip archive');
                } else if (archiveType === 'truncated gzip') {
                    const archive = fs.readFileSync(archivePath);
                    fs.writeFileSync(archivePath, archive.subarray(0, archive.length - 8));
                } else {
                    fs.writeFileSync(archivePath, zlib.gzipSync('not a tar archive'));
                }

                await assert.rejects(() => new PackageFile(true, destination, 'package.tgz').process());
            });
        }

        it('extracts a regular NuGet package', async () => {
            const archivePath = path.join(testRoot, 'package.nupkg');
            fs.copyFileSync(path.join(__dirname, 'helpers', 'inputs', 'nugetFile.nupkg'), archivePath);
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return testRoot;
                return undefined;
            };
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await pf.process();

            assert.ok(fs.readdirSync(destination).length > 0);
        });

        it('rejects an outside symbolic link archive entry and removes it', async () => {
            writePackageArchive([
                { name: 'pivot', content: outside, mode: 0o120777 }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process(), {
                message: tl.loc('InvalidArchiveEntryLink', 'pivot')
            });
            assert.throws(() => fs.lstatSync(path.join(destination, 'pivot')), { code: 'ENOENT' });
        });

        it('rejects a duplicate file write through an outside link', async () => {
            const targetPath = path.join(outside, 'target.txt');
            fs.writeFileSync(targetPath, 'original contents');
            writePackageArchive([
                { name: 'pivot', content: '../outside/target.txt', mode: 0o120777 },
                { name: 'pivot', content: 'unexpected write' }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process(), {
                message: tl.loc('InvalidArchiveEntryLink', 'pivot')
            });
            assert.strictEqual(fs.readFileSync(targetPath, 'utf8'), 'original contents');
            assert.throws(() => fs.lstatSync(path.join(destination, 'pivot')), { code: 'ENOENT' });
        });

        it('rejects writes through a UNC link before writing outside on Windows', async function () {
            if (process.platform !== 'win32') {
                this.skip();
            }
            const drive = path.parse(outside).root;
            const uncOutside = `\\\\localhost\\${drive[0]}$\\${outside.slice(drive.length)}`;
            if (!fs.existsSync(uncOutside)) {
                this.skip();
            }
            writePackageArchive([
                { name: 'pivot', content: uncOutside, mode: 0o120777 },
                { name: 'pivot/target.txt', content: 'unexpected write' }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process());

            assert.strictEqual(fs.existsSync(path.join(outside, 'target.txt')), false);
            assert.throws(() => fs.lstatSync(path.join(destination, 'pivot')), { code: 'ENOENT' });
        });

        it('preserves an existing file when a symbolic link entry fails', async () => {
            const existingFile = path.join(destination, 'pivot');
            fs.writeFileSync(existingFile, 'existing contents');
            writePackageArchive([{ name: 'pivot', content: outside, mode: 0o120777 }]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process());

            assert.strictEqual(fs.readFileSync(existingFile, 'utf8'), 'existing contents');
        });

        it('allows internal file and directory links', async () => {
            writePackageArchive([
                { name: 'lib/target.txt', content: 'package contents' },
                { name: 'link', content: 'lib/target.txt', mode: 0o120777 },
                { name: 'directory-link', content: 'lib', mode: 0o120777 }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await pf.process();

            for (const file of ['link', 'directory-link/target.txt']) {
                assert.strictEqual(fs.readFileSync(path.join(destination, file), 'utf8'), 'package contents');
            }
            assert.ok(fs.lstatSync(path.join(destination, 'link')).isSymbolicLink());
        });

        it('does not leave an outside link after extraction fails on a later entry', async () => {
            writePackageArchive([
                { name: 'pivot', content: '../outside', mode: 0o120777 },
                { name: 'pivot/target.txt', content: 'unexpected write' }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process());

            assert.strictEqual(fs.existsSync(path.join(outside, 'target.txt')), false);
            assert.throws(() => fs.lstatSync(path.join(destination, 'pivot')), { code: 'ENOENT' });
        });

        it('removes an outside link created beneath an internal directory link', async () => {
            writePackageArchive([
                { name: 'real/seed.txt', content: 'package contents' },
                { name: 'alias', content: 'real', mode: 0o120777 },
                { name: 'alias/escape', content: outside, mode: 0o120777 }
            ]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await assert.rejects(() => pf.process(), /InvalidArchiveEntryLink/);

            assert.throws(() => fs.lstatSync(path.join(destination, 'real', 'escape')), { code: 'ENOENT' });
        });

        it('restores outside-link extraction when the rollback feature is enabled', async () => {
            disableZipEntryValidation = true;
            writePackageArchive([{ name: 'link', content: outside, mode: 0o120777 }]);
            const pf = new PackageFile(true, destination, 'package.nupkg');

            await pf.process();

            assert.strictEqual(fs.realpathSync(path.join(destination, 'link')), fs.realpathSync(outside));
        });

        it('rejects a linked direct-download destination root', () => {
            const linkedDestination = path.join(testRoot, 'linked-destination');
            createDirectoryLink(destination, linkedDestination);

            const pf = new PackageFile(false, linkedDestination, 'package.jar');

            assert.throws(() => pf.removeExisting());
        });

        it('rejects a linked parent beneath the destination', () => {
            createDirectoryLink(outside, path.join(destination, 'lib'));
            const pf = new PackageFile(false, destination, 'lib/package.jar');

            assert.throws(() => pf.removeExisting());
        });

        it('rejects a linked final target', () => {
            createDirectoryLink(outside, path.join(destination, 'package.jar'));
            const pf = new PackageFile(false, destination, 'package.jar');

            assert.throws(() => pf.createWriteStream());
        });

        it('revalidates the temporary archive before extraction', async () => {
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return destination;
                return undefined;
            };
            createDirectoryLink(outside, path.join(destination, 'package.nupkg'));
            const pf = new PackageFile(true, '/dest/output', 'package.nupkg');

            await assert.rejects(() => pf.process(), /InvalidPackageFileLink/);
        });

        it('rejects a linked extraction destination root', async () => {
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return destination;
                return undefined;
            };
            const archivePath = path.join(destination, 'package.nupkg');
            fs.writeFileSync(archivePath, 'archive content');
            const linkedDestination = path.join(testRoot, 'linked-destination');
            createDirectoryLink(outside, linkedDestination);
            const pf = new PackageFile(true, linkedDestination, 'package.nupkg');

            await assert.rejects(() => pf.process(), {
                message: tl.loc('InvalidPackageDestinationLink', path.resolve(linkedDestination))
            });
        });

        it('allows a link above a direct-download destination', () => {
            const linkedParent = path.join(testRoot, 'linked-parent');
            createDirectoryLink(outside, linkedParent);
            fs.mkdirSync(path.join(outside, 'output'));
            const pf = new PackageFile(false, path.join(linkedParent, 'output'), 'package.jar');

            assert.doesNotThrow(() => pf.removeExisting());
        });

        it('allows a link above an extraction destination', async () => {
            (tl as any).getVariable = (name: string) => {
                if (name === 'Agent.TempDirectory') return destination;
                return undefined;
            };
            // An empty zip is just the end-of-central-directory record.
            const emptyZip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
            fs.writeFileSync(path.join(destination, 'package.nupkg'), emptyZip);
            fs.mkdirSync(path.join(outside, 'output'));
            const linkedParent = path.join(testRoot, 'linked-parent');
            createDirectoryLink(outside, linkedParent);
            const pf = new PackageFile(true, path.join(linkedParent, 'output'), 'package.nupkg');

            await pf.process();
        });
    });
});
