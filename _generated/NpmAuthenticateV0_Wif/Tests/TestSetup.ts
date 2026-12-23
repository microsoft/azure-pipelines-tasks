import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as ma from 'azure-pipelines-task-lib/mock-answer';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { TestEnvVars, TestData } from './TestConstants';

delete process.env['SYSTEM_DEBUG'];

const taskPath = path.join(__dirname, '..', 'npmauth.js');
const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

const npmrcPath = process.env[TestEnvVars.npmrcPath] || '';
if (npmrcPath) {
    tr.setInput('workingFile', npmrcPath);
}
if (process.env[TestEnvVars.useTempUserConfig] !== undefined) {
    tr.setInput('useTempUserConfig', process.env[TestEnvVars.useTempUserConfig]);
}
if (process.env[TestEnvVars.tempUserConfigTestRoot]) {
    process.env.AGENT_TEMPDIRECTORY = process.env[TestEnvVars.tempUserConfigTestRoot];
    process.env.SYSTEM_JOBID = TestData.tempUserConfigJobId;
    process.env.SYSTEM_JOBATTEMPT = '1';
    delete process.env.npm_config_userconfig;
    delete process.env.NPM_CONFIG_USERCONFIG;
    if (process.env[TestEnvVars.userSourcePath]) {
        process.env.NPM_CONFIG_USERCONFIG = process.env[TestEnvVars.userSourcePath];
    }
}
if (process.env[TestEnvVars.customEndpoint]) {
    tr.setInput('customEndpoint', process.env[TestEnvVars.customEndpoint]);
}
if (process.env[TestEnvVars.workloadIdentityServiceConnection]) {
    tr.setInput('workloadIdentityServiceConnection', process.env[TestEnvVars.workloadIdentityServiceConnection]);
}
if (process.env[TestEnvVars.wifRegistryUrl]) {
    tr.setInput('feedUrl', process.env[TestEnvVars.wifRegistryUrl]);
}

process.env['SYSTEM_ACCESSTOKEN'] =
    process.env[TestEnvVars.systemAccessToken] || TestData.systemAccessToken;
if (process.env[TestEnvVars.existingEndpoints]) {
    process.env['EXISTING_ENDPOINTS'] = process.env[TestEnvVars.existingEndpoints];
}
process.env['AGENT_BUILDDIRECTORY'] = os.tmpdir();

// Pre-create SAVE_NPMRC_PATH for project-mode tests without a job temp directory.
if (!process.env[TestEnvVars.saveNpmrcPath] && !process.env[TestEnvVars.tempUserConfigTestRoot]) {
    const saveNpmrcBase = path.join(os.tmpdir(), 'npmAuthenticate');
    fs.mkdirSync(saveNpmrcBase, { recursive: true });
    process.env[TestEnvVars.saveNpmrcPath] = fs.mkdtempSync(saveNpmrcBase + path.sep);
}

// SYSTEMVSSCONNECTION for resolveInternalFeedCredentials
process.env['ENDPOINT_AUTH_PARAMETER_SYSTEMVSSCONNECTION_ACCESSTOKEN'] = TestData.systemAccessToken;
process.env['ENDPOINT_AUTH_SCHEME_SYSTEMVSSCONNECTION'] = 'OAuth';

const packagingLocationShouldFail = process.env[TestEnvVars.packagingLocationShouldFail] === 'true';
tr.registerMock('azure-pipelines-tasks-packaging-common/locationUtilities', {
    getPackagingUris: async function () {
        if (packagingLocationShouldFail) {
            throw new Error('Simulated packaging location failure');
        }
        return { PackagingUris: [TestData.collectionUri] };
    },
    ProtocolType: { Npm: 1 }
});

const throwTelemetryError = process.env[TestEnvVars.throwTelemetryError] === 'true';
tr.registerMock('azure-pipelines-tasks-artifacts-common/telemetry', {
    emitTelemetry: function (area: string, feature: string, data: unknown) {
        if (throwTelemetryError) {
            throw new Error('Simulated telemetry error');
        }
        console.log(`${TestData.telemetryPrefix}${area}.${feature}:${JSON.stringify(data)}`);
    }
});

