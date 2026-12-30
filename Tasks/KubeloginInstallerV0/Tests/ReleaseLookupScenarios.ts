import path = require('path');

export interface MockHttpResponse {
  statusCode: number;
  headers?: { [name: string]: string };
  body?: any;
  // When set, the mocked request throws a network error with this code instead of returning a response.
  networkError?: string;
}

export interface ReleaseLookupScenario {
  // Value of DistributedTask.Tasks.KubeloginInstallerResilientReleaseLookup; undefined leaves the flag unset.
  flag?: 'true' | 'false';
  kubeloginVersion: string;
  // GitHub API responses keyed by path below /repos/Azure/kubelogin, returned in order; the last one repeats.
  api?: { [apiPath: string]: MockHttpResponse[] };
  cachedVersions?: string[];
  latestTagCache?: { tag: string; ageMinutes: number };
  missingDownloads?: string[];
  // Endpoint authorization as the agent provides it; the token parameter name differs by connection scheme.
  gitHubConnection?: { scheme: string; parameters: { [name: string]: string } };
  useAuthorizationVariable?: boolean;
  // Makes the mocked kubelogin --version exit with an error, as a binary the agent cannot run would.
  versionCheckFails?: boolean;
}

export const SCENARIO_VARIABLE = 'KUBELOGIN_L0_SCENARIO';
export const FIXED_NOW_MS = 123456;
export const PLATFORMS: string[] = ['darwin-amd64', 'darwin-arm64', 'linux-amd64', 'linux-arm64', 'win-amd64'];
export const FEATURE_ENVIRONMENT_VARIABLE = 'DISTRIBUTEDTASK_TASKS_KUBELOGININSTALLERRESILIENTRELEASELOOKUP';
export const GITHUB_CONNECTION_ID = 'SYNTHETICGITHUB';
export const SYNTHETIC_TOKEN = 'synthetic-l0-token';
export const RELEASES_URL = 'https://github.com/Azure/kubelogin/releases';
export const LATEST_TAG = 'v0.2.23';
export const CACHED_LATEST_TAG = 'v0.2.20';
export const REMOVED_TAG = 'v0.2.21';
// Version the mocked kubelogin binary reports; it differs from every API tag, so tests show where a logged version came from.
export const INSTALLED_VERSION = 'v0.2.24';
export const TELEMETRY_PREFIX = '##vso[telemetry.publish area=TaskEndpointId;feature=KubeloginInstaller]';

// The runner fixes Date.now() at FIXED_NOW_MS, so a reset at epoch second 3724 is about one hour away.
const primaryRateLimit: MockHttpResponse = {
  statusCode: 403,
  headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '3724' },
  body: { message: 'API rate limit exceeded' }
};

// Assets for every platform, so fixtures match whichever platform the task resolves at run time.
function release(tag: string): MockHttpResponse {
  const assets: any[] = [];
  PLATFORMS.forEach(platform => {
    [`kubelogin-${platform}.zip`, `kubelogin-${platform}.zip.sha256`].forEach(name =>
      assets.push({ name, browser_download_url: `${RELEASES_URL}/download/${tag}/${name}` }));
  });
  return { statusCode: 200, body: { tag_name: tag, assets } };
}

function tooManyRequests(retryAfterSeconds: string): MockHttpResponse {
  return { statusCode: 429, headers: { 'retry-after': retryAfterSeconds } };
}

