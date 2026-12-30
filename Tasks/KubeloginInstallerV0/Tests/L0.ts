import path = require('path');
import fs = require('fs');
import * as assert from 'assert';

import * as ttm from 'azure-pipelines-task-lib/mock-test';

import {
  CACHED_LATEST_TAG,
  INSTALLED_VERSION,
  LATEST_TAG,
  RELEASES_URL,
  REMOVED_TAG,
  SCENARIO_VARIABLE,
  SYNTHETIC_TOKEN,
  TELEMETRY_PREFIX,
  getScenarioPaths
} from './ReleaseLookupScenarios';
import { TestString } from './TestStrings';

describe('TestUtils', function () {
  it('should unzip a release', async function () {
    const taskPath = path.join(__dirname, 'UnzipL0Tests.js');
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(taskPath);

    await tr.runAsync();

    assert(tr.stdOutContained(TestString.PathExists), "should have printed: " + TestString.PathExists);
    assert(tr.stdOutContained(TestString.PathNotExists), "should have printed: " + TestString.PathNotExists);
    assert(tr.stdOutContained(TestString.Err_ExtractionFailed), "should have printed: " + TestString.Err_ExtractionFailed);
  }).timeout(20000);

  xit('should get a release', async function () {
    const taskPath = path.join(__dirname, 'GetKubeloginReleaseL0Tests.js');
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(taskPath);

    await tr.runAsync();

    assert(tr.stdOutContained(TestString.Found0_0_29), 'should have printed: ' + TestString.Found0_0_29);
    assert(tr.stdOutContained(TestString.PlatformCorrect0_0_29), 'should have printed: ' + TestString.PlatformCorrect0_0_29);
    assert(tr.stdOutContained(TestString.ReleaseUrlValid0_0_29), 'should have printed: ' + TestString.ReleaseUrlValid0_0_29);
    assert(tr.stdOutContained(TestString.CheckSumValid0_0_29), 'should have printed: ' + TestString.CheckSumValid0_0_29);
    assert(tr.stdOutContained(TestString.Foundv0_0_29), 'should have printed: ' + TestString.Foundv0_0_29);
    assert(tr.stdOutContained(TestString.PlatformCorrectv0_0_29), 'should have printed: ' + TestString.PlatformCorrectv0_0_29);
    assert(tr.stdOutContained(TestString.ReleaseUrlValidv0_0_29), 'should have printed: ' + TestString.ReleaseUrlValidv0_0_29);
    assert(tr.stdOutContained(TestString.CheckSumValidv0_0_29), 'should have printed: ' + TestString.CheckSumValidv0_0_29);
    assert(tr.stdOutContained(TestString.Foundlatest), 'should have printed: ' + TestString.Foundlatest);
    assert(tr.stdOutContained(TestString.PlatformCorrectlatest), 'should have printed: ' + TestString.PlatformCorrectlatest);
    assert(tr.stdOutContained(TestString.ReleaseUrlValidlatest), 'should have printed: ' + TestString.ReleaseUrlValidlatest);
    assert(tr.stdOutContained(TestString.CheckSumValidlatest), 'should have printed: ' + TestString.CheckSumValidlatest);
    assert(tr.stdOutContained(TestString.NotFound123_1323), 'should have printed: ' + TestString.NotFound123_1323);
  }).timeout(60000);

  it('should resolve a platform', async function () {
    const taskPath = path.join(__dirname, 'ResolvePlatformL0Tests.js');
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(taskPath);

    await tr.runAsync();

    assert(tr.stdOutContained(TestString.darwinamd64), 'should have printed: ' + TestString.darwinamd64);
    assert(tr.stdOutContained(TestString.darwinarm64), 'should have printed: ' + TestString.darwinarm64);
    assert(tr.stdOutContained(TestString.linuxamd64), 'should have printed: ' + TestString.linuxamd64);
    assert(tr.stdOutContained(TestString.linuxarm64), 'should have printed: ' + TestString.linuxarm64);
    assert(tr.stdOutContained(TestString.winamd64), 'should have printed: ' + TestString.winamd64);
    assert(tr.stdOutContained(TestString.unsupported), 'should have printed: ' + TestString.unsupported);
  }).timeout(20000);

  it('should run successfully when installing Kublogin', async function () {
    const testPath: string = path.join(__dirname, 'InstallKubeloginL0Tests.js');
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(testPath);

    await tr.runAsync();

    assert(tr.succeeded, TestString.TaskSucceeded);
  }).timeout(20000);

  it('should fail when downloading kubelogin fails', async function () {
    const testPath: string = path.join(__dirname, 'InstallKubeloginL0TestsDownloadFails.js');
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(testPath);

    await tr.runAsync();

    assert(tr.failed, TestString.TaskFailed);
    assert(tr.stdOutContained(TestString.loc_mock_Info_DownloadingFailed), 'should have printed: ' + TestString.loc_mock_Info_DownloadingFailed);
  }).timeout(20000);
});