const wifToken = process.env[TestEnvVars.wifToken];
const wifShouldFail = process.env[TestEnvVars.wifShouldFail] === 'true';
function verifyMockFeedUrl(feedUrl: string | URL): URL {
    const parsedFeedUrl = typeof feedUrl === 'string' ? new URL(feedUrl) : feedUrl;
    if (parsedFeedUrl.protocol !== 'https:') {
        throw new Error('Error_UrlHttpsRequired');
    }
    if (parsedFeedUrl.hostname !== 'dev.azure.com' && !parsedFeedUrl.hostname.endsWith('.dev.azure.com')) {
        throw new Error('Error_FeedUrlUntrustedHost');
    }
    return parsedFeedUrl;
}
tr.registerMock('azure-pipelines-tasks-artifacts-common/feedUrlUtils', {
    verifyAzureArtifactsFeedUrl: async function (feedUrl: string | URL) {
        console.log('Mock WIF: verifying registry');
        if (process.env[TestEnvVars.wifVerificationShouldFail] === 'true') {
            throw new Error('Simulated WIF discovery failure');
        }
        return verifyMockFeedUrl(feedUrl);
    }
});
tr.registerMock('azure-pipelines-tasks-artifacts-common/EntraWifUserServiceConnectionUtils', {
    getFederatedWorkloadIdentityCredentialsForFeed: async function (serviceConnectionName: string, feedUrl: string | URL) {
        console.log('Mock WIF: acquiring credentials');
        const parsedFeedUrl = verifyMockFeedUrl(feedUrl);
        const failingRegistry = process.env[TestEnvVars.wifFailingRegistry];
        if (wifShouldFail || (failingRegistry && parsedFeedUrl.href.includes(failingRegistry))) {
            throw new Error(`Simulated WIF failure for ${serviceConnectionName}`);
        }
        console.log(`Mock WIF: getFederatedWorkloadIdentityCredentialsForFeed called for ${parsedFeedUrl.href}`);
        return wifToken ? { accessToken: wifToken, feedUrl: parsedFeedUrl } : undefined;
    }
});

// Mock http/https for isEndpointInternal probe (returns non-Azure DevOps response)
const mockHttpModule = {
    get: function (
        _url: string,
        _options: unknown,
        callback: (response: { rawHeaders?: string[]; resume(): void }) => void
    ) {
        const mockResponse = {
            rawHeaders: ['Content-Type', 'application/json'],
            resume: function () {}
        };
        if (callback) { callback(mockResponse); }
        return { on: function () {} };
    }
};
tr.registerMock('https', mockHttpModule);
tr.registerMock('http', mockHttpModule);

// Mock npmrcCredential for external endpoint tests to avoid needing
// real ENDPOINT_AUTH_* env vars in the basic integration tests
const extUrl = process.env[TestEnvVars.externalRegistryUrl] || '';
const extToken = process.env[TestEnvVars.externalRegistryToken] || '';
const customEndpoint = process.env[TestEnvVars.customEndpoint] || '';

if (customEndpoint) {
    const credentials: typeof import('../npmrcCredential') = require('../npmrcCredential');
    tr.registerMock('./npmrcCredential', {
        ...credentials,
        resolveServiceEndpointCredential: async function () {
            const nerfDart = extUrl.replace(/^https?:/, '');
            return {
                url: extUrl,
                auth: `${nerfDart}:_authToken=${extToken}`
            };
        }
    });
}

const npmrcShouldExist = process.env[TestEnvVars.npmrcShouldExist] !== 'false';
const answers: ma.TaskLibAnswers = {
    which: {},
    checkPath: {},
    exist: { [npmrcPath]: npmrcShouldExist },
    stats: {}
};
tr.setAnswers(answers);

if (require.main === module) {
    tr.run();
}
