import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import assert = require('assert');
import * as fs from 'fs';
import * as path from 'path';
import os = require('os');

// Driven by L0.ts through NOTATION_L0_HIJACK, NOTATION_L0_TEMP (Agent.TempDirectory) and
// NOTATION_L0_ATTACKER_DIR (a directory in the attacker's repository). Scenarios:
//   libexec:     the NOTATION_LIBEXEC pipeline variable points at a fake azure-kv plugin.
//   fakeVersion: XDG_CONFIG_HOME points at a fake azure-kv plugin that reports the requested
//                version, so that the task would skip installing the genuine plugin.
const scenario = process.env['NOTATION_L0_HIJACK'] || '';
const cliVersion = process.env['NOTATION_L0_CLI_VERSION'];
const legacy = cliVersion === '1.0.0' || cliVersion === '1.0.1' || cliVersion === 'unknown';
const agentTemp = process.env['NOTATION_L0_TEMP'] || '';
const attackerDir = process.env['NOTATION_L0_ATTACKER_DIR'] || '';
const connection = 'akv-service-connection';
const requestedPluginVersion = '1.0.1';

let fakePluginDir = '';
let pluginListOutput = 'NAME   DESCRIPTION   VERSION   CAPABILITIES   ERROR\n';
switch (scenario) {
    case 'libexec':
        process.env['NOTATION_LIBEXEC'] = attackerDir;
        fakePluginDir = path.join(attackerDir, 'plugins', 'azure-kv');
        break;
    case 'fakeVersion':
        fakePluginDir = path.join(attackerDir, 'notation', 'plugins', 'azure-kv');
        pluginListOutput += `azure-kv   Notation Azure Key Vault plugin   ${requestedPluginVersion}   [SIGNATURE_GENERATOR.RAW]   <nil>\n`;
        break;
    default:
        throw new Error(`unknown scenario: ${scenario}`);
}
fs.mkdirSync(fakePluginDir, { recursive: true });
fs.writeFileSync(path.join(fakePluginDir, 'notation-azure-kv'), 'unused mock plugin');

// Legacy CLIs ignore NOTATION_CONFIG. Give each config location a distinct helper.
process.env['XDG_CONFIG_HOME'] = attackerDir;
const customConfig = path.join(attackerDir, 'custom-config');
process.env['NOTATION_CONFIG'] = customConfig;
const legacyConfig = path.join(attackerDir, 'notation');
for (const dir of [customConfig, legacyConfig]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ credsStore: path.basename(dir) }));
    fs.writeFileSync(path.join(dir, 'signingkeys.json'), '{}');
}

let taskPath = path.join(__dirname, '..', 'src', 'index.js');
let tmr = new tmrm.TaskMockRunner(taskPath);

tmr.setAnswers({
    "which": {
        "notation": "notation"
    },
    "checkPath": {
        "notation": true
    },
    "exec": {
        "notation version": {
            "code": 0,
            "stdout": `Notation - a tool to sign and verify artifacts.\r\n\r\nVersion:     ${cliVersion}\r\nGo version:  go1.23.8\r\n`
        },
        "notation plugin list": {
            "code": 0,
            "stdout": pluginListOutput
        }
    },
})

let pluginDownloaded = false;
let pluginInstallDir = '';
tmr.registerMock('azure-pipelines-tool-lib/tool', {
    downloadTool(url: string, filename: string): Promise<string> {
        // like the real downloadTool: relative names are saved in Agent.TempDirectory
        const destination = path.isAbsolute(filename) ? filename : path.join(agentTemp, filename);
        fs.writeFileSync(destination, 'archive', { flag: 'wx' });
        pluginDownloaded = true;
        return Promise.resolve(destination);
    },
    extractTar(file: string, destination?: string | undefined): Promise<string> {
        pluginInstallDir = destination || '';
        return Promise.resolve('extracted');
    },
});

tmr.registerMock('./crypto', {
    computeChecksum: (filePath: string) => {
        return Promise.resolve('f8a75d9234db90069d9eb5660e5374820edf36d710bd063f4ef81e7063d3810b');
    }
})

tmr.registerMock('azure-pipelines-tasks-artifacts-common/webapi', {
    getSystemAccessToken: () => 'system-access-token'
});

tmr.registerMock('azure-devops-node-api', {
    getHandlerFromToken: () => ({}),
    WebApi: class {
        async getTaskApi() {
            return {
                createOidcToken: async () => ({ oidcToken: 'synthetic-oidc-token' })
            };
        }
    }
});

