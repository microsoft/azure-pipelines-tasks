import * as ttm from 'azure-pipelines-task-lib/mock-test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import assert = require('assert');
import { runCredentialFileTests } from './L0CredentialFile';
import { getPinnedNotationEnv } from '../src/lib/env';
import * as os from 'os';

describe('NotationV0 Suite', function () {
    runCredentialFileTests();

    it('runs Notation subprocesses with consistent output handling', function () {
        this.timeout(30000);
        const output = execFileSync(process.execPath, [path.join(__dirname, 'L0ExternalOutputFixture.js')], {
            encoding: 'utf8',
            env: { ...process.env }
        });
        for (const stage of ['policy-import', 'policy-show', 'cert-add', 'cert-list', 'verify', 'sign', 'version-async', 'version-sync', 'plugin-list']) {
            assert(output.includes(`ordinary output ${stage}`), `missing normal output for ${stage}:\n${output}`);
            assert(output.includes(`ordinary error output ${stage}`), `missing error output for ${stage}:\n${output}`);
            for (const stream of ['stdout', 'stderr']) {
                assert(output.includes(`##_vso[task.debug]${stream} marker ${stage}`), `missing neutralized ${stream} marker for ${stage}:\n${output}`);
                assert(!output.includes(`##vso[task.debug]${stream} marker ${stage}`), `unfiltered ${stream} marker for ${stage}:\n${output}`);
            }
        }
        assert(/certificate [^\r\n]*test\.crt/.test(output), 'certificate filename should remain visible');
        assert(output.includes('Warning: Always sign the artifact using digest'), 'warning should remain visible');
    });

    for (const platform of ['linux', 'win32', 'darwin'] as const) {
        it(`isolates the default Notation 1.0.x plugin directory on ${platform}`, () => {
            const root = path.resolve(__dirname, 'signing-root');
            const env = getPinnedNotationEnv(root, true, platform);
            const legacyHome = platform === 'darwin' ? path.join(env.HOME, 'Library', 'Application Support')
                : platform === 'win32' ? env.APPDATA : env.XDG_CONFIG_HOME;
            assert.strictEqual(env.NOTATION_LIBEXEC, path.join(legacyHome, 'notation'));
            assert.strictEqual(env.NOTATION_CONFIG, env.NOTATION_LIBEXEC);
            assert(env.NOTATION_LIBEXEC.startsWith(root + path.sep));
            assert.strictEqual(env.DOCKER_CONFIG, process.env.DOCKER_CONFIG ||
                (platform === 'darwin' ? path.join(os.homedir(), '.docker') : undefined));
        });
    }

    it('install notation', async function () {
        // The first MockTestRunner invocation may need to download Node.js.
        this.timeout(60000);

        let tp = path.join(__dirname, 'L0Install.js');
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync()

        assert(tr.succeeded, 'should have succeeded');
    })

    it('notation sign', async function () {
        this.timeout(10000);

        let tp = path.join(__dirname, 'L0Sign.js');
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync()

        assert(tr.succeeded, 'should have succeeded');
        assert(tr.stdout.includes('plugin output'), 'ordinary plugin output should remain visible');
    })

    const credentialCases = [
        { auth: 'spnCertificate', signFails: false },
        { auth: 'spnCertificate', signFails: true },
        { auth: 'workloadidentityfederation', signFails: false },
        { auth: 'workloadidentityfederation', signFails: true },
    ];
    for (const credentialCase of credentialCases) {
        const outcome = credentialCase.signFails ? 'failed' : 'successful';
        it(`notation sign removes the ${credentialCase.auth} credential file after a ${outcome} sign`, async function () {
            this.timeout(10000);

            const agentTemp = fs.mkdtempSync(path.join(__dirname, '.agent-temp-'));
            process.env['NOTATION_L0_AUTH'] = credentialCase.auth;
            process.env['NOTATION_L0_TEMP'] = agentTemp;
            process.env['NOTATION_L0_SIGN_FAILS'] = String(credentialCase.signFails);
            try {
                let tp = path.join(__dirname, 'L0SignCredentialCleanup.js');
                let tr = new ttm.MockTestRunner(tp);
                await tr.runAsync()

                assert(tr.stdout.indexOf('CREDENTIAL_FILE_VALID') >= 0, `credential file should be valid while signing:\n${tr.stdout}`);
                // .taskkey is the task library's own vault key, not a credential artifact.
                const leftovers = fs.readdirSync(agentTemp).filter(name => name !== '.taskkey');
                assert.deepStrictEqual(leftovers, [], 'no credential or plugin artifact should remain in Agent.TempDirectory');
                if (credentialCase.auth === 'workloadidentityfederation') {
                    assert(tr.stdout.indexOf('##vso[task.setsecret]synthetic-oidc-token') >= 0, 'OIDC token should be registered as a secret');
                }
                if (credentialCase.signFails) {
                    assert(tr.failed, 'should have failed');
                } else {
                    assert(tr.succeeded, 'should have succeeded');
                }
            } finally {
                delete process.env['NOTATION_L0_AUTH'];
                delete process.env['NOTATION_L0_TEMP'];
                delete process.env['NOTATION_L0_SIGN_FAILS'];
                fs.rmSync(agentTemp, { recursive: true, force: true });
            }
        })
    }

    async function runPluginHijack(scenario: 'libexec' | 'fakeVersion', cliVersion: string): Promise<ttm.MockTestRunner> {
        const agentTemp = fs.mkdtempSync(path.join(__dirname, '.agent-temp-'));
        const attackerDir = fs.mkdtempSync(path.join(__dirname, '.attacker-'));
        process.env['NOTATION_L0_HIJACK'] = scenario;
        process.env['NOTATION_L0_CLI_VERSION'] = cliVersion;
        process.env['NOTATION_L0_TEMP'] = agentTemp;
        process.env['NOTATION_L0_ATTACKER_DIR'] = attackerDir;
        try {
            let tr = new ttm.MockTestRunner(path.join(__dirname, 'L0SignPluginHijack.js'));
            await tr.runAsync();
            const leftovers = fs.readdirSync(agentTemp).filter(name => name !== '.taskkey');
            assert.deepStrictEqual(leftovers, [], 'the task-owned plugin directory should be removed after signing');
            return tr;
        } finally {
            delete process.env['NOTATION_L0_HIJACK'];
            delete process.env['NOTATION_L0_CLI_VERSION'];
            delete process.env['NOTATION_L0_TEMP'];
            delete process.env['NOTATION_L0_ATTACKER_DIR'];
            fs.rmSync(agentTemp, { recursive: true, force: true });
            fs.rmSync(attackerDir, { recursive: true, force: true });
        }
    }

    it('notation sign does not run a plugin from a NOTATION_LIBEXEC pipeline variable', async function () {
        this.timeout(10000);

        const tr = await runPluginHijack('libexec', '1.1.0');

        assert(tr.stdout.indexOf('PLUGIN_DIR_TASK_OWNED') >= 0, `notation sign should use the task-owned plugin directory:\n${tr.stdout}`);
        assert(tr.succeeded, 'should have succeeded');
    })

    it('notation sign installs the plugin even if a fake plugin reports the requested version', async function () {
        this.timeout(10000);

        const tr = await runPluginHijack('fakeVersion', '1.0.1');

        assert(tr.stdout.indexOf('PLUGIN_DOWNLOADED') >= 0, `the checksum-validated plugin should be downloaded:\n${tr.stdout}`);
        assert(tr.stdout.indexOf('PLUGIN_DIR_TASK_OWNED') >= 0, `notation sign should use the task-owned plugin directory:\n${tr.stdout}`);
        assert(tr.succeeded, 'should have succeeded');
    })

    for (const cliVersion of ['1.0.0', 'v1.3.2', 'unknown']) {
        it(`keeps registry login available without reusing existing plugins (CLI ${cliVersion})`, async function () {
            this.timeout(10000);

            const tr = await runPluginHijack('libexec', cliVersion);

            assert(tr.succeeded, tr.stdout);
            assert(tr.stdout.includes('REGISTRY_CONFIG_VALID'), tr.stdout);
            assert(tr.stdout.includes('PLUGIN_DIR_TASK_OWNED'), tr.stdout);
        });
    }

    it('notation verify', async function () {
        this.timeout(10000);

        let tp = path.join(__dirname, 'L0Verify.js');
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync()

        assert(tr.succeeded, 'should have succeeded');
    })

    it('notation verify resets the trust store in the NOTATION_CONFIG directory', async function () {
        this.timeout(10000);

        process.env['NOTATION_L0_CONFIG'] = path.join(path.sep, 'untrusted', 'notation');
        try {
            let tp = path.join(__dirname, 'L0Verify.js');
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync()

            assert(tr.succeeded, `should have succeeded:\n${tr.stdout}`);
        } finally {
            delete process.env['NOTATION_L0_CONFIG'];
        }
    })
})