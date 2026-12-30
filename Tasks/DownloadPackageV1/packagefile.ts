import * as tl from "azure-pipelines-task-lib/task";
import * as path from "path";
import * as fs from "fs";
import { PassThrough, pipeline } from "stream";
import * as extract from 'extract-zip'

var tar = require("tar-fs");
var zlib = require("zlib");


export class PackageFile {
    public readonly win: boolean;

    // file will be downloaded here
    private initialLocation: string;
    private rootLocation: string;
    private filename: string;

    // file will be extracted to this location
    private finalLocation: string;
    private extractFile: boolean;

    constructor(extract: boolean, destination: string, filename: string) {
        this.finalLocation = path.resolve(destination);
        this.extractFile = extract;
        this.filename = filename;

        if (extract) {
            this.rootLocation = path.resolve(tl.getVariable('Agent.TempDirectory'));
        } else {
            this.rootLocation = path.resolve(destination);
        }

        this.initialLocation = this.resolveContainedPath(filename);
    }

    public async process(): Promise<void> {
        if (this.extractFile) {
            this.validateNoLinks();
            this.validateExtractionDestination();
            return this.extract();
        }
    }

    public removeExisting(): void {
        this.validateNoLinks();
        tl.rmRF(this.initialLocation);
    }

    public writeContent(content: string): Promise<void> {
        this.validateNoLinks();

        return new Promise<void>((resolve, reject) => {
            fs.writeFile(this.initialLocation, content, error => {
                if (error) {
                    return reject(error);
                }

                resolve();
            });
        });
    }

    public createWriteStream(): fs.WriteStream {
        this.validateNoLinks();
        return fs.createWriteStream(this.initialLocation);
    }

    get downloadPath() {
        return this.initialLocation;
    }

    private validateNoLinks(): void {
        if (!this.extractFile) {
            this.validateExtractionDestination();
        }

        const relativePath = path.relative(this.rootLocation, this.initialLocation);
        let currentPath = this.rootLocation;

        for (const segment of relativePath.split(path.sep).filter(Boolean)) {
            currentPath = path.join(currentPath, segment);

            if (!this.validatePathIsNotLink(currentPath, "InvalidPackageFileLink", this.filename)) {
                return;
            }
        }
    }

    // Only the destination itself is checked; links above it are legitimate agent configuration.
    private validateExtractionDestination(): void {
        this.validatePathIsNotLink(this.finalLocation, "InvalidPackageDestinationLink", this.finalLocation);
    }