interface ReleaseLookupResult {
  tr: ttm.MockTestRunner;
  apiCalls: string[];
  apiOptions: string[];
  downloads: string[];
  cachedVersions: string[];
  sleeps: number[];
  versionChecks: string[];
  asset: string;
  telemetryCount: number;
  telemetry: any;
}

const TELEMETRY_KEYS: string[] = [
  'durationMs', 'failureStage', 'githubApiAuthenticated', 'githubApiCalls', 'githubApiLastStatus', 'outcome',
  'rateLimitRetries', 'rateLimitWaitMs', 'rateLimited', 'resilientLookup', 'resolutionSource', 'selfHosted',
  'taskVersion', 'toolCacheHit', 'versionMode'
];

async function runReleaseLookup(scenarioName: string): Promise<ReleaseLookupResult> {
  process.env[SCENARIO_VARIABLE] = scenarioName;
  try {
    const tr: ttm.MockTestRunner = new ttm.MockTestRunner(path.join(__dirname, 'ReleaseLookupL0Runner.js'));
    await tr.runAsync();

    const lines: string[] = tr.stdout.split(/\r?\n/);
    const values = (prefix: string) => lines.filter(line => line.indexOf(prefix) === 0).map(line => line.substring(prefix.length).trim());
    const telemetryLines: string[] = lines.filter(line => line.indexOf(TELEMETRY_PREFIX) === 0);
    // Expected asset names follow the platform the task resolved, which can differ from this test process.
    const platform: string = values('loc_mock_Info_KubeloginPlatform ')[0];

    return {
      tr,
      apiCalls: values('MOCK_GITHUB_API '),
      apiOptions: values('MOCK_GITHUB_API_OPTIONS '),
      downloads: values('MOCK_DOWNLOAD '),
      cachedVersions: values('MOCK_CACHE_FILE '),
      sleeps: values('MOCK_SLEEP ').map(Number),
      versionChecks: values('MOCK_TOOL_EXEC_SYNC '),
      asset: platform ? `kubelogin-${platform}.zip` : '',
      telemetryCount: telemetryLines.length,
      telemetry: telemetryLines.length ? JSON.parse(telemetryLines[0].substring(TELEMETRY_PREFIX.length)) : undefined
    };
  } finally {
    delete process.env[SCENARIO_VARIABLE];
  }
}

function assertTelemetry(result: ReleaseLookupResult, expected: { [key: string]: any }): void {
  assert(result.telemetry, 'an installation telemetry event should be published');
  assert.strictEqual(result.telemetryCount, 1, 'exactly one installation telemetry event should be published');
  assert.deepStrictEqual(Object.keys(result.telemetry).sort(), TELEMETRY_KEYS.slice().sort());
  assert(/^\d+\.\d+\.\d+$/.test(result.telemetry.taskVersion), 'telemetry should report the task version');
  assert.strictEqual(result.telemetry.selfHosted, '1');
  assert(!/https?:|github\.com|synthetic/i.test(JSON.stringify(result.telemetry)), 'telemetry must not contain URLs or credentials');
  Object.keys(expected).forEach(key => assert.deepStrictEqual(result.telemetry[key], expected[key], `telemetry ${key}`));
}

function assertFailedWith(result: ReleaseLookupResult, messageKey: string): void {
  assert(result.tr.failed, 'task should have failed');
  assert(result.tr.stdOutContained(`##vso[task.complete result=Failed;]loc_mock_${messageKey}`), `task should fail with ${messageKey}`);
}

