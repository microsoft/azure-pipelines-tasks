import { TestHelpers } from './TestHelpers';
import { TestData, TestEnvVars } from './TestConstants';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { commandFromString } from 'azure-pipelines-task-lib/taskcommand';
import { AutoEnabledTempUserConfigTaskVariable } from '../constants';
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
                // A project-mode step's backup must survive a failing temporary-mode step.
                ...(failure ? { NPM_AUTHENTICATE_TEMP_DIRECTORY: TestHelpers.createTempDir('npm-user-project-') } : {})
            });
            if (failure) {
                TestHelpers.assertFailure(tr);
                assert(tr.errorIssues.some(issue => issue.includes('loc_mock_Error_TempUserConfigUnrecognizedDirectory')),
                    `Expected the unrecognized directory error; got ${JSON.stringify(tr.errorIssues)}`);
                assert.deepStrictEqual(publishedUserConfig(tr.stdout), []);
                assert.deepStrictEqual(publishedVariable(tr.stdout, 'SAVE_NPMRC_PATH'), []);
                assert.strictEqual(fs.readFileSync(generatedPath, 'utf8'), plantedContents);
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
        const generatedPath = path.join(root, 'npmAuthenticate-v0', '.npmrc');
        assert.deepStrictEqual(publishedUserConfig(explicit.stdout), [generatedPath]);
        assert(fs.readFileSync(generatedPath, 'utf8').includes(`:_authToken=${tempToken}`));

        const implicit = await TestHelpers.runTestWithEnv({ ...env, [TestEnvVars.useTempUserConfig]: 'false' });
        TestHelpers.assertSuccess(implicit);
        assert.deepStrictEqual(publishedUserConfig(implicit.stdout), [generatedPath]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), injected);

        const taskVariable = (output: string, name: string) => output.split(/\r?\n/)
            .filter(line => line.startsWith('##vso[task.settaskvariable '))
            .map(commandFromString)
            .find(command => command.properties.variable === name)?.message || '';
        const cleanupEnv = {
            [TestEnvVars.useTempUserConfig]: 'false',
            [TestEnvVars.cleanupNpmrcPath]: workingFile,
            [TestEnvVars.cleanupSaveNpmrcPath]: backup
        };
        const implicitCleanup = await TestHelpers.runTestWithEnv({
            ...cleanupEnv,
            [TestEnvVars.cleanupAutoEnabled]: taskVariable(implicit.stdout, AutoEnabledTempUserConfigTaskVariable)
        }, 'TestSetupCleanup.js');
        TestHelpers.assertSuccess(implicitCleanup);
        TestHelpers.assertOutputNotContains(implicitCleanup, 'loc_mock_Warning_NpmrcIdentityUnavailable');
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), injected);

        const projectCleanup = await TestHelpers.runTestWithEnv({
            ...cleanupEnv,
            [TestEnvVars.cleanupAutoEnabled]: '',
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