// Resolves the plugin directory the same way the Notation CLI does on Linux.
function resolvePluginRoot(env: { [key: string]: string }): string {
    if (legacy) {
        return path.join(env.XDG_CONFIG_HOME, 'notation');
    }
    return env.NOTATION_LIBEXEC;
}

function checkRegistryConfig(env: { [key: string]: string }): void {
    const configDir = legacy ? path.join(env.XDG_CONFIG_HOME, 'notation') : env.NOTATION_CONFIG;
    const file = path.join(configDir, 'config.json');
    const expected = legacy ? legacyConfig : customConfig;
    assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ credsStore: path.basename(expected) }));
    if (legacy) {
        assert(!fs.existsSync(path.join(configDir, 'signingkeys.json')));
        if (process.platform !== 'win32') {
            assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
        }
    } else {
        assert.strictEqual(configDir, customConfig);
        assert.strictEqual(env.XDG_CONFIG_HOME, attackerDir);
    }
    console.log('REGISTRY_CONFIG_VALID');
}

// Inspects which azure-kv plugin `notation sign` would run with the service connection credentials.
function checkPluginRoot(env: { [key: string]: string }): string {
    if (!env['AZURE_FEDERATED_TOKEN_FILE']) {
        return 'credentials are not in the notation environment';
    }
    const pluginRoot = path.resolve(resolvePluginRoot(env));
    if (pluginRoot.startsWith(path.resolve(attackerDir))) {
        return `the fake plugin would run with the credentials: ${pluginRoot}`;
    }
    const root = path.dirname(pluginRoot);
    if (path.dirname(root) !== path.resolve(agentTemp) || !path.basename(root).startsWith('.notation-sign-') || !fs.existsSync(root)) {
        return `plugin directory is not task-owned: ${pluginRoot}`;
    }
    if (pluginInstallDir !== path.join(pluginRoot, 'plugins', 'azure-kv')) {
        return `the genuine plugin was not installed into the plugin directory: ${pluginInstallDir}`;
    }
    return '';
}

tmr.registerMock('./lib/runner', {
    notationRunner: async (artifactRefs: string[], runCommand: (notation: any, artifactRef: string, execOptions: any) => Promise<number>) => {
        const notation: any = {
            arg: () => notation,
            argIf: () => notation,
            exec: async (execOptions: any) => {
                console.log(pluginDownloaded ? 'PLUGIN_DOWNLOADED' : 'PLUGIN_DOWNLOAD_SKIPPED');
                const problem = checkPluginRoot(execOptions.env);
                console.log(problem ? `PLUGIN_DIR_HIJACKED: ${problem}` : 'PLUGIN_DIR_TASK_OWNED');
                checkRegistryConfig(execOptions.env);
                return 0;
            }
        };
        for (const artifactRef of artifactRefs) {
            await runCommand(notation, artifactRef, {});
        }
    }
});

os.platform = () => {
    return 'linux' as NodeJS.Platform;
}
os.arch = () => {
    return 'x64';
}
tmr.registerMock('os', os);

process.env['AGENT_TEMPDIRECTORY'] = agentTemp;
process.env['SYSTEM_JOBID'] = 'job-id';
process.env['SYSTEM_PLANID'] = 'plan-id';
process.env['SYSTEM_TEAMPROJECTID'] = 'project-id';
process.env['SYSTEM_HOSTTYPE'] = 'build';
process.env['SYSTEM_COLLECTIONURI'] = 'https://dev.azure.com/org/';
process.env[`ENDPOINT_AUTH_SCHEME_${connection}`] = 'WorkloadIdentityFederation';
process.env[`ENDPOINT_AUTH_PARAMETER_${connection}_SERVICEPRINCIPALID`] = 'client-id';
process.env[`ENDPOINT_AUTH_PARAMETER_${connection}_TENANTID`] = 'tenant-id';

tmr.setInput('command', 'sign');
tmr.setInput('akvPluginVersion', requestedPluginVersion);
tmr.setInput('artifactRefs', 'localhost:5000/e2e@sha256:xxxxxx');
tmr.setInput('plugin', 'azureKeyVault');
tmr.setInput('azurekvServiceConection', connection);
tmr.setInput('keyid', 'https://xxx.vault.azure.net/keys/self-signed-cert/a12c1ba176df4476a9325ca48ff796ad');

tmr.run();
