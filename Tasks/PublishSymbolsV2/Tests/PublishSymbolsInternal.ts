import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');
import { ClientToolMockHelper } from './PublishSymbolsMockHelper';

let taskPath = path.join(__dirname, '..', 'clienttoolmain.js');
let tmr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

tmr.setInput('PublishSymbols', 'true');
tmr.setInput('DetailedLog', 'true');
tmr.setInput('SymbolsFolder', 'c:\\temp');
tmr.setInput('SearchPattern', 'pattern/to/files/*')
tmr.setInput('SymbolExpirationInDays', '365')
tmr.setVariableName('SYMBOLTOOL_FILE_PATH', 'mock/location/symbol.exe');
let umh: ClientToolMockHelper = new ClientToolMockHelper(tmr);

const tempDir = process.env['AGENT_TEMPDIRECTORY'] || "c:\\agent\\_temp";
const publishResult = {
    "code": 0,
    "stdout": "Symbol.exe output",
    "stderr": ""
};
const publishName = "testpublishsymbol/testpublishsymbolbuild/2021.11.30/1/8fd4c05c-e13b-4dc1-8f0f-7e1c661db3b5";
const fileList = path.join(tempDir, "ListOfSymbols-8fd4c05c-e13b-4dc1-8f0f-7e1c661db3b5.txt");

umh.mockClientToolCommand("publish", publishName, "c:\\temp", '365', fileList, publishResult);

// Azure DevOps service connection scenario (adoServiceConnection input is set by the test).
if (process.env['INPUT_ADOSERVICECONNECTION']) {
    const wifToken = 'ado-wif-token';
    const symbolService = 'https://myorg.artifacts.visualstudio.com';

    umh.mockClientToolCommand("publish", publishName, "c:\\temp", '365', fileList, publishResult, symbolService);

    tmr.registerMock('azure-pipelines-tasks-artifacts-common/EntraWifUserServiceConnectionUtils', {
        getFederatedWorkloadIdentityCredentials: async (serviceConnection: string, tenantId?: string) => {
            console.log(`MOCK_WIF_TOKEN_REQUEST connection=${serviceConnection} tenant=${tenantId}`);
            return wifToken;
        }
    });

    (global as any).fetch = async (url: string, init?: { method?: string }) => {
        console.log(`MOCK_TENANT_LOOKUP ${init && init.method} ${url}`);
        return { headers: { get: (name: string) => name === 'X-VSS-ResourceTenant' ? 'mock-tenant-id' : null } };
    };

    // Only the area lookup differs from the shared mock; the rest mirrors it.
    tmr.registerMock('azure-pipelines-tasks-packaging-common/universal/ClientToolUtilities', {
        getClientToolFromService: () => 'mock/location/symbol.exe',
        getSystemAccessToken: () => 'system-token',
        retryOnExceptionHelper: async (action: () => Promise<any>) => await action(),
        retryOnNullOrExceptionHelper: async (action: () => Promise<any>) => await action(),
        trimEnd: (data: string) => data,
        getServiceUriFromAreaId: async (serviceUri: string, accessToken: string, areaId: string) => {
            console.log(`MOCK_AREA_LOOKUP ${serviceUri} area=${areaId} token=${accessToken}`);
            if (accessToken !== wifToken) {
                throw new Error(`Unexpected access token '${accessToken}'`);
            }
            return areaId === '951917ac-a960-4999-8464-e3f0aa25b381' ? 'https://vssps.example/' : symbolService;
        }
    });
}

tmr.run();