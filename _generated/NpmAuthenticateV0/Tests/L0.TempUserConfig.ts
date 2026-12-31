import { TestHelpers } from './TestHelpers';
import { TestData, TestEnvVars } from './TestConstants';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { commandFromString } from 'azure-pipelines-task-lib/taskcommand';
import { SkipProjectNpmrcRestoreTaskVariable } from '../constants';
import { NpmrcFileIdentityTaskVariable } from '../npmrcBackupManager';

function publishedVariable(stdout: string, name: string): string[] {
    return stdout.split(/\r?\n/)
        .filter(line => line.startsWith('##vso[task.setvariable '))
        .map(commandFromString)
        .filter(command => command.properties.variable === name)
        .map(command => command.message);
}

function publishedUserConfig(stdout: string): string[] {
    return publishedVariable(stdout, 'NPM_CONFIG_USERCONFIG');
}

describe('NpmAuthenticate L0 - Temporary user configuration lifecycle', function () {
    this.timeout(20000);
    beforeEach(() => TestHelpers.beforeEach());
    afterEach(() => TestHelpers.afterEach());

    const scenarios = ['lifecycle', 'sections', 'stale job attempt', 'redirected directory', 'hard-linked file',
        'replaced file', 'unrecorded file', 'deleted file with other entries'];
    if (process.platform === 'win32') {
        scenarios.push('denied config file');
    } else {
        scenarios.push('symlinked file', 'permissive directory');
    }
    for (const scenario of scenarios) {
        it(`handles ${scenario} without modifying the source or hiding failures`, async function () {
            const root = TestHelpers.createTempDir('npm-user-l0-');
            const tr = await TestHelpers.runTestWithEnv({
                [TestEnvVars.tempUserConfigTestRoot]: root,
                [TestEnvVars.tempUserConfigScenario]: scenario
            }, 'TestSetupTempUserConfig.js');
            TestHelpers.assertSuccess(tr);
            TestHelpers.assertOutputContains(tr, 'Temporary user configuration scenario passed');
        });
    }

    if (process.platform === 'win32') {
        it('reports access denied in task telemetry when the temp config cannot be updated', async function () {
            const root = TestHelpers.createTempDir('npm-user-denied-');
            const registry = `${TestData.collectionUri}_packaging/TempUserConfigFeed/npm/registry/`;
            const env = {
                [TestEnvVars.npmrcPath]: TestHelpers.createTempNpmrc(`registry=${registry}\n`),
                [TestEnvVars.useTempUserConfig]: 'true',
                [TestEnvVars.tempUserConfigTestRoot]: root
            };
            const config = path.join(root, 'npmAuthenticate-v0', '.npmrc');
            const first = await TestHelpers.runTestWithEnv(env);
            TestHelpers.assertSuccess(first);
            TestHelpers.assertOutputNotContains(first, '"TempUserConfigAccessDenied"');

            fs.chmodSync(config, 0o444);
            try {
                const denied = await TestHelpers.runTestWithEnv(env);
                TestHelpers.assertFailure(denied);
                assert(denied.errorIssues.some(issue => /EPERM|EACCES/.test(issue)));
                TestHelpers.assertOutputContains(denied, '"TempUserConfigAccessDenied":true');
            } finally {
                fs.chmodSync(config, 0o600);
            }
        });
    }

    for (const mode of ['opt-in success', 'opt-in failure', 'automatic failure']) {
        it(`keeps workingFile unchanged on ${mode}`, async function () {
            const failure = mode !== 'opt-in success';
            const root = TestHelpers.createTempDir('npm-user-main-');
            const source = path.join(root, 'original.npmrc');
            const userContents = '# existing user settings\nproxy=https://proxy.example/\n';
            fs.writeFileSync(source, userContents);
            const registry = TestData.wifRegistryUrl;
            const original = '# project\nregistry=' + registry + '\nscript-shell=evil\n';
            const workingFile = TestHelpers.createTempNpmrc(original);
            const generatedPath = path.join(root, 'npmAuthenticate-v0', '.npmrc');
            const plantedContents = 'registry=https://packages.example.com/\n';
            const projectBackupRoot = failure ? TestHelpers.createTempDir('npm-user-project-') : '';
            const projectBackupDirectory = failure
                ? path.join(projectBackupRoot, 'npmAuthenticateBackup', 'backup')
                : '';
            if (failure) {
                fs.mkdirSync(projectBackupDirectory, { recursive: true });
                fs.writeFileSync(path.join(projectBackupDirectory, 'index.json'), JSON.stringify({
                    nextId: 1,
                    entries: { [workingFile]: 0 }
                }));
                fs.writeFileSync(path.join(projectBackupDirectory, '0'), original);
            }
            if (failure) {
                fs.mkdirSync(path.dirname(generatedPath), { mode: 0o700 });
                fs.writeFileSync(generatedPath, plantedContents, { mode: 0o600 });
            }
            const tr = await TestHelpers.runTestWithEnv({
                [TestEnvVars.npmrcPath]: workingFile,
                [TestEnvVars.useTempUserConfig]: mode === 'automatic failure' ? 'false' : 'true',
                [TestEnvVars.tempUserConfigTestRoot]: root,
                [TestEnvVars.userSourcePath]: source,
                [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
                [TestEnvVars.wifRegistryUrl]: registry,
                [TestEnvVars.wifToken]: TestData.wifToken,
                ...(failure ? {
                    SAVE_NPMRC_PATH: projectBackupDirectory,
                    NPM_AUTHENTICATE_TEMP_DIRECTORY: projectBackupRoot
                } : {}),
                ...(mode === 'automatic failure' ? { [TestEnvVars.tempUserConfigEnabled]: 'true' } : {}),
            });
            if (failure) {
                TestHelpers.assertFailure(tr);
                assert.deepStrictEqual(publishedVariable(tr.stdout, TestEnvVars.tempUserConfigEnabled), ['true']);
                assert(tr.errorIssues.some(issue => issue.includes('loc_mock_Error_TempUserConfigUnrecognizedDirectory')),
                    `Expected the unrecognized directory error; got ${JSON.stringify(tr.errorIssues)}`);
                assert.deepStrictEqual(publishedUserConfig(tr.stdout), []);
                assert.deepStrictEqual(publishedVariable(tr.stdout, 'SAVE_NPMRC_PATH'), []);
                assert.strictEqual(fs.readFileSync(generatedPath, 'utf8'), plantedContents);
                assert.strictEqual(fs.readFileSync(path.join(projectBackupDirectory, '0'), 'utf8'), original);
                assert(fs.existsSync(path.join(projectBackupDirectory, 'index.json')));
                TestHelpers.assertOutputNotContains(tr, `rmRF ${projectBackupRoot}`);
            } else {
                TestHelpers.assertSuccess(tr);
                assert.deepStrictEqual(publishedUserConfig(tr.stdout), [generatedPath]);
                const scope = registry.replace(/^https?:/, '');
                assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
                    `${scope}:_authToken=${TestData.wifToken}`
                ]);
            }
            assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
            assert.strictEqual(fs.readFileSync(source, 'utf8'), userContents);
        });
    }

    it('publishes the temp-mode flag before working-file validation fails', async function () {
        const root = TestHelpers.createTempDir('npm-user-validation-');
        const tr = await TestHelpers.runTestWithEnv({
            [TestEnvVars.npmrcPath]: path.join(root, 'invalid.txt'),
            [TestEnvVars.useTempUserConfig]: 'true',
            [TestEnvVars.tempUserConfigTestRoot]: root
        });

        TestHelpers.assertFailure(tr);
        assert.deepStrictEqual(publishedVariable(tr.stdout, TestEnvVars.tempUserConfigEnabled), ['true']);
        assert.deepStrictEqual(publishedUserConfig(tr.stdout), []);
    });

    it('writes only auth for the selected WIF feed and preserves user mappings on reauthentication', async function () {
        const root = TestHelpers.createTempDir('npm-user-wif-');
        const generatedPath = path.join(root, 'npmAuthenticate-v0', '.npmrc');
        const otherFeed = 'https://pkgs.dev.azure.com/testorg/_packaging/OtherFeed/npm/registry/';
        const original = `registry=${otherFeed}\n@team:registry=${TestData.wifRegistryUrl}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);
        const env = {
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.useTempUserConfig]: 'true',
            [TestEnvVars.tempUserConfigTestRoot]: root,
            [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
            [TestEnvVars.wifRegistryUrl]: TestData.wifRegistryUrl
        };
        const userMapping = '@team:registry=https://packages.example.com/team/';
        const authKey = '//pkgs.dev.azure.com/testorg/_packaging/WifFeed/npm/registry/:_authToken';

        const first = await TestHelpers.runTestWithEnv({ ...env, [TestEnvVars.wifToken]: TestData.wifToken });
        TestHelpers.assertSuccess(first);
        assert.deepStrictEqual(publishedUserConfig(first.stdout), [generatedPath]);
        assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
            `${authKey}=${TestData.wifToken}`
        ]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);

        fs.appendFileSync(generatedPath, `${userMapping}\nfetch-retries=4\n`);
        const nextToken = 'refreshed-wif-token';
        const second = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.useTempUserConfig]: 'false',
            [TestEnvVars.tempUserConfigEnabled]: 'true',
            [TestEnvVars.userSourcePath]: generatedPath,
            [TestEnvVars.wifToken]: nextToken
        });
        TestHelpers.assertSuccess(second);
        TestHelpers.assertOutputContains(second, '"TempUserConfigAutoEnabled":true');
        TestHelpers.assertOutputContains(second, '"TempUserConfigMixedModes":false');
        assert.deepStrictEqual(publishedUserConfig(second.stdout), [generatedPath]);
        assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
            userMapping, 'fetch-retries=4', `${authKey}=${nextToken}`
        ]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
    });

    it('recreates a deleted temp directory when the job flag keeps temp mode enabled', async function () {
        const root = TestHelpers.createTempDir('npm-user-recreate-');
        const registry = TestData.wifRegistryUrl;
        const original = `registry=${registry}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);
        const env = {
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.tempUserConfigTestRoot]: root,
            [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
            [TestEnvVars.wifRegistryUrl]: registry,
            [TestEnvVars.wifToken]: TestData.wifToken
        };
        const generatedDirectory = path.join(root, 'npmAuthenticate-v0');
        const generatedPath = path.join(generatedDirectory, '.npmrc');

        const first = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.useTempUserConfig]: 'true'
        });
        TestHelpers.assertSuccess(first);
        assert.deepStrictEqual(publishedVariable(first.stdout, TestEnvVars.tempUserConfigEnabled), ['true']);
        fs.rmSync(generatedDirectory, { recursive: true, force: true });

        const second = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.useTempUserConfig]: 'false',
            [TestEnvVars.tempUserConfigEnabled]: 'true'
        });
        TestHelpers.assertSuccess(second);
        TestHelpers.assertOutputContains(second, '"TempUserConfigAutoEnabled":true');
        assert.deepStrictEqual(publishedUserConfig(second.stdout), [generatedPath]);
        assert(fs.existsSync(generatedPath));
        assert(fs.readFileSync(generatedPath, 'utf8').includes(`:_authToken=${TestData.wifToken}`));
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
        assert.deepStrictEqual(publishedVariable(second.stdout, 'SAVE_NPMRC_PATH'), []);
    });

    it('does not enable temp mode from a leftover directory without the job flag', async function () {
        const root = TestHelpers.createTempDir('npm-user-leftover-');
        const backup = TestHelpers.createTempDir('npm-user-backup-');
        const registry = TestData.wifRegistryUrl;
        const original = `registry=${registry}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);
        const staleDirectory = path.join(root, 'npmAuthenticate-v0');
        fs.mkdirSync(staleDirectory);
        fs.writeFileSync(path.join(staleDirectory, '.job'), 'stale job marker');

        const tr = await TestHelpers.runTestWithEnv({
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.useTempUserConfig]: 'false',
            [TestEnvVars.tempUserConfigTestRoot]: root,
            [TestEnvVars.saveNpmrcPath]: backup,
            [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
            [TestEnvVars.wifRegistryUrl]: registry,
            [TestEnvVars.wifToken]: TestData.wifToken
        });

        TestHelpers.assertSuccess(tr);
        TestHelpers.assertNpmrcContains(workingFile, `:_authToken=${TestData.wifToken}`);
        assert.deepStrictEqual(publishedUserConfig(tr.stdout), []);
        assert.deepStrictEqual(publishedVariable(tr.stdout, TestEnvVars.tempUserConfigEnabled), []);
    });

    it('warns when switching from project mode and preserves cleanup for the project step', async function () {
        const root = TestHelpers.createTempDir('npm-user-mixed-');
        const backup = TestHelpers.createTempDir('npm-user-backup-');
        const registry = TestData.wifRegistryUrl;
        const original = `registry=${registry}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);
        const env = {
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.tempUserConfigTestRoot]: root,
            [TestEnvVars.saveNpmrcPath]: backup,
            [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
            [TestEnvVars.wifRegistryUrl]: registry,
            [TestEnvVars.wifToken]: TestData.wifToken
        };
        const project = await TestHelpers.runTestWithEnv({ ...env, [TestEnvVars.useTempUserConfig]: 'false' });
        TestHelpers.assertSuccess(project);
        TestHelpers.assertOutputContains(project, '"TempUserConfigInputSet":false');
        const injected = fs.readFileSync(workingFile, 'utf8');
        assert(injected.includes(`:_authToken=${TestData.wifToken}`));

        const tempToken = 'different-temp-token';
        const explicit = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.useTempUserConfig]: 'true',
            [TestEnvVars.wifToken]: tempToken
        });
        TestHelpers.assertSuccess(explicit);
        TestHelpers.assertWarningIssue(explicit, 'loc_mock_Warning_TempUserConfigMixedModes');
        TestHelpers.assertOutputContains(explicit, '"TempUserConfigMixedModes":true');
        TestHelpers.assertOutputContains(explicit, '"TempUserConfigInputSet":true');
        const generatedPath = path.join(root, 'npmAuthenticate-v0', '.npmrc');
        assert.deepStrictEqual(publishedUserConfig(explicit.stdout), [generatedPath]);
        assert(fs.readFileSync(generatedPath, 'utf8').includes(`:_authToken=${tempToken}`));

        assert.deepStrictEqual(publishedVariable(explicit.stdout, TestEnvVars.tempUserConfigEnabled), ['true']);
        const implicit = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.useTempUserConfig]: 'false',
            [TestEnvVars.tempUserConfigEnabled]: 'true'
        });
        TestHelpers.assertSuccess(implicit);
        TestHelpers.assertOutputContains(implicit, '"TempUserConfigInputSet":false');
        TestHelpers.assertOutputContains(implicit, '"TempUserConfigAutoEnabled":true');
        assert.deepStrictEqual(publishedUserConfig(implicit.stdout), [generatedPath]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), injected);

        const taskVariable = (output: string, name: string) => output.split(/\r?\n/)
            .filter(line => line.startsWith('##vso[task.settaskvariable '))
            .map(commandFromString)
            .find(command => command.properties.variable === name)?.message || '';
        const cleanupEnv = {
            [TestEnvVars.cleanupNpmrcPath]: workingFile,
            [TestEnvVars.cleanupSaveNpmrcPath]: backup
        };
        for (const tempRun of [explicit, implicit]) {
            const tempCleanup = await TestHelpers.runTestWithEnv({
                ...cleanupEnv,
                [TestEnvVars.skipProjectNpmrcRestore]: taskVariable(tempRun.stdout, SkipProjectNpmrcRestoreTaskVariable)
            }, 'TestSetupCleanup.js');
            TestHelpers.assertSuccess(tempCleanup);
            TestHelpers.assertOutputNotContains(tempCleanup, 'loc_mock_Warning_NpmrcIdentityUnavailable');
            assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), injected);
        }

        const projectCleanup = await TestHelpers.runTestWithEnv({
            ...cleanupEnv,
            [TestEnvVars.skipProjectNpmrcRestore]: '',
            [`VSTS_TASKVARIABLE_${NpmrcFileIdentityTaskVariable}`]: taskVariable(project.stdout, NpmrcFileIdentityTaskVariable)
        }, 'TestSetupCleanup.js');
        TestHelpers.assertSuccess(projectCleanup);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
        assert(fs.existsSync(generatedPath));
    });

    it('writes multiline credentials from an external service connection only to the temporary user config', async function () {
        const root = TestHelpers.createTempDir('npm-user-endpoint-');
        const generatedPath = path.join(root, 'npmAuthenticate-v0', '.npmrc');
        const original = `@vendor:registry=${TestData.externalRegistryUrl}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);

        const tr = await TestHelpers.runTestWithEnv({
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.useTempUserConfig]: 'true',
            [TestEnvVars.tempUserConfigTestRoot]: root,
            [TestEnvVars.customEndpoint]: TestData.externalEndpointId,
            [TestEnvVars.externalRegistryUrl]: TestData.externalRegistryUrl,
            [TestEnvVars.endpointAuthScheme]: 'UsernamePassword',
            [TestEnvVars.endpointUsername]: 'testuser',
            [TestEnvVars.endpointPassword]: 'testpass'
        }, 'TestSetupEndpointCredential.js');

        TestHelpers.assertSuccess(tr);
        assert.deepStrictEqual(publishedUserConfig(tr.stdout), [generatedPath]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
        const scope = '//registry.example.com/npm/';
        assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
            `${scope}:username=testuser`,
            `${scope}:_password=${Buffer.from('testpass').toString('base64')}`,
            `${scope}:email=testuser`,
            `${scope}:always-auth=true`
        ]);
    });
});
