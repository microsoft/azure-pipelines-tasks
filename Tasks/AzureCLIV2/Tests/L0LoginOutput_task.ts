import assert = require('assert');
import fs = require('fs');
import os = require('os');
import path = require('path');
import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import { IExecOptions, IExecSyncOptions } from 'azure-pipelines-task-lib/toolrunner';
import type { LoginOutputScenario } from './L0LoginOutput';

const scenario: LoginOutputScenario = JSON.parse(process.env['AZURECLI_LOGIN_OUTPUT_TEST_SCENARIO']);
const pythonLogin = scenario.authentication === 'python';
const fileInvocation = pythonLogin || scenario.authentication === 'fallback';
const federation = scenario.authentication === 'federation' || scenario.authentication === 'azureDevOps';
const certificate = scenario.authentication === 'certificate';
const certificatePath = path.join(os.tmpdir(), 'azure-cli-output-test-cert.pem');
const runner = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'azureclitask.js'));

Object.defineProperty(process, 'platform', { value: fileInvocation ? 'win32' : 'linux' });
process.env['DISTRIBUTEDTASK_TASKS_ENABLELATEBOUNDIDTOKEN'] = 'true';
process.env['DISTRIBUTEDTASK_TASKS_USEAZVERSION'] = 'false';
process.env['DISTRIBUTEDTASK_TASKS_AZURECLIUSEFILEINVOCATION'] = String(fileInvocation);
const feature = 'DISTRIBUTEDTASK_TASKS_ENABLEVSOCOMMANDBLOCKINGRMTASKS';
if (scenario.blocking === undefined) {
    delete process.env[feature];
} else {
    process.env[feature] = String(scenario.blocking);
}
process.env['SYSTEM_COLLECTIONURI'] = 'https://dev.azure.com/testorg/';
process.env['SYSTEM_TEAMPROJECT'] = 'test-project';

runner.setInput('connectedServiceNameARM', 'AzureRM');
runner.setInput('azureDevOpsServiceConnection', 'AzureRM');
runner.setInput('connectionType', scenario.authentication === 'azureDevOps' ? 'azureDevOps' : 'azureRM');
runner.setInput('scriptType', 'bash');
runner.setInput('scriptLocation', 'inlineScript');
runner.setInput('cwd', __dirname);
runner.setInput('useGlobalConfig', 'true');
runner.setInput('visibleAzLogin', String(scenario.visible));
runner.registerMockExport('getEndpointAuthorizationScheme', () =>
    federation ? 'WorkloadIdentityFederation' :
        scenario.authentication === 'identity' ? 'ManagedServiceIdentity' : 'ServicePrincipal');
runner.registerMockExport('getEndpointAuthorizationParameter', (_endpoint: string, name: string) => ({
    serviceprincipalid: 'spId',
    serviceprincipalkey: 'spKey',
    tenantid: 'tenantId',
    authenticationType: certificate ? 'spnCertificate' : 'spnKey',
    servicePrincipalCertificate: 'test-certificate',
    idToken: 'test-federated-token'
}[name]));
runner.registerMockExport('getEndpointDataParameter', (_endpoint: string, name: string) => ({
    SubscriptionID: 'subscriptionId',
    environment: 'AzureCloud'
}[name]));

const tool = {
    on: () => tool,
    exec: async (options: IExecOptions) => {
        assert.strictEqual(options.externalOutput, undefined, 'user script output must not be filtered');
        console.log('##vso[task.debug]user-script-marker');
        return 0;
    }
};
const scriptType = { getTool: async () => tool, cleanUp: async () => {} };
runner.registerMock('./src/ScriptType', {
    ScriptTypeFactory: {
        getSriptType: () => scriptType,
        getScriptType: () => scriptType
    }
});
runner.registerMock('./src/AzureCliCredentialFile', {
    createServicePrincipalCertificate: () => ({
        certificatePath,
        directoryPath: path.dirname(certificatePath)
    }),
    removeServicePrincipalCertificate: () => {}
});
runner.registerMock('fs', {
    ...fs,
    existsSync: (file: string) => file.endsWith('python.exe') ? pythonLogin : fs.existsSync(file)
});
runner.registerMock('azure-pipelines-tasks-artifacts-common/telemetry', { emitTelemetry: () => {} });
runner.registerMock('azure-pipelines-tasks-azure-arm-rest/azCliUtility', { validateAzModuleVersion: async () => {} });
runner.registerMock('azure-pipelines-task-lib/toolrunner', require('azure-pipelines-task-lib/mock-toolrunner'));

let login: string;
if (federation) {
    login = 'login --service-principal -u "spId" --tenant "tenantId" --allow-no-subscriptions --federated-token "test-federated-token"';
} else if (scenario.authentication === 'identity') {
    login = 'login --identity';
} else {
    const credential = certificate ? `--certificate="${certificatePath}"` : '--password="spKey"';
    login = `login --service-principal -u "spId" ${credential} --tenant "tenantId" --allow-no-subscriptions`;
}
if (!scenario.visible) {
    login += ' --output none';
}
const loginCommand = pythonLogin ? `python.exe -IBm azure.cli ${login}` : `az ${login}`;
runner.setAnswers({
    which: { az: 'az', 'python.exe': 'python.exe' },
    checkPath: { az: true, 'python.exe': true },
    exec: {
        'az --version': { code: 0, stdout: 'azure-cli 2.66.0' },
        'az cloud set -n AzureCloud': { code: 0 },
        'az account set --subscription "subscriptionId"': { code: 0 },
        'az account clear': { code: 0 },
        'az extension show --name azure-devops': { code: 0, stdout: '{}' },
        'az devops configure --defaults organization="https://dev.azure.com/testorg/"': { code: 0 },
        'az devops configure --defaults project="test-project"': { code: 0 },
        'az devops configure --defaults project=\'\' organization=': { code: 0 },
        [loginCommand]: {
            code: scenario.fail ? 1 : 0,
            stdout: 'normal account name ##vso[task.debug]login-stdout-marker\n',
            stderr: 'normal login diagnostic ##vso[task.debug]login-stderr-marker\n'
        }
    }
});
// mock-task snapshots inputs when loaded, so import it only after setting up the scenario.
import('azure-pipelines-task-lib/mock-task').then(mockTask => {
    const execSync = mockTask.execSync.bind(mockTask);
    runner.registerMockExport('execSync', (tool: string, args: string, options?: IExecSyncOptions) => {
        if (args.startsWith('login ') || args.startsWith('-IBm azure.cli login ')) {
            assert(options && options.externalOutput, 'login must use external output handling');
            assert.strictEqual(options.externalOutput.source, 'childProcess');
            assert.strictEqual(options.externalOutput.vsoCommandMode,
                scenario.blocking ? 'blockAndTelemetry' : 'telemetryOnly');
            assert.strictEqual(tool, pythonLogin ? 'python.exe' : 'az');
            assert.strictEqual(args.includes('--output none'), !scenario.visible);
            console.log('LOGIN_OUTPUT_OPTIONS_VERIFIED');
        }
        return execSync(tool, args, options);
    });
    runner.run();
});