function assertWarned(result: ReleaseLookupResult, messageKey: string): void {
  assert(result.tr.warningIssues.some(issue => issue.indexOf(`loc_mock_${messageKey}`) >= 0), `task should warn with ${messageKey}`);
}

// Only a latest-link download has an unknown version, so only then is the extracted binary asked for it.
function assertInstalledVersionLogged(result: ReleaseLookupResult, expected: boolean): void {
  assert.deepStrictEqual(result.versionChecks, expected ? ['extracted=true --version'] : []);
  assert.strictEqual(result.tr.stdOutContained(`loc_mock_Info_InstalledKubeloginVersion ${INSTALLED_VERSION}`), expected,
    `installed version ${INSTALLED_VERSION} should ${expected ? '' : 'not '}be logged`);
}

describe('KubeloginInstaller release lookup', function () {
  this.timeout(60000);

  it('keeps the current lookup when the flag is unset and reports baseline telemetry', async function () {
    const result = await runReleaseLookup('legacyLatest');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=false', `/releases/tags/${LATEST_TAG} authenticated=false`]);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/download/${LATEST_TAG}/${result.asset}`]);
    assert(!fs.existsSync(path.join(getScenarioPaths('legacyLatest').toolsDirectory, 'Kubelogin', 'latest-release.json')),
      'the latest version must not be remembered when the flag is off');
    assertInstalledVersionLogged(result, false);
    assertTelemetry(result, {
      resilientLookup: false, versionMode: 'latest', resolutionSource: 'githubApi', githubApiCalls: 2,
      githubApiLastStatus: 200, rateLimited: false, outcome: 'succeeded', failureStage: ''
    });
  });

  it('reports GitHub rate limiting on the latest lookup when the flag is off', async function () {
    const result = await runReleaseLookup('legacyLatestRateLimited');

    assertFailedWith(result, 'Err_GithubApiRateLimitExceeded');
    assertTelemetry(result, { resilientLookup: false, rateLimited: true, githubApiLastStatus: 403, outcome: 'failed', failureStage: 'releaseLookup' });
  });

  it('reports a missing latest release when the flag is off', async function () {
    const result = await runReleaseLookup('legacyLatestNotFound');

    assertFailedWith(result, 'Err_LatestTagNotFound');
    assertTelemetry(result, { resilientLookup: false, rateLimited: false, githubApiLastStatus: 404, outcome: 'failed' });
  });

  it('reports rate limiting on the version lookup instead of a missing version when the flag is off', async function () {
    const result = await runReleaseLookup('legacyTagRateLimited');

    assertFailedWith(result, 'Err_GithubApiRateLimitExceeded');
    assert(!result.tr.stdOutContained('loc_mock_Err_VersionNotFound'), 'rate limiting must not be reported as a missing version');
    assertTelemetry(result, { resilientLookup: false, versionMode: 'explicit', rateLimited: true, outcome: 'failed', failureStage: 'releaseLookup' });
  });

  it('reports a missing explicit version when the flag is off', async function () {
    const result = await runReleaseLookup('legacyTagNotFound');

    assertFailedWith(result, 'Err_VersionNotFound');
    assertTelemetry(result, { resilientLookup: false, rateLimited: false, outcome: 'failed' });
  });

  it('uses a cached explicit version without calling GitHub', async function () {
    const result = await runReleaseLookup('explicitCached');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, []);
    assert.deepStrictEqual(result.downloads, []);
    assertInstalledVersionLogged(result, false);
    assertTelemetry(result, {
      resilientLookup: true, versionMode: 'explicit', resolutionSource: 'explicitVersion', toolCacheHit: true,
      githubApiCalls: 0, outcome: 'succeeded'
    });
  });

  it('downloads an explicit version from its release URL without calling GitHub', async function () {
    const result = await runReleaseLookup('explicitDownload');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, []);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/download/${LATEST_TAG}/${result.asset}`]);
    assert.deepStrictEqual(result.cachedVersions, [LATEST_TAG]);
    assertTelemetry(result, { resolutionSource: 'explicitVersion', toolCacheHit: false, githubApiCalls: 0, outcome: 'succeeded' });
  });

  it('reports a missing explicit version when its release download is not found', async function () {
    const result = await runReleaseLookup('explicitMissing');

    assertFailedWith(result, 'Err_VersionNotFound');
    assert.deepStrictEqual(result.apiCalls, []);
    assertTelemetry(result, { githubApiCalls: 0, outcome: 'failed', failureStage: 'download' });
  });

  it('resolves latest with one GitHub call and remembers the result', async function () {
    const result = await runReleaseLookup('latestApi');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=false']);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/download/${LATEST_TAG}/${result.asset}`]);
    const cachePath = path.join(getScenarioPaths('latestApi').toolsDirectory, 'Kubelogin', 'latest-release.json');
    assert.strictEqual(JSON.parse(fs.readFileSync(cachePath, 'utf8')).tag, LATEST_TAG);
    assertInstalledVersionLogged(result, false);
    assertTelemetry(result, { resolutionSource: 'githubApi', githubApiCalls: 1, githubApiLastStatus: 200, outcome: 'succeeded' });
  });

  it('reuses a recently resolved latest version without calling GitHub', async function () {
    const result = await runReleaseLookup('latestFreshCache');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, []);
    assert.deepStrictEqual(result.downloads, []);
    assertTelemetry(result, { resolutionSource: 'latestTagCache', toolCacheHit: true, githubApiCalls: 0, outcome: 'succeeded' });
  });

  it('uses the last resolved latest version when GitHub rate limits the lookup', async function () {
    const result = await runReleaseLookup('latestRateLimitedStaleCache');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=false']);
    assert.deepStrictEqual(result.sleeps, []);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/download/${CACHED_LATEST_TAG}/${result.asset}`]);
    assertWarned(result, 'Warn_UsingStaleLatestVersion');
    assertInstalledVersionLogged(result, false);
    assertTelemetry(result, { resolutionSource: 'latestTagCacheStale', rateLimited: true, rateLimitRetries: 0, outcome: 'succeeded' });
  });

  it('downloads through the latest release link when GitHub rate limits the lookup and nothing is cached', async function () {
    const result = await runReleaseLookup('latestRateLimitedNoCache');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/latest/download/${result.asset}`]);
    assert.deepStrictEqual(result.cachedVersions, []);
    assertWarned(result, 'Warn_UsingLatestDownloadLink');
    assertInstalledVersionLogged(result, true);
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', rateLimited: true, outcome: 'succeeded' });
  });

  it('waits for a short retry-after period and retries the lookup', async function () {
    const result = await runReleaseLookup('latestRetryAfter');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.strictEqual(result.apiCalls.length, 2);
    assert.strictEqual(result.sleeps.length, 1);
    assert(result.sleeps[0] >= 2 && result.sleeps[0] <= 7, 'the retry should wait retry-after plus bounded jitter');
    assertTelemetry(result, { resolutionSource: 'githubApi', rateLimited: true, rateLimitRetries: 1, outcome: 'succeeded' });
    assert(result.telemetry.rateLimitWaitMs >= 2000, 'telemetry should report the retry wait');
  });

  it('authenticates release lookups with a personal access token connection alone', async function () {
    const result = await runReleaseLookup('authPatConnection');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=true']);
    assert.strictEqual(result.tr.warningIssues.length, 0, 'a usable connection should not produce warnings');
    assert(!result.tr.stdOutContained(SYNTHETIC_TOKEN), 'the token must not be written to the log');
    assertTelemetry(result, { githubApiAuthenticated: true, outcome: 'succeeded' });
  });

  it('authenticates release lookups with an OAuth connection', async function () {
    const result = await runReleaseLookup('authOAuthConnection');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=true']);
    assert.strictEqual(result.tr.warningIssues.length, 0, 'a usable connection should not produce warnings');
    assertTelemetry(result, { githubApiAuthenticated: true, outcome: 'succeeded' });
  });

  it('retries anonymously when GitHub rejects the connection token', async function () {
    const result = await runReleaseLookup('authTokenRejected');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=true', '/releases/latest authenticated=false']);
    assertWarned(result, 'Warn_GitHubTokenRejected');
    assertTelemetry(result, { githubApiCalls: 2, githubApiAuthenticated: false, githubApiLastStatus: 200, outcome: 'succeeded' });
  });

  it('continues anonymously when the authorization variable is set without a connection', async function () {
    const result = await runReleaseLookup('authVariableWithoutConnection');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, ['/releases/latest authenticated=false']);
    assertWarned(result, 'Warn_GitHubConnectionMissing');
    assertTelemetry(result, { githubApiAuthenticated: false, outcome: 'succeeded' });
  });

  it('uses the release URL when the latest release does not list the platform asset', async function () {
    const result = await runReleaseLookup('latestMissingAsset');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/download/${LATEST_TAG}/${result.asset}`]);
    assertTelemetry(result, { resolutionSource: 'githubApi', githubApiCalls: 1, outcome: 'succeeded' });
  });

  it('recovers through the latest release link when a remembered version no longer exists', async function () {
    const result = await runReleaseLookup('latestCachedTagMissing');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiCalls, []);
    assert.deepStrictEqual(result.downloads, [
      `${RELEASES_URL}/download/${REMOVED_TAG}/${result.asset}`,
      `${RELEASES_URL}/latest/download/${result.asset}`
    ]);
    assert(!fs.existsSync(path.join(getScenarioPaths('latestCachedTagMissing').toolsDirectory, 'Kubelogin', 'latest-release.json')),
      'the remembered version should be cleared');
    assertWarned(result, 'Warn_UsingLatestDownloadLink');
    assertInstalledVersionLogged(result, true);
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', githubApiCalls: 0, outcome: 'succeeded' });
  });

  it('stops retrying after two rate-limit waits and falls back to the latest release link', async function () {
    const result = await runReleaseLookup('latestRetryExhausted');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.strictEqual(result.apiCalls.length, 3);
    assert.strictEqual(result.sleeps.length, 2);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/latest/download/${result.asset}`]);
    assertInstalledVersionLogged(result, true);
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', rateLimited: true, rateLimitRetries: 2, outcome: 'succeeded' });
  });

  it('waits until the primary rate limit resets when the reset is soon', async function () {
    const result = await runReleaseLookup('latestResetWait');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.strictEqual(result.apiCalls.length, 2);
    assert.strictEqual(result.sleeps.length, 1);
    // The fixed clock is 123.456 s and the reset is at 150 s: 27 s rounded up, plus up to 5 s of jitter.
    assert(result.sleeps[0] >= 27 && result.sleeps[0] < 32, 'the wait should follow x-ratelimit-reset');
    assertTelemetry(result, { resolutionSource: 'githubApi', rateLimitRetries: 1, outcome: 'succeeded' });
  });

  it('does not wait on a secondary rate limit without retry-after', async function () {
    const result = await runReleaseLookup('latestSecondaryLimit');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.strictEqual(result.apiCalls.length, 1);
    assert.deepStrictEqual(result.sleeps, []);
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/latest/download/${result.asset}`]);
    assertInstalledVersionLogged(result, true);
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', rateLimited: true, rateLimitRetries: 0, outcome: 'succeeded' });
  });

  it('falls back to the latest release link when GitHub cannot be reached', async function () {
    const result = await runReleaseLookup('latestNetworkError');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.apiOptions, ['retryCount=2 suppressErrorIssue=true'], 'shared-client retries should stay short and quiet');
    assert.deepStrictEqual(result.downloads, [`${RELEASES_URL}/latest/download/${result.asset}`]);
    assertWarned(result, 'Warn_UsingLatestDownloadLink');
    assertInstalledVersionLogged(result, true);
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', githubApiLastStatus: 0, rateLimited: false, outcome: 'succeeded' });
  });

  it('keeps a latest-link installation when the installed version cannot be read', async function () {
    const result = await runReleaseLookup('latestLinkVersionCheckFails');

    assert(result.tr.succeeded, TestString.TaskSucceeded);
    assert.deepStrictEqual(result.versionChecks, ['extracted=true --version']);
    assert(!result.tr.stdOutContained('loc_mock_Info_InstalledKubeloginVersion'), 'a failed version check must not log a version');
    assert.deepStrictEqual(result.tr.errorIssues, []);
    assert(result.tr.warningIssues.every(issue => issue.indexOf('loc_mock_Warn_UsingLatestDownloadLink') >= 0),
      'a failed version check must not add warnings');
    assertTelemetry(result, { resolutionSource: 'latestDownloadLink', outcome: 'succeeded' });
  });
});