    private validatePathIsNotLink(
        pathToValidate: string,
        errorKey: string,
        errorValue: string
    ): boolean {
        try {
            if (fs.lstatSync(pathToValidate).isSymbolicLink()) {
                throw new Error(tl.loc(errorKey, errorValue));
            }

            return true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return false;
            }

            throw error;
        }
    }

    private resolveContainedPath(filename: string): string {
        const hasParentSegment = filename.split(/[\\/]+/).includes("..");
        const hasWindowsRoot = path.win32.parse(filename).root !== "";

        if (!filename || path.posix.isAbsolute(filename) || hasWindowsRoot || hasParentSegment) {
            throw new Error(tl.loc("InvalidPackageFilePath", filename));
        }

        const resolvedPath = path.resolve(this.rootLocation, filename);
        const relativePath = path.relative(this.rootLocation, resolvedPath);
        const escapesRoot =
            !relativePath ||
            relativePath === ".." ||
            relativePath.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relativePath);

        if (escapesRoot) {
            throw new Error(tl.loc("InvalidPackageFilePath", filename));
        }

        return resolvedPath;
    }

    private async extract(): Promise<void> {
        const fileEnding = path.parse(this.initialLocation).ext;
        tl.debug("Extracting file: " + this.initialLocation + " to " + this.finalLocation);
        tl.debug("File ending: " + fileEnding);
        switch (fileEnding) {
            case ".zip":
            case ".crate":
            case ".nupkg":
                return this.unzip(this.initialLocation, this.finalLocation);
            case ".tgz":
                return this.unTarGz(this.initialLocation, this.finalLocation);
            default:
                return Promise.reject(tl.loc("UnsupportedArchiveType", fileEnding));
        }
    }

    private lstatIfExists(pathToValidate: string): fs.Stats | undefined {
        try {
            return fs.lstatSync(pathToValidate);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
            return undefined;
        }
    }

    private assertTarLinkContained(root: string, linkPath: string): void {
        let target = linkPath;
        let resolved: string;
        while (true) {
            try {
                resolved = fs.realpathSync.native(target);
                break;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'ELOOP') {
                    throw new Error(tl.loc("InvalidArchiveEntryLink", path.relative(root, linkPath)));
                }
                if (code !== 'ENOENT') {
                    throw error;
                }
                const parent = fs.realpathSync.native(path.dirname(target));
                const existing = this.lstatIfExists(target);
                if (!existing) {
                    resolved = parent;
                    break;
                }
                if (!existing.isSymbolicLink()) {
                    throw error;
                }
                const linkTarget = fs.readlinkSync(target);
                // Preserve filesystem ordering for link-target components.
                target = path.isAbsolute(linkTarget)
                    ? linkTarget
                    : `${parent}${parent.endsWith(path.sep) ? '' : path.sep}${linkTarget}`;
            }
        }
        const relative = path.relative(root, resolved);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
            throw new Error(tl.loc("InvalidArchiveEntryLink", path.relative(root, linkPath)));
        }
    }

    private async unTarGz(zipLocation: string, unzipLocation: string): Promise<void> {
        fs.mkdirSync(unzipLocation, { recursive: true });
        const root = fs.realpathSync.native(unzipLocation);
        const extractor = tar.extract(root, {
            fs: {
                ...fs,
                createWriteStream: (entryPath: string) => {
                    try {
                        const existing = this.lstatIfExists(entryPath);
                        if (existing && existing.isSymbolicLink()) {
                            this.assertTarLinkContained(root, entryPath);
                        }
                    } catch (error) {
                        const rejected = new PassThrough();
                        process.nextTick(() => rejected.destroy(error));
                        return rejected;
                    }
                    return fs.createWriteStream(entryPath);
                }
            }
        });
        return new Promise<void>((resolve, reject) => {
            pipeline(
                fs.createReadStream(zipLocation),
                zlib.createGunzip(),
                extractor,
                error => error ? reject(error) : resolve()
            );
        });
    }

    private async unzip(zipLocation: string, unzipLocation: string): Promise<void> {
        tl.debug("Extracting " + zipLocation + " to " + unzipLocation);
        tl.debug(`Using extract-zip package for extracting archive`);
        if (tl.getPipelineFeature('DownloadPackage.DisableZipEntryValidation')) {
            return extract(zipLocation, { dir: unzipLocation });
        }

        fs.mkdirSync(unzipLocation, { recursive: true });
        const root = fs.realpathSync(unzipLocation);
        const links: string[] = [];
        const assertContained = (linkPath: string) => {
            let relative = '..';
            try {
                relative = path.relative(root, fs.realpathSync(linkPath));
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code !== 'ENOENT' && code !== 'ELOOP') {
                    throw error;
                }
            }
            if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
                throw new Error(tl.loc("InvalidArchiveEntryLink", path.relative(root, linkPath)));
            }
        };

        try {
            await extract(zipLocation, {
                dir: unzipLocation,
                onEntry: entry => {
                    const entryPath = path.join(root, entry.fileName);
                    assertContained(path.dirname(entryPath));
                    let existing: fs.Stats | undefined;
                    try {
                        existing = fs.lstatSync(entryPath);
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                            throw error;
                        }
                    }
                    if (existing && existing.isSymbolicLink()) {
                        assertContained(entryPath);
                    }
                    if (!existing && ((entry.externalFileAttributes >>> 16) & 0xF000) === 0xA000) {
                        links.push(entryPath);
                    }
                }
            });
            links.forEach(assertContained);
        } catch (error) {
            links.reverse().forEach(linkPath => {
                try {
                    if (fs.lstatSync(linkPath).isSymbolicLink()) {
                        fs.unlinkSync(linkPath);
                    }
                } catch (cleanupError) {
                    if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
                        throw cleanupError;
                    }
                }
            });
            throw error;
        }
    }
}
