const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const yaml = require('js-yaml');

const releaseNotesPath = path.join(__dirname, 'ci-release-notes', 'release-notes.js');
const releaseNotesSource = fs.readFileSync(releaseNotesPath, 'utf8');

async function runReleaseNotes({ dryRun, token, releaseTagStatus = 404 }) {
    const calls = [];
    const output = [];
    const notesRequire = require('node:module').createRequire(releaseNotesPath);
    const pr = { title: 'Update Bash', number: 42, pull_request: { merged_at: '2025-12-10T00:00:00Z' } };
    const exit = Symbol('process exit');
    let exitCode = 0;
    try {
        await vm.runInNewContext(releaseNotesSource, {
            require(id) {
                if (id === '../ci-util') {
                    return { run: () => '', genTaskPath: '_generated', tasksSourcePath: 'Tasks' };
                }
                if (id === '@octokit/rest') {
                    return { Octokit: function () {
                        this.hook = { before(event, callback) {
                            assert.equal(event, 'request');
                            const options = { headers: {} };
                            callback(options);
                            assert.equal(options.headers.authorization, `Bearer ${token}`);
                            calls.push('auth');
                        } };
                        this.repos = {
                            async getReleaseByTag() {
                                calls.push('getReleaseByTag');
                                throw Object.assign(new Error(`GitHub returned ${releaseTagStatus}`), { status: releaseTagStatus });
                            },
                            async getLatestRelease() {
                                calls.push('getLatestRelease');
                                return { data: { published_at: '2025-12-01T00:00:00Z' } };
                            },
                            async createRelease({ tag_name, body, target_commitish }) {
                                calls.push('createRelease');
                                assert.equal(tag_name, 'v267');
                                assert.match(body, /Update Bash/);
                                assert.equal(target_commitish, 'releases/example');
                                return { data: { html_url: 'https://example.test/release' } };
                            }
                        };
                        this.search = { async issuesAndPullRequests({ page }) {
                            calls.push('searchPullRequests');
                            return { data: { items: page === 1 ? [pr] : [] } };
                        } };
                        this.pulls = { async listFiles() {
                            calls.push('listFiles');
                            return { data: [{ filename: 'Tasks/BashV3/task.json' }] };
                        } };
                    } };
                }
                return notesRequire(id);
            },
            process: {
                argv: ['node', releaseNotesPath, '--version', '267', '--releaseBranch', 'releases/example', '--isDryRun', dryRun],
                env: { GITHUB_APP_TOKEN: token },
                exit(code) { exitCode = code; throw exit; }
            },
            console: { log: (...args) => output.push(args.join(' ')) }
        }, { filename: releaseNotesPath });
    } catch (error) {
        if (error !== exit) throw error;
    }
    return { calls, output, exitCode };
}

test('dry runs authenticate and generate notes without publishing', async () => {
    const { calls, output, exitCode } = await runReleaseNotes({ dryRun: 'true', token: 'ghs_test' });
    assert.equal(exitCode, 0);
    assert.deepEqual(calls, ['auth', 'getLatestRelease', 'searchPullRequests', 'searchPullRequests', 'listFiles']);
    assert.match(output.join('\n'), /Update Bash/);
});

test('production uses the app token to check the tag and create the release', async () => {
    const { calls, exitCode } = await runReleaseNotes({ dryRun: 'false', token: 'ghs_test' });
    assert.equal(exitCode, 0);
    assert.deepEqual(calls, ['auth', 'getReleaseByTag', 'getLatestRelease', 'searchPullRequests', 'searchPullRequests', 'listFiles', 'createRelease']);
});

test('missing configuration cannot fall through to a GitHub write', async () => {
    await assert.rejects(runReleaseNotes({ dryRun: 'false', token: '$(GitHubAppToken)' }), /GITHUB_APP_TOKEN is required/);
    await assert.rejects(runReleaseNotes({ dryRun: '', token: 'ghs_test' }), /--isDryRun must be true or false/);
});

test('a failed tag lookup is not treated as an available tag', async () => {
    await assert.rejects(runReleaseNotes({ dryRun: 'false', token: 'ghs_test', releaseTagStatus: 403 }), /GitHub returned 403/);
});

function readYaml(...parts) {
    return yaml.load(fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8'));
}

test('protected resources are only included for manual master releases with publishing enabled', () => {
    const jobs = readYaml('.azure-pipelines', '.vsts.release.yml').extends.parameters.stages[0].jobs;
    assert.ok(!jobs.some(job => job.job === 'github_release'));
    const gate = "${{ if and(eq(variables['Build.Reason'], 'Manual'), eq(variables['Build.SourceBranch'], 'refs/heads/master'), not(parameters.skip_publish)) }}";
    const [job] = jobs.find(entry => entry[gate])[gate];
    assert.equal(job.job, 'github_release');
    assert.deepEqual(job.variables, [{ group: 'ADOTA-GitHub-Release-App' }]);
    assert.equal(job.steps[0].template, '/ci/github-release.yml@self');
});

test('dry runs omit the branch push and mint a read-only token; only week three publishes notes', () => {
    const { steps } = readYaml('ci', 'github-release.yml');
    assert.ok(steps.some(step => step["${{ if not(parameters.dryRun) }}"]?.[0].displayName === 'Push release branch'));
    assert.ok(!steps.some(step => step.displayName === 'Push release branch'));
    const token = steps.find(step => step.template === '/.azure-pipelines/get-github-token.yml@self');
    assert.equal(token.parameters.contentsPermission, "${{ iif(parameters.dryRun, 'read', 'write') }}");
    const prepare = steps.find(step => step.name === 'prepareReleaseNotes');
    assert.match(prepare.condition, /or\(eq\(variables\['currentSprintWeek'\], '3'\), eq\(variables\['isDryRun'\], 'true'\)\)/);
    const release = steps.find(step => step.displayName === 'Create Release');
    assert.match(release.condition, /eq\(variables\['prepareReleaseNotes.ready'\], 'true'\)/);
});
