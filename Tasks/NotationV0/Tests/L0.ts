import * as ttm from 'azure-pipelines-task-lib/mock-test';
import * as fs from 'fs';
import * as path from 'path';
import assert = require('assert');
import { runCredentialFileTests } from './L0CredentialFile';
import { getPinnedNotationEnv } from '../src/lib/env';
import * as os from 'os';

describe('NotationV0 Suite', function () {
    runCredentialFileTests();

    for (const platform of ['linux', 'win32', 'darwin'] as const) {
        it(`uses the same plugin directory for Notation 1.0.x and newer on ${platform}`, () => {
            const root = path.resolve(__dirname, 'signing-root');
            const env = getPinnedNotationEnv(root, platform);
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

    // A root pipeline can set variables but not change the protected template or service connection.
    // It points Notation at a fake azure-kv plugin committed to its repository, which would receive the
    // service connection credentials. Each scenario checks the environment `notation sign` runs with.
    async function runPluginHijack(scenario: string): Promise<ttm.MockTestRunner> {
        const agentTemp = fs.mkdtempSync(path.join(__dirname, '.agent-temp-'));
        const attackerDir = fs.mkdtempSync(path.join(__dirname, '.attacker-'));
        process.env['NOTATION_L0_HIJACK'] = scenario;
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
            delete process.env['NOTATION_L0_TEMP'];
            delete process.env['NOTATION_L0_ATTACKER_DIR'];
            fs.rmSync(agentTemp, { recursive: true, force: true });
            fs.rmSync(attackerDir, { recursive: true, force: true });
        }
    }

    it('notation sign does not run a plugin from a NOTATION_LIBEXEC pipeline variable', async function () {
        this.timeout(10000);

        const tr = await runPluginHijack('libexec');

        assert(tr.stdout.indexOf('PLUGIN_DIR_TASK_OWNED') >= 0, `notation sign should use the task-owned plugin directory:\n${tr.stdout}`);
        assert(tr.succeeded, 'should have succeeded');
    })

    it('notation sign installs the plugin even if a fake plugin reports the requested version', async function () {
        this.timeout(10000);

        const tr = await runPluginHijack('fakeVersion');

        assert(tr.stdout.indexOf('PLUGIN_DOWNLOADED') >= 0, `the checksum-validated plugin should be downloaded:\n${tr.stdout}`);
        assert(tr.stdout.indexOf('PLUGIN_DIR_TASK_OWNED') >= 0, `notation sign should use the task-owned plugin directory:\n${tr.stdout}`);
        assert(tr.succeeded, 'should have succeeded');
    })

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