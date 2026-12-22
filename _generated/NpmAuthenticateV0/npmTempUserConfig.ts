import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as ini from 'ini';
import * as tl from 'azure-pipelines-task-lib/task';
import type { NpmrcCredential } from './npmrcCredential';
import { toNerfDart } from './npmauthutils';
import { isFileIdentity } from './npmrcBackupManager';
import type { FileIdentity } from './npmrcBackupManager';

export interface TempUserConfigTelemetry {
    // Set when the operating system denied a file operation.
    accessDenied?: boolean;
}

export const tempUserConfigDirectoryName = 'npmAuthenticate-v0';
const selectionVariable = 'NPM_CONFIG_USERCONFIG';
const directoryMode = 0o700;
const fileMode = 0o600;
const jobMarkerName = '.job';
const configFileName = '.npmrc';

interface TempUserConfigMarker {
    job: string;
    config?: FileIdentity;
}

interface CheckedTempUserConfigFile {
    handle: number;
    stats: fs.BigIntStats;
}

const authKeyNames = ['_auth', '_authToken', 'username', '_password', 'email', 'always-auth'];
const authLinePattern = new RegExp(`^(//[^\\s=;#]+):(?:${authKeyNames.join('|')})=[^\\r\\n]*$`);

function isAccessDenied(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM');
}

// TODO(Node10): Remove this compatibility helper after dropping the Node10 execution handlers.
function lstatIfExists(file: string): fs.BigIntStats | undefined {
    try {
        return fs.lstatSync(file, { bigint: true });
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}

function getAgentTempDirectory(): string {
    const tempDirectory = tl.getVariable('Agent.TempDirectory');
    if (!tempDirectory) {
        throw new Error(tl.loc('Error_TempUserConfigNoAgentTempDirectory'));
    }
    return path.resolve(tempDirectory);
}

function getJobKey(): string {
    const id = tl.getVariable('System.JobId') || '';
    const attempt = tl.getVariable('System.JobAttempt') || '';
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || !/^[1-9][0-9]*$/.test(attempt)) {
        throw new Error(tl.loc('Error_TempUserConfigInvalidJob'));
    }
    return `${id.toLowerCase()}-${attempt}`;
}

function isOwnedByCurrentUser(stats: fs.Stats | fs.BigIntStats): boolean {
    const uid = process.geteuid?.();
    return uid === undefined || Number(stats.uid) === uid;
}

function verifyTempUserConfigDirectory(directory: string): void {
    const stats = fs.lstatSync(directory);
    if (!stats.isDirectory() || path.relative(directory, fs.realpathSync(directory)) !== ''
        || !isOwnedByCurrentUser(stats) || (process.platform !== 'win32' && (stats.mode & 0o777) !== directoryMode)) {
        throw new Error(tl.loc('Error_TempUserConfigUnsafeDirectory', directory));
    }
}

// Returns false when the directory already exists; otherwise creates it with a marker for this job attempt.
function createTempUserConfigDirectory(directory: string, jobKey: string): boolean {
    try {
        fs.mkdirSync(directory, { mode: directoryMode });
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
            return false;
        }
        throw error;
    }
    verifyTempUserConfigDirectory(directory);
    const marker: TempUserConfigMarker = { job: jobKey };
    fs.writeFileSync(path.join(directory, jobMarkerName), JSON.stringify(marker), { flag: 'wx', mode: fileMode });
    return true;
}

function isTempUserConfigMarker(value: unknown): value is TempUserConfigMarker {
    return typeof value === 'object' && value !== null
        && 'job' in value && typeof value.job === 'string'
        && (!('config' in value) || isFileIdentity(value.config));
}

