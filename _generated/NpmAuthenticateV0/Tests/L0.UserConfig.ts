import { TestHelpers } from './TestHelpers';
import { TestData, TestEnvVars } from './TestConstants';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { commandFromString } from 'azure-pipelines-task-lib/taskcommand';

function publishedUserConfig(stdout: string): string[] {
    return stdout.split(/\r?\n/)
        .filter(line => line.startsWith('##vso[task.setvariable '))
        .map(commandFromString)
        .filter(command => command.properties.variable === 'NPM_CONFIG_USERCONFIG')
        .map(command => command.message);
}

describe('NpmAuthenticate L0 - User configuration lifecycle', function () {
    this.timeout(20000);
    beforeEach(() => TestHelpers.beforeEach());
    afterEach(() => TestHelpers.afterEach());

    for (const scenario of ['lifecycle', 'sections']) {
        it(`handles ${scenario} without modifying the source or hiding failures`, async function () {
            const root = TestHelpers.createTempDir('npm-user-l0-');
            const tr = await TestHelpers.runTestWithEnv({
                [TestEnvVars.userTestRoot]: root,
                [TestEnvVars.userScenario]: scenario
            }, 'TestSetupUserConfig.js');
            TestHelpers.assertSuccess(tr);
            TestHelpers.assertOutputContains(tr, 'User configuration scenario passed');
        });
    }

    for (const failure of [false, true]) {
        it(`keeps workingFile unchanged when opt-in execution ${failure ? 'fails' : 'succeeds'}`, async function () {
            const root = TestHelpers.createTempDir('npm-user-main-');
            const source = path.join(root, 'original.npmrc');
            const userContents = '# existing user settings\nproxy=https://proxy.example/\n';
            fs.writeFileSync(source, userContents);
            const registry = TestData.collectionUri + '_packaging/Feed/npm/registry/';
            const original = '# project\nregistry=' + registry + '\nscript-shell=evil\n';
            const workingFile = TestHelpers.createTempNpmrc(original);
            const generatedPath = path.join(root, 'npmAuthenticate-user', '.npmrc');
            if (failure) {
                fs.mkdirSync(generatedPath, { recursive: true });
            }
            const tr = await TestHelpers.runTestWithEnv({
                [TestEnvVars.npmrcPath]: workingFile,
                [TestEnvVars.useUserConfig]: 'true',
                [TestEnvVars.userTestRoot]: root,
                [TestEnvVars.userSourcePath]: source
            });
            if (failure) {
                TestHelpers.assertFailure(tr);
                assert(tr.errorIssues.some(issue => issue.includes(`loc_mock_Error_UserConfigNotFile ${generatedPath}`)),
                    `Expected the generated path error; got ${JSON.stringify(tr.errorIssues)}`);
                assert.deepStrictEqual(publishedUserConfig(tr.stdout), []);
                assert(fs.statSync(generatedPath).isDirectory());
            } else {
                TestHelpers.assertSuccess(tr);
                assert.deepStrictEqual(publishedUserConfig(tr.stdout), [generatedPath]);
                const generated = fs.readFileSync(generatedPath, 'utf8');
                assert(generated.includes('registry=' + registry));
                assert(generated.includes('_authToken=' + TestData.systemAccessToken));
                assert(!generated.includes('proxy='));
                assert(!generated.includes('script-shell'));
            }
            assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
            assert.strictEqual(fs.readFileSync(source, 'utf8'), userContents);
        });
    }

    it('publishes only the selected WIF feed and preserves user edits on reauthentication', async function () {
        const root = TestHelpers.createTempDir('npm-user-wif-');
        const generatedPath = path.join(root, 'npmAuthenticate-user', '.npmrc');
        const otherFeed = 'https://pkgs.dev.azure.com/testorg/_packaging/OtherFeed/npm/registry/';
        const original = `registry=${otherFeed}\n@team:registry=${TestData.wifRegistryUrl}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);
        const env = {
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.useUserConfig]: 'true',
            [TestEnvVars.userTestRoot]: root,
            [TestEnvVars.workloadIdentityServiceConnection]: TestData.wifServiceConnection,
            [TestEnvVars.wifRegistryUrl]: TestData.wifRegistryUrl
        };
        const registrySetting = `@team:registry=${TestData.wifRegistryUrl}`;
        const authKey = '//pkgs.dev.azure.com/testorg/_packaging/WifFeed/npm/registry/:_authToken';

        const first = await TestHelpers.runTestWithEnv({ ...env, [TestEnvVars.wifToken]: TestData.wifToken });
        TestHelpers.assertSuccess(first);
        assert.deepStrictEqual(publishedUserConfig(first.stdout), [generatedPath]);
        assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
            registrySetting, `${authKey}=${TestData.wifToken}`
        ]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);

        fs.appendFileSync(generatedPath, 'fetch-retries=4\n');
        const nextToken = 'refreshed-wif-token';
        const second = await TestHelpers.runTestWithEnv({
            ...env,
            [TestEnvVars.userSourcePath]: generatedPath,
            [TestEnvVars.wifToken]: nextToken
        });
        TestHelpers.assertSuccess(second);
        assert.deepStrictEqual(publishedUserConfig(second.stdout), [generatedPath]);
        assert.deepStrictEqual(fs.readFileSync(generatedPath, 'utf8').trimEnd().split(/\r?\n/), [
            'fetch-retries=4', registrySetting, `${authKey}=${nextToken}`
        ]);
        assert.strictEqual(fs.readFileSync(workingFile, 'utf8'), original);
    });

    it('writes multiline credentials from an external service connection only to the user config', async function () {
        const root = TestHelpers.createTempDir('npm-user-endpoint-');
        const generatedPath = path.join(root, 'npmAuthenticate-user', '.npmrc');
        const original = `@vendor:registry=${TestData.externalRegistryUrl}\n`;
        const workingFile = TestHelpers.createTempNpmrc(original);

        const tr = await TestHelpers.runTestWithEnv({
            [TestEnvVars.npmrcPath]: workingFile,
            [TestEnvVars.useUserConfig]: 'true',
            [TestEnvVars.userTestRoot]: root,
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
            original.trimEnd(),
            `${scope}:username=testuser`,
            `${scope}:_password=${Buffer.from('testpass').toString('base64')}`,
            `${scope}:email=testuser`,
            `${scope}:always-auth=true`
        ]);
    });
});
