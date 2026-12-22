import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as tl from 'azure-pipelines-task-lib/task';
import { saveAndActivateTempUserConfig, tempUserConfigDirectoryName } from '../npmTempUserConfig';
import type { TempUserConfigTelemetry } from '../npmTempUserConfig';
import { TestEnvVars } from './TestConstants';

tl.setResourcePath(path.join(__dirname, '..', 'task.json'));
const root = process.env[TestEnvVars.tempUserConfigTestRoot];
const originalPath = path.join(root, 'original.npmrc');
const directory = path.join(root, tempUserConfigDirectoryName);
const file = path.join(directory, '.npmrc');
const marker = path.join(directory, '.job');
const scenario = process.env[TestEnvVars.tempUserConfigScenario];
const url = 'https://registry.example/feed/';
const first = { url, auth: '//registry.example/feed/:_authToken=first', rawValues: ['first'] };
const invalidEntry = /single, valid npm setting/i;
const originalUserContents = 'proxy=https://proxy.example/\n';

function readOptional(filePath: string): string | undefined {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined;
}

const readOnlyFiles: string[] = [];

// Marks the file read-only so the operating system denies opening it for writing; restored after the scenario.
function makeReadOnly(target: string): void {
    fs.chmodSync(target, 0o444);
    readOnlyFiles.push(target);
}

function assertMarkerRecordsConfig(): void {
    const stats = fs.statSync(file, { bigint: true });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(marker, 'utf8')).config, {
        device: stats.dev.toString(),
        inode: stats.ino.toString()
    });
}

try {
    fs.writeFileSync(originalPath, originalUserContents);
    if (scenario === 'redirected directory') {
        const target = fs.mkdtempSync(path.join(root, 'target-'));
        fs.symlinkSync(target, directory, 'junction');
        assert.throws(() => saveAndActivateTempUserConfig([first]), /unsafe directory/i);
        assert.deepStrictEqual(fs.readdirSync(target), []);
        assert.strictEqual(process.env.NPM_CONFIG_USERCONFIG, originalPath);
    } else {
        saveAndActivateTempUserConfig([first]);
        assert.strictEqual(process.env.NPM_CONFIG_USERCONFIG, file);
        assert.deepStrictEqual(fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/), [first.auth]);
        assertMarkerRecordsConfig();

        if (scenario === 'lifecycle') {
            if (process.platform !== 'win32') {
                assert.strictEqual(fs.statSync(directory).mode & 0o777, 0o700);
                assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
                fs.chmodSync(file, 0o644);
            }
            // Simulate a later editor changing the file in place.
            fs.appendFileSync(file, 'cache=/tmp/npm-cache\n');
            saveAndActivateTempUserConfig([
                { url: 'https://second.example/', auth: '//second.example/:_authToken=second', rawValues: ['second'] },
                { url, auth: '//registry.example/feed/:_authToken=latest', rawValues: ['latest'] }
            ]);
            const content = fs.readFileSync(file, 'utf8');
            assert.deepStrictEqual(content.trimEnd().split(/\r?\n/), [
                'cache=/tmp/npm-cache',
                '//second.example/:_authToken=second',
                '//registry.example/feed/:_authToken=latest'
            ]);
            if (process.platform !== 'win32') {
                assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
            }

            const invalidAuth = '//other.example/:_authToken=x';
            assert.throws(() => saveAndActivateTempUserConfig([{ url, auth: invalidAuth, rawValues: ['x'] }]), invalidEntry);
            assert.strictEqual(fs.readFileSync(file, 'utf8'), content);

            // A deleted file resets the directory as on first use.
            fs.unlinkSync(file);
            saveAndActivateTempUserConfig([first]);
            assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), first.auth);
            assert.deepStrictEqual(fs.readdirSync(directory).sort(), ['.job', '.npmrc']);
            assertMarkerRecordsConfig();
            if (process.platform !== 'win32') {
                assert.strictEqual(fs.statSync(directory).mode & 0o777, 0o700);
                assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
            }
            saveAndActivateTempUserConfig([{ url, auth: '//registry.example/feed/:_authToken=after-reset', rawValues: ['after-reset'] }]);
            assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), '//registry.example/feed/:_authToken=after-reset');
        } else {
            let expectedError: RegExp;
            let expectedTelemetry: TempUserConfigTelemetry | undefined;
            switch (scenario) {
                case 'sections':
                    fs.writeFileSync(file, '[section]\nkey=value\n');
                    expectedError = /INI sections/i;
                    break;
                case 'stale job attempt':
                    process.env.SYSTEM_JOBATTEMPT = '2';
                    expectedError = /not recognized for this job attempt/i;
                    break;
                case 'replaced file': {
                    const replacement = path.join(directory, 'replacement');
                    fs.writeFileSync(replacement, 'cache=/tmp/npm-cache\n', { mode: 0o600 });
                    fs.renameSync(replacement, file);
                    expectedError = /not the file this task created/i;
                    break;
                }
                case 'unrecorded file': {
                    const state = JSON.parse(fs.readFileSync(marker, 'utf8'));
                    delete state.config;
                    fs.writeFileSync(marker, JSON.stringify(state));
                    expectedError = /not the file this task created/i;
                    break;
                }
                case 'deleted file with other entries':
                    fs.unlinkSync(file);
                    fs.writeFileSync(path.join(directory, 'other'), '');
                    expectedError = /contains other entries/i;
                    break;
                case 'hard-linked file':
                    fs.unlinkSync(file);
                    fs.linkSync(originalPath, file);
                    expectedError = /single-link regular file/i;
                    break;
                case 'symlinked file':
                    fs.unlinkSync(file);
                    fs.symlinkSync(originalPath, file);
                    expectedError = /single-link regular file/i;
                    break;
                case 'permissive directory':
                    fs.chmodSync(directory, 0o755);
                    expectedError = /unsafe directory/i;
                    break;
                case 'denied config file':
                    // Windows denies opening a read-only file for writing.
                    makeReadOnly(file);
                    expectedError = /EPERM|EACCES/;
                    expectedTelemetry = { accessDenied: true };
                    break;
                default:
                    throw new Error(`Unknown scenario: ${scenario}`);
            }
            const contents = readOptional(file);
            const entries = fs.readdirSync(directory).sort();
            const markerContents = fs.readFileSync(marker, 'utf8');
            process.env.NPM_CONFIG_USERCONFIG = originalPath;
            const updated = { url, auth: '//registry.example/feed/:_authToken=updated', rawValues: ['updated'] };
            const telemetry: TempUserConfigTelemetry = {};
            assert.throws(() => saveAndActivateTempUserConfig([updated], telemetry), expectedError);
            if (expectedTelemetry) {
                assert.deepStrictEqual(telemetry, expectedTelemetry);
            }
            assert.strictEqual(readOptional(file), contents);
            assert.deepStrictEqual(fs.readdirSync(directory).sort(), entries);
            assert.strictEqual(fs.readFileSync(marker, 'utf8'), markerContents);
            assert.strictEqual(process.env.NPM_CONFIG_USERCONFIG, originalPath);
        }
    }
    assert.strictEqual(fs.readFileSync(originalPath, 'utf8'), originalUserContents);
    tl.setResult(tl.TaskResult.Succeeded, 'Temporary user configuration scenario passed');
} catch (error) {
    tl.setResult(tl.TaskResult.Failed, error instanceof Error ? error.message : String(error));
} finally {
    // Restore write access so the test root can be deleted.
    for (const target of readOnlyFiles) {
        fs.chmodSync(target, 0o600);
    }
}
