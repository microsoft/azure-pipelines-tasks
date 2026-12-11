import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as tl from 'azure-pipelines-task-lib/task';
import { saveAndActivateUserConfig, userConfigDirectoryName } from '../npmUserConfig';
import { getRegistriesFromNpmrc } from '../npmauthutils';
import { TestEnvVars } from './TestConstants';

tl.setResourcePath(path.join(__dirname, '..', 'task.json'));
const root = process.env[TestEnvVars.userTestRoot];
const originalPath = path.join(root, 'original.npmrc');
const projectPath = path.join(root, 'project.npmrc');
const file = path.join(root, userConfigDirectoryName, '.npmrc');
const scenario = process.env[TestEnvVars.userScenario];
const url = 'https://registry.example/feed/';
const first = { url, auth: '//registry.example/feed/:_authToken=first' };
const invalidEntry = /single, valid npm setting/i;
const originalUserContents = 'proxy=https://proxy.example/\n';

try {
    fs.writeFileSync(originalPath, originalUserContents);
    fs.writeFileSync(projectPath, 'registry=https://registry.example/feed\n'
        + '@team:registry=https://second.example/\n'
        + '@invalid scope:registry=https://registry.example/feed/\nscript-shell=evil\n');
    const settings = getRegistriesFromNpmrc(projectPath, 'readOnlySettings');
    if (scenario === 'sections') {
        fs.mkdirSync(path.dirname(file));
        fs.writeFileSync(file, '[section]\nkey=value\n');
        assert.throws(() => saveAndActivateUserConfig(settings, [first]), /INI sections/i);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), '[section]\nkey=value\n');
        assert.strictEqual(process.env.NPM_CONFIG_USERCONFIG, originalPath);
    } else {
        saveAndActivateUserConfig(settings, [first]);
        assert.strictEqual(process.env.NPM_CONFIG_USERCONFIG, file);
        let content = fs.readFileSync(file, 'utf8');
        assert(content.includes(`registry=${url}`));
        assert(content.includes(first.auth));
        assert(!content.includes('@team:registry'), 'Unauthenticated registries must not be written');
        assert(!content.includes('@invalid scope:registry'), 'Unsupported registry keys must not be written');
        assert(!content.includes('script-shell'), 'Non-registry project settings must not be copied');
        assert(!content.includes('proxy='), 'Existing user settings must not be copied');

        // Simulate a later `npm config set` step.
        fs.appendFileSync(file, 'cache=/tmp/npm-cache\n');
        saveAndActivateUserConfig(settings, [
            { url: 'https://second.example/', auth: '//second.example/:_authToken=second' },
            { url, auth: '//registry.example/feed/:_authToken=latest' }
        ]);
        content = fs.readFileSync(file, 'utf8');
        assert(content.includes('cache=/tmp/npm-cache'));
        assert(content.includes('@team:registry=https://second.example/'));
        assert(content.includes('_authToken=second'));
        assert(content.includes('_authToken=latest'));
        assert(!content.includes('_authToken=first'));
        assert.strictEqual(content.split(/\r?\n/).filter(line => line === `registry=${url}`).length, 1);

        const invalidAuth = '//other.example/:_authToken=x';
        assert.throws(() => saveAndActivateUserConfig(settings, [{ url, auth: invalidAuth }]), invalidEntry);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), content);
    }
    assert.strictEqual(fs.readFileSync(originalPath, 'utf8'), originalUserContents);
    tl.setResult(tl.TaskResult.Succeeded, 'User configuration scenario passed');
} catch (error) {
    tl.setResult(tl.TaskResult.Failed, error instanceof Error ? error.message : String(error));
}