export function getScenarios(): { [name: string]: ReleaseLookupScenario } {
  const latestRelease = release(LATEST_TAG);
  const patConnection = { scheme: 'PersonalAccessToken', parameters: { accessToken: SYNTHETIC_TOKEN } };
  const oauthConnection = { scheme: 'OAuth', parameters: { AccessToken: SYNTHETIC_TOKEN } };

  return {
    legacyLatest: { kubeloginVersion: 'latest', api: { '/releases/latest': [latestRelease], [`/releases/tags/${LATEST_TAG}`]: [latestRelease] } },
    legacyLatestRateLimited: { flag: 'false', kubeloginVersion: 'latest', api: { '/releases/latest': [primaryRateLimit] } },
    legacyLatestNotFound: { flag: 'false', kubeloginVersion: 'latest', api: { '/releases/latest': [{ statusCode: 404 }] } },
    legacyTagRateLimited: { flag: 'false', kubeloginVersion: '0.2.23', api: { [`/releases/tags/${LATEST_TAG}`]: [primaryRateLimit] } },
    legacyTagNotFound: { flag: 'false', kubeloginVersion: '9.9.9', api: { '/releases/tags/v9.9.9': [{ statusCode: 404 }] } },
    explicitCached: { flag: 'true', kubeloginVersion: '0.2.23', cachedVersions: ['0.2.23'] },
    explicitDownload: { flag: 'true', kubeloginVersion: 'v0.2.23' },
    explicitMissing: { flag: 'true', kubeloginVersion: '9.9.9', missingDownloads: ['/download/v9.9.9/'] },
    latestApi: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [latestRelease] } },
    latestMissingAsset: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [{ statusCode: 200, body: { tag_name: LATEST_TAG, assets: [] } }] } },
    latestFreshCache: { flag: 'true', kubeloginVersion: 'latest', latestTagCache: { tag: CACHED_LATEST_TAG, ageMinutes: 10 }, cachedVersions: ['0.2.20'] },
    latestCachedTagMissing: { flag: 'true', kubeloginVersion: 'latest', latestTagCache: { tag: REMOVED_TAG, ageMinutes: 10 }, missingDownloads: [`/download/${REMOVED_TAG}/`] },
    latestRateLimitedStaleCache: { flag: 'true', kubeloginVersion: 'latest', latestTagCache: { tag: CACHED_LATEST_TAG, ageMinutes: 180 }, api: { '/releases/latest': [primaryRateLimit] } },
    latestRateLimitedNoCache: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [primaryRateLimit] } },
    latestRetryAfter: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [tooManyRequests('2'), latestRelease] } },
    latestRetryExhausted: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [tooManyRequests('1')] } },
    latestResetWait: {
      flag: 'true', kubeloginVersion: 'latest',
      api: { '/releases/latest': [{ statusCode: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '150' } }, latestRelease] }
    },
    latestSecondaryLimit: {
      flag: 'true', kubeloginVersion: 'latest',
      api: { '/releases/latest': [{ statusCode: 403, headers: { 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': '124' }, body: { message: 'You have exceeded a secondary rate limit.' } }] }
    },
    latestNetworkError: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [{ statusCode: 0, networkError: 'ECONNREFUSED' }] } },
    latestLinkVersionCheckFails: { flag: 'true', kubeloginVersion: 'latest', api: { '/releases/latest': [primaryRateLimit] }, versionCheckFails: true },
    authPatConnection: { flag: 'true', kubeloginVersion: 'latest', gitHubConnection: patConnection, api: { '/releases/latest': [latestRelease] } },
    authOAuthConnection: { flag: 'true', kubeloginVersion: 'latest', gitHubConnection: oauthConnection, api: { '/releases/latest': [latestRelease] } },
    authTokenRejected: { flag: 'true', kubeloginVersion: 'latest', gitHubConnection: patConnection, api: { '/releases/latest': [{ statusCode: 401 }, latestRelease] } },
    authVariableWithoutConnection: { flag: 'true', kubeloginVersion: 'latest', useAuthorizationVariable: true, api: { '/releases/latest': [latestRelease] } }
  };
}

export function getScenarioPaths(scenarioName: string) {
  const root = path.join(__dirname, 'temp', 'release-lookup', scenarioName);
  return { root, toolsDirectory: path.join(root, 'tools'), tempDirectory: path.join(root, 'tmp') };
}