// The marker separates job attempts and records the config file this task created.
// It does not protect against accounts that can write to the directory.
function readJobMarker(directory: string, jobKey: string): TempUserConfigMarker {
    const file = openTempUserConfigFile(path.join(directory, jobMarkerName), fs.constants.O_RDONLY);
    if (file === undefined) {
        throw new Error(tl.loc('Error_TempUserConfigUnrecognizedDirectory', directory));
    }
    let contents: string;
    try {
        contents = fs.readFileSync(file.handle, 'utf8');
    } finally {
        fs.closeSync(file.handle);
    }
    let marker: unknown;
    try {
        marker = JSON.parse(contents);
    } catch {
        marker = undefined;
    }
    if (!isTempUserConfigMarker(marker) || marker.job !== jobKey) {
        throw new Error(tl.loc('Error_TempUserConfigUnrecognizedDirectory', directory));
    }
    return marker;
}

function writeJobMarker(directory: string, marker: TempUserConfigMarker): void {
    const markerPath = path.join(directory, jobMarkerName);
    const file = openTempUserConfigFile(markerPath, fs.constants.O_RDWR);
    if (file === undefined) {
        throw new Error(tl.loc('Error_TempUserConfigUnrecognizedDirectory', directory));
    }
    try {
        writeThroughHandle(file.handle, Buffer.from(JSON.stringify(marker)), markerPath);
    } finally {
        fs.closeSync(file.handle);
    }
}

// Recreate the directory as on first use, but only when the marker is its only remaining entry.
function resetTempUserConfigDirectory(directory: string, jobKey: string, configPath: string): void {
    const entries = fs.readdirSync(directory);
    if (entries.length !== 1 || entries[0] !== jobMarkerName) {
        throw new Error(tl.loc('Error_TempUserConfigResetBlocked', configPath, directory));
    }
    fs.unlinkSync(path.join(directory, jobMarkerName));
    fs.rmdirSync(directory);
    if (!createTempUserConfigDirectory(directory, jobKey)) {
        throw new Error(tl.loc('Error_TempUserConfigUnrecognizedDirectory', directory));
    }
}

// Limit generated authentication to single-line auth settings scoped to the credential's registry.
// Raw values are checked separately because a line break inside one can serialize to another valid same-scope line.
function validateCredentialLines(lines: string[], rawValues: readonly string[], expectedScope: string): void {
    if (rawValues.some(value => /[\r\n]/.test(value))) {
        throw new Error(tl.loc('Error_TempUserConfigInvalidEntry'));
    }
    const entries = lines.filter(line => line !== '');
    if (entries.length === 0 || entries.some(line => authLinePattern.exec(line)?.[1] !== expectedScope)) {
        throw new Error(tl.loc('Error_TempUserConfigInvalidEntry'));
    }
}

function isCredentialLineForScope(line: string, expectedKeys: ReadonlySet<string>): boolean {
    return Object.keys(ini.parse(line)).some(key => expectedKeys.has(key));
}

// Replace only authentication at the registry's exact scope.
export function mergeTempUserConfig(contents: string, credentials: NpmrcCredential[]): string {
    let lines = contents ? contents.split(/\r?\n/) : [];
    if (lines.some(line => /^\s*\[/.test(line))) {
        throw new Error(tl.loc('Error_TempUserConfigSections'));
    }
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    for (const credential of credentials) {
        const scope = toNerfDart(credential.url);
        const scopeWithoutTrailingSlash = scope.slice(0, -1);
        const expectedKeys = new Set<string>();
        for (const authKey of authKeyNames) {
            expectedKeys.add(`${scope}:${authKey}`);
            expectedKeys.add(`${scopeWithoutTrailingSlash}:${authKey}`);
        }
        const authLines = credential.auth.split(/\r?\n/);
        validateCredentialLines(authLines, credential.rawValues, scope);
        lines = lines.filter(line => !isCredentialLineForScope(line, expectedKeys));
        lines.push(...authLines);
    }
    return lines.join(os.EOL) + os.EOL;
}

function openTempUserConfigFile(file: string, flags: number): CheckedTempUserConfigFile | undefined {
    const stats = lstatIfExists(file);
    if (!stats) {
        return undefined;
    }
    if (!stats.isFile() || Number(stats.nlink) !== 1 || !isOwnedByCurrentUser(stats)
        || path.relative(file, fs.realpathSync(file)) !== '') {
        throw new Error(tl.loc('Error_TempUserConfigNotFile', file));
    }
    const handle = fs.openSync(file, flags | (fs.constants.O_NOFOLLOW ?? 0));
    try {
        const opened = fs.fstatSync(handle, { bigint: true });
        if (!opened.isFile() || Number(opened.nlink) !== 1 || !isOwnedByCurrentUser(opened)
            || opened.dev !== stats.dev || opened.ino !== stats.ino) {
            throw new Error(tl.loc('Error_TempUserConfigNotFile', file));
        }
        return { handle, stats: opened };
    } catch (error) {
        fs.closeSync(handle);
        throw error;
    }
}

// Write through the checked handle at explicit offsets, preserving the file's identity and permissions.
function writeThroughHandle(handle: number, contents: Buffer, file: string): void {
    let offset = 0;
    while (offset < contents.length) {
        const written = fs.writeSync(handle, contents, offset, contents.length - offset, offset);
        if (written === 0) {
            throw new Error(tl.loc('UnableToWriteFileContents', file));
        }
        offset += written;
    }
    fs.ftruncateSync(handle, contents.length);
}

function createTempUserConfig(configPath: string, contents: string): FileIdentity {
    const handle = fs.openSync(configPath, 'wx', fileMode);
    try {
        if (process.platform !== 'win32') {
            fs.fchmodSync(handle, fileMode);
        }
        writeThroughHandle(handle, Buffer.from(contents), configPath);
        const stats = fs.fstatSync(handle, { bigint: true });
        return { device: stats.dev.toString(), inode: stats.ino.toString() };
    } finally {
        fs.closeSync(handle);
    }
}

function updateTempUserConfig(configPath: string, credentials: NpmrcCredential[], expected: FileIdentity | undefined): void {
    const file = openTempUserConfigFile(configPath, fs.constants.O_RDWR);
    if (file === undefined) {
        throw new Error(tl.loc('Error_TempUserConfigReplacedFile', configPath));
    }
    try {
        if (!expected || file.stats.dev.toString() !== expected.device || file.stats.ino.toString() !== expected.inode) {
            throw new Error(tl.loc('Error_TempUserConfigReplacedFile', configPath));
        }
        const contents = Buffer.from(mergeTempUserConfig(fs.readFileSync(file.handle, 'utf8'), credentials));
        if (process.platform !== 'win32') {
            fs.fchmodSync(file.handle, fileMode);
        }
        writeThroughHandle(file.handle, contents, configPath);
    } finally {
        fs.closeSync(file.handle);
    }
}

// Create or update the temporary user config and select it for subsequent job steps.
// Records operating system access denials in the telemetry object before rethrowing them.
export function saveAndActivateTempUserConfig(credentials: NpmrcCredential[], telemetry: TempUserConfigTelemetry = {}): void {
    const root = getAgentTempDirectory();
    const jobKey = getJobKey();
    // Validate generated credentials before changing the filesystem.
    const initialContents = mergeTempUserConfig('', credentials);
    try {
        // Resolve the agent-supplied root first, then reject redirection of the task-owned child.
        const directory = path.join(fs.realpathSync(root), tempUserConfigDirectoryName);
        const configPath = path.join(directory, configFileName);
        let created = createTempUserConfigDirectory(directory, jobKey);
        if (!created) {
            verifyTempUserConfigDirectory(directory);
            const marker = readJobMarker(directory, jobKey);
            if (lstatIfExists(configPath)) {
                updateTempUserConfig(configPath, credentials, marker.config);
            } else {
                resetTempUserConfigDirectory(directory, jobKey, configPath);
                created = true;
            }
        }
        if (created) {
            const identity = createTempUserConfig(configPath, initialContents);
            writeJobMarker(directory, { job: jobKey, config: identity });
        }
    } catch (error) {
        if (isAccessDenied(error)) {
            telemetry.accessDenied = true;
        }
        throw error;
    }
    tl.setVariable(selectionVariable, path.join(root, tempUserConfigDirectoryName, configFileName));
    tl.warning(tl.loc('Warning_TempUserConfigPrecedence'));
}
