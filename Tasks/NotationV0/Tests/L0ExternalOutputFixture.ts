import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import assert = require('assert');

async function main(): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notation-output-test-'));
    try {
        const bin = path.join(root, 'bin');
        const trustStore = path.join(root, 'truststore');
        const certDir = path.join(trustStore, 'x509', 'ca', 'test');
        fs.mkdirSync(bin);
        fs.mkdirSync(certDir, { recursive: true });
        fs.writeFileSync(path.join(certDir, 'test.crt'), 'test certificate');
        const script = path.join(bin, 'fake-notation.js');
        fs.writeFileSync(script, `#!/usr/bin/env node
const args = process.argv.slice(2);
const stage = args[0] === 'verify' || args[0] === 'sign' ? args[0] : args.slice(0, 2).join('-');
process.stdout.write('ordinary output ' + stage + '\\n');
process.stderr.write('ordinary error output ' + stage + '\\n');
process.stdout.write('##vso[task.debug]stdout marker ' + stage + '\\n');
process.stderr.write('##vso[task.debug]stderr marker ' + stage + '\\n');
if (stage === 'cert-add') {
    process.stdout.write('certificate ' + args[args.length - 1] + '\\n');
}
if (stage === 'verify') {
    process.stdout.write('Warning: Always sign the artifact using digest\\n');
}
`);
        if (process.platform === 'win32') {
            fs.writeFileSync(path.join(bin, 'notation.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
        } else {
            fs.copyFileSync(script, path.join(bin, 'notation'));
            fs.chmodSync(path.join(bin, 'notation'), 0o755);
        }

        process.env.PATH = bin + path.delimiter + process.env.PATH;
        process.env.AGENT_TEMPDIRECTORY = root;
        process.env.NOTATION_CONFIG = path.join(root, 'config');
        process.env.INPUT_ARTIFACTREFS = 'example.test/image:tag';
        process.env.INPUT_TRUSTPOLICY = path.join(root, 'policy.json');
        process.env.INPUT_TRUSTSTORE = trustStore;

        const taskLib = require('azure-pipelines-task-lib/task') as typeof import('azure-pipelines-task-lib/task');
        const { ToolRunner } = require('azure-pipelines-task-lib/toolrunner') as typeof import('azure-pipelines-task-lib/toolrunner');
        const exec = ToolRunner.prototype.exec;
        const execSync = ToolRunner.prototype.execSync;
        ToolRunner.prototype.exec = function (options) {
            assert.deepStrictEqual(options?.externalOutput, { source: 'childProcess' });
            return exec.call(this, options);
        };
        ToolRunner.prototype.execSync = function (options) {
            assert.deepStrictEqual(options?.externalOutput, { source: 'childProcess' });
            return execSync.call(this, options);
        };
        taskLib.setResourcePath(path.join(__dirname, '..', 'task.json'));
        const { verify } = require('../src/verify') as typeof import('../src/verify');
        const { execNotation, execNotationSync } = require('../src/lib/notation') as typeof import('../src/lib/notation');
        const { notationRunner } = require('../src/lib/runner') as typeof import('../src/lib/runner');
        await verify();
        await notationRunner(['example.test/image:tag'], artifact => ['sign', artifact]);
        await execNotation(['version-async']);
        execNotationSync(['version-sync'], { errStream: process.stdout });
        execNotationSync(['plugin', 'list'], { errStream: process.stdout });
        execNotationSync(['version'], { silent: true });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
