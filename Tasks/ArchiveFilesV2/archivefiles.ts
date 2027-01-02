import path = require('path');
import tl = require('azure-pipelines-task-lib/task');
import tr = require('azure-pipelines-task-lib/toolrunner');
import fs = require('fs');
import os = require('os');
import stream = require("stream");
import { spawn } from 'child_process';
import { createInterface } from 'readline';
import utils = require('./utils.js');

var repoRoot: string = tl.getVariable('System.DefaultWorkingDirectory');

var rootFolderOrFile: string = makeAbsolute(path.normalize(tl.getPathInput('rootFolderOrFile', true, false).trim()));
var includeRootFolder: boolean = tl.getBoolInput('includeRootFolder', true);
var archiveType: string = tl.getInput('archiveType', true);
var archiveFile: string = path.normalize(tl.getPathInput('archiveFile', true, false).trim());
var replaceExistingArchive: boolean = tl.getBoolInput('replaceExistingArchive', true);
var verbose: boolean = tl.getBoolInput('verbose', false);
var quiet: boolean = tl.getBoolInput('quiet', false);
const excludePatterns = tl.getDelimitedInput('excludePatterns', '\n')
    .map(pattern => pattern.trim())
    .filter(pattern => pattern && !pattern.startsWith('#'));

tl.debug('repoRoot: ' + repoRoot);

var win = tl.osType().match(/^Win/);
tl.debug('win: ' + win);

// archivers
var xpTarLocation: string;
var xpZipLocation: string;
// 7zip
var xpSevenZipLocation: string;
var winSevenZipLocation: string = path.join(__dirname, '7zip/7z.exe');

function getSevenZipLocation(): string {
    if (win) {
        return winSevenZipLocation;
    } else {
        if (typeof xpSevenZipLocation == "undefined") {
            xpSevenZipLocation = tl.which('7z', true);
        }
        return xpSevenZipLocation;
    }
}

function findFiles(): string[] {
    if (includeRootFolder) {
        if(!fs.existsSync(rootFolderOrFile)) {
            tl.warning(`No file or directory found - ${rootFolderOrFile}`)
        }
        return [path.basename(rootFolderOrFile)];
    } else {
        var fullPaths: string[] = tl.ls('-A', [rootFolderOrFile]);
        var baseNames: string[] = [];
        for (var i = 0; i < fullPaths.length; i++) {
            baseNames[i] = path.basename(fullPaths[i]);
        }
        return baseNames;
    }
}

function findFilteredFiles(): string[] {
    const sourceInfo = fs.lstatSync(rootFolderOrFile);
    const outputPath = path.resolve(archiveFile);
    // Resolve the existing output's spelling and parent aliases without following output symlinks.
    const sourcePath = sourceInfo.isSymbolicLink() ? undefined : fs.realpathSync.native(rootFolderOrFile);
    const existingOutput = fs.existsSync(outputPath) && !fs.lstatSync(outputPath).isSymbolicLink()
        ? fs.realpathSync.native(outputPath)
        : undefined;
    function samePath(left: string, right: string): boolean {
        return win ? left.toLowerCase() === right.toLowerCase() : left === right;
    }
    const entries: string[] = [];
    const directories = new Map<string, number>();
    const links = new Set<string>();

    function collect(fullPath: string, relativePath: string, isDirectory: boolean, isLink: boolean) {
        const matchPath = './' + relativePath;
        const absolute = path.resolve(fullPath);
        const canonical = sourceInfo.isDirectory() ? path.join(sourcePath, relativePath) : sourcePath;
        const isOutput = samePath(absolute, outputPath) ||
            (existingOutput !== undefined && canonical !== undefined && samePath(canonical, existingOutput));
        if (relativePath && !isOutput) {
            entries.push(matchPath);
            if (isLink) {
                links.add(matchPath);
            }
        }
        if (isDirectory) {
            const children = fs.readdirSync(fullPath, { withFileTypes: true });
            directories.set(matchPath, children.length);
            for (const child of children) {
                const childPath = relativePath ? relativePath + '/' + child.name : child.name;
                collect(path.join(fullPath, child.name), childPath, child.isDirectory(), child.isSymbolicLink());
            }
        }
    }

    const sourceName = path.basename(rootFolderOrFile);
    collect(rootFolderOrFile, sourceInfo.isDirectory() ? '' : sourceName, sourceInfo.isDirectory(), sourceInfo.isSymbolicLink());

    // Match paths relative to the selected root, before adding any archive path prefix.
    const options: tl.MatchOptions = { dot: true, nocase: !!win, nonegate: true, nocomment: true };
    const patterns = excludePatterns.map(pattern => './' + pattern.replace(/^\.\//, '').replace(/\/+$/, ''));
    const excluded = new Set(tl.match(entries, patterns, undefined, options));

    function isExcluded(entry: string): boolean {
        for (let parent = entry; parent !== '.'; parent = path.posix.dirname(parent)) {
            if (excluded.has(parent.startsWith('./') ? parent : './' + parent)) {
                return true;
            }
        }
        return false;
    }

    const files: string[] = [];
    const prefix = sourceInfo.isDirectory() && includeRootFolder && sourceName ? sourceName + '/' : '';
    for (const entry of entries) {
        if (isExcluded(entry)) {
            continue;
        }
        if (links.has(entry)) {
            failTask(tl.loc('FilteredArchiveSymbolicLink', entry.slice(2)));
        }
        // Passing a non-empty directory would let some archivers add its excluded children.
        if (!directories.has(entry) || directories.get(entry) === 0) {
            files.push(prefix + entry.slice(2));
        }
    }
    if (prefix && directories.get('./') === 0) {
        files.push(prefix.slice(0, -1));
    }
    if (files.length === 0) {
        failTask(tl.loc('NoFilesAfterExclusions'));
    }
    return files;
}

function makeAbsolute(normalizedPath: string): string {
    tl.debug('makeAbsolute:' + normalizedPath);

    var result = normalizedPath;
    if (!path.isAbsolute(normalizedPath)) {
        result = path.join(repoRoot, normalizedPath);
        tl.debug('Relative file path: ' + normalizedPath + ' resolving to: ' + result);
    }
    return result;
}

function withFileList(contents: string, useFile: (file: string) => void): void {
    const directory = fs.mkdtempSync(path.join(tl.getVariable('Agent.TempDirectory'), 'archive-list-'));
    const file = path.join(directory, 'files');
    try {
        fs.writeFileSync(file, contents, { encoding: 'utf8' });
        useFile(file);
    } finally {
        try {
            if (fs.existsSync(file)) {
                fs.unlinkSync(file);
            }
        } finally {
            fs.rmdirSync(directory);
        }
    }
}

function getOptions(): tr.IExecSyncOptions {
    var dirName: string;
    if (includeRootFolder) {
        dirName = path.dirname(rootFolderOrFile);
        tl.debug("cwd (include root folder)= " + dirName);
        return { cwd: dirName, outStream: process.stdout as stream.Writable, errStream: process.stderr as stream.Writable };
    } else {
        var stats: fs.Stats = tl.stats(rootFolderOrFile);
        if (stats.isFile()) {
            dirName = path.dirname(rootFolderOrFile);
        } else {
            dirName = rootFolderOrFile;
        }
        tl.debug("cwd (exclude root folder)= " + dirName);
        return { cwd: dirName, outStream: process.stdout as stream.Writable, errStream: process.stderr as stream.Writable };
    }
}

function sevenZipArchive(archive: string, compression: string, files: string[], filtered = false) {
    tl.debug('Creating archive with 7-zip: ' + archive);
    var sevenZip = tl.tool(getSevenZipLocation());
    sevenZip.arg('a');
    sevenZip.arg('-t' + compression);
    if (verbose) {
        // Set highest logging level
        sevenZip.arg('-bb3');
    }

    const sevenZipCompression = tl.getInput('sevenZipCompression', false);
    if (sevenZipCompression) {
        sevenZip.arg('-mx=' + mapSevenZipCompressionLevel(sevenZipCompression));
    }

    sevenZip.arg(archive);

    if (filtered) {
        sevenZip.arg('-spd'); // List entries are literal paths, including any '*' or '?'.
    }
    const names = filtered ? files.map(file => '"' + file + '"') : files;
    return withFileList(names.join('\n') + '\n', fileList => {
        sevenZip.arg('@' + fileList);
        handleExecResult(sevenZip.execSync(getOptions()), archive);
    });
}

// map from YAML-friendly value to 7-Zip numeric value
function mapSevenZipCompressionLevel(sevenZipCompression: string) {    
    switch (sevenZipCompression.toLowerCase()) {
        case "ultra":
            return "9";
        case "maximum":
            return "7";
        case "normal":
            return "5";
        case "fast":
            return "3";
        case "fastest":
            return "1";
        case "none":
            return "0";
        default:
            return "5";
    }
}

// linux & mac only
async function zipArchive(archive: string, files: string[], filtered: boolean): Promise<void> {
    tl.debug('Creating archive with zip: ' + archive);
    if (typeof xpZipLocation == "undefined") {
        xpZipLocation = tl.which('zip', true);
    }
    var zip = tl.tool(xpZipLocation);
    const flags = filtered ? ['-nw', '-y', '-MM'] : ['-r'];
    // Verbose gets priority over quiet
    if (verbose) {
        flags.push('-v');
    }
    else if (quiet) {
        flags.push('-q');
    }
    if (filtered) {
        // Info-ZIP reads exact operands from stdin, avoiding command-line length limits.
        const child = spawn(xpZipLocation, [...flags, archive, '-@'], { cwd: getOptions().cwd });
        for (const stream of [child.stdout, child.stderr]) {
            createInterface({ input: stream }).on('line', line => {
                tl.writeExternalOutput(line + os.EOL, { source: 'repository' });
            });
        }
        await new Promise<void>((resolve, reject) => {
            child.on('error', reject);
            child.on('close', code => {
                if (code === 0) {
                    resolve();
                } else {
                    reject(new FailTaskError(tl.loc('ArchiveCreationFailedWithError', archive, code, '', '', '')));
                }
            });
            child.stdin.on('error', reject);
            child.stdin.end(files.map(file => './' + file).join('\n') + '\n');
        });
        return;
    }
    zip.arg(flags);
    zip.arg(archive);
    zip.arg('--');
    for (var i = 0; i < files.length; i++) {
        zip.arg(files[i]);
        tl.writeExternalOutput(tl.loc('Filename', files[i]) + os.EOL, { source: 'repository' });
    }
    return handleExecResult(zip.execSync(getOptions()), archive);
}

// linux & mac only
function tarArchive(archive: string, compression: string, files: string[], filtered: boolean) {
    tl.debug('Creating archive with tar: ' + archive + ' using compression: ' + compression);
    if (typeof xpTarLocation == "undefined") {
        xpTarLocation = tl.which('tar', true);
    }
    var tar = tl.tool(xpTarLocation);
    if (tl.exist(archive)) {
        tar.arg('-r'); // append files to existing tar
    } else {
        tar.arg('-c'); // create new tar otherwise
    }
    if (verbose) {
        tar.arg('-v');
    }
    if (compression) {
        tar.arg('--' + compression);
    }
    tar.arg('-f');
    tar.arg(archive);
    if (filtered) {
        return withFileList(files.join('\0') + '\0', fileList => {
            tar.arg(['--no-recursion', '--null', '-T', fileList]);
            handleExecResult(tar.execSync(getOptions()), archive);
        });
    }
    tar.arg('--');
    for (const file of files) {
        tar.arg(file);
    }
    return handleExecResult(tar.execSync(getOptions()), archive);
}

function handleExecResult(execResult, archive) {
    if (execResult.code != tl.TaskResult.Succeeded) {
        tl.debug('execResult: ' + JSON.stringify(execResult));
        failTask(tl.loc('ArchiveCreationFailedWithError', archive, execResult.code, execResult.stdout, execResult.stderr, execResult.error));
    }
}

function failTask(message: string) {
    throw new FailTaskError(message);
}

export class FailTaskError extends Error {
}

/**
 * Windows only
 * standard gnu-tar extension formats with recognized auto compression formats
 * https://www.gnu.org/software/tar/manual/html_section/tar_69.html
 *
 * Computes the name of the tar to use inside a compressed tar.
 * E.g. foo.tar.gz is expected to have foo.tar inside
 */
function computeTarName(archiveName: string): string {

    var lowerArchiveName = archiveName.toLowerCase();

    //standard full extensions
    //                     gzip        xz        bzip2
    var fullExtensions = ['.tar.gz', '.tar.xz', '.tar.bz2'];
    for (var i = 0; i < fullExtensions.length; i++) {
        if (lowerArchiveName.endsWith(fullExtensions[i])) {
            return archiveName.substring(0, archiveName.lastIndexOf('.'));
        }
    }

    //standard abbreviated extensions
    //                 gzip    gzip    bzip2   bzip2   bzip2   xz
    var extensions = ['.tgz', '.taz', '.tz2', 'tbz2', '.tbz', '.txz'];
    for (var i = 0; i < extensions.length; i++) {
        if (lowerArchiveName.endsWith(extensions[i])) {
            return archiveName.substring(0, archiveName.lastIndexOf('.')) + '.tar';
        }
    }

    // if 7zip falls down here, or if a .tz2 file is encountered, there is occasionally strange
    // behavior resulting in archives that are correct but are renamed
    // e.g. test.tz2 has test inside of it instead of test.tar (7z decides to rename it)
    // e.g. test_tgz has an outer name of test_tgz.gz (7z decides to add the .gz to it).

    //non standard name

    //foo.tar.anything --> foo.tar
    if (lowerArchiveName.lastIndexOf('.tar.') > 0) {
        return archiveName.substring(0, lowerArchiveName.lastIndexOf('.tar.') + 4);
    }
    // foo.anything --> foo.tar
    else if (lowerArchiveName.lastIndexOf('.') > 0) {
        return archiveName.substring(0, lowerArchiveName.lastIndexOf('.')) + '.tar';
    }
    // foo --> foo.tar
    return lowerArchiveName + '.tar';
}

async function createArchive(files: string[], filtered: boolean): Promise<void> {

    if (win) { // windows only
        if (archiveType == "default" || archiveType == "zip") { //default is zip format
            sevenZipArchive(archiveFile, "zip", files, filtered);
        } else if (archiveType == "tar") {
            var tarCompression: string = tl.getInput('tarCompression', true);
            if (tarCompression == "none") {
                sevenZipArchive(archiveFile, archiveType, files, filtered);
            } else {
                const tempDir = filtered ? fs.mkdtempSync(path.join(tl.getVariable('Agent.TempDirectory'), 'archive-')) : undefined;
                const tarName = computeTarName(archiveFile);
                const tarFile = tempDir ? path.join(tempDir, path.basename(tarName)) : tarName;
                var tarExists = !tempDir && tl.exist(tarFile);
                try {
                    if (tarExists) {
                        tl.writeExternalOutput(tl.loc('TarExists', tarFile) + os.EOL, { source: 'repository' });
                    }

                    // this file could already exist, but not checking because by default files will be added to it
                    // create the tar file
                    sevenZipArchive(tarFile, archiveType, files, filtered);
                    // compress the tar file
                    var sevenZipCompressionFlag = tarCompression;
                    if (tarCompression == 'gz') {
                        sevenZipCompressionFlag = 'gzip';
                    } else if (tarCompression == 'bz2') {
                        sevenZipCompressionFlag = 'bzip2';
                    }
                    sevenZipArchive(archiveFile, sevenZipCompressionFlag, [tarFile], filtered);
                } finally {
                    // delete the tar file if we created it.
                    if (tempDir) {
                        tl.rmRF(tempDir);
                    } else if (!tarExists) {
                        tl.rmRF(tarFile);
                    }
                }
            }
        } else {
            sevenZipArchive(archiveFile, archiveType, files, filtered);
        }
    } else { // not windows
        if (archiveType == "default" || archiveType == "zip") { //default is zip format
            await zipArchive(archiveFile, files, filtered);
        } else if (archiveType == "tar") {
            var tarCompression: string = tl.getInput('tarCompression', true);
            var tarCompressionFlag;
            if (tarCompression == "none") {
                tarCompressionFlag = null;
            } else if (tarCompression == "gz") {
                tarCompressionFlag = "gz";
            } else if (tarCompression == "bz2") {
                tarCompressionFlag = "bzip2";
            } else if (tarCompression == "xz") {
                tarCompressionFlag = "xz";
            }
            tarArchive(archiveFile, tarCompressionFlag, files, filtered);
        } else {
            sevenZipArchive(archiveFile, archiveType, files, filtered);
        }
    }
}

async function doWork(): Promise<void> {
    try {
        tl.setResourcePath(path.join( __dirname, 'task.json'));

        const filtered = excludePatterns.length > 0;
        if (filtered) {
            // Resolve relative destinations the same way as the archive tools.
            if (!path.isAbsolute(archiveFile)) {
                const sourceInfo = fs.lstatSync(rootFolderOrFile);
                const archiveCwd = includeRootFolder || !sourceInfo.isDirectory()
                    ? path.dirname(rootFolderOrFile)
                    : rootFolderOrFile;
                archiveFile = path.resolve(archiveCwd, archiveFile);
            }
            // ZIP and 7-Zip may write to a different file than the one the task checks.
            const archiveName = path.basename(archiveFile);
            const usesSevenZip = win || (archiveType !== 'zip' && archiveType !== 'default' && archiveType !== 'tar');
            if (((usesSevenZip || archiveType !== 'tar') && !archiveName.includes('.')) ||
                (usesSevenZip && archiveName.endsWith('.'))) {
                failTask(tl.loc('FilteredArchiveRequiresExtension'));
            }
            // Compressed TAR tools cannot append safely, and 7-Zip can silently replace the contents.
            if (archiveType === 'tar' && !replaceExistingArchive && tl.exist(archiveFile) &&
                tl.getInput('tarCompression', true) !== 'none') {
                failTask(tl.loc('FilteredArchiveCannotAppendCompressedTar'));
            }
        }
        const selectedFiles = filtered ? findFilteredFiles() : undefined;
        if (filtered && (win || archiveType !== 'tar')) {
            // ZIP and 7-Zip name lists are line-delimited; 7-Zip also uses double quotes.
            const unsupported = selectedFiles.find(file => /[\r\n]/.test(file) ||
                ((win || (archiveType !== 'zip' && archiveType !== 'default')) && file.includes('"')));
            if (unsupported) {
                failTask(tl.loc('FilteredArchiveUnsupportedFileName'));
            }
        }

        // replaceExistingArchive before creation?
        if (tl.exist(archiveFile)) {
            if (replaceExistingArchive) {
                try {
                    var stats: fs.Stats = tl.stats(archiveFile);
                    if (stats.isFile()) {
                        tl.writeExternalOutput(tl.loc('RemoveBeforeCreation', archiveFile) + os.EOL, { source: 'repository' });
                        tl.rmRF(archiveFile);
                    } else {
                        failTask(tl.loc('ArchiveFileExistsButNotAFile', archiveFile));
                    }
                } catch (e) {
                    failTask(tl.loc('FailedArchiveFile', archiveFile, e));
                }
            } else {
                tl.writeExternalOutput(tl.loc('AlreadyExists', archiveFile) + os.EOL, { source: 'repository' });
            }
        }

        // Find matching archive files
        var files: string[] = selectedFiles ?? findFiles();
        utils.reportArchivePlan(files).forEach(line => tl.writeExternalOutput(line + os.EOL, { source: 'repository' }));

        tl.debug(`Listing all ${files.length} files to archive:`);
        files.forEach(file => tl.debug(file));

        //ensure output folder exists
        var destinationFolder = path.dirname(archiveFile);
        tl.debug("Checking for archive destination folder:" + destinationFolder);
        if (!tl.exist(destinationFolder)) {
            tl.debug("Destination folder does not exist, creating:" + destinationFolder);
            tl.mkdirP(destinationFolder);
        }

        await createArchive(files, filtered);

        tl.setResult(tl.TaskResult.Succeeded, 'Successfully created archive: ' + archiveFile);
    } catch (e) {
        tl.debug(e.message);
        tl.error(e);
        tl.setResult(tl.TaskResult.Failed, e.message);
    }
}

doWork();
