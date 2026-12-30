import './ReleaseLookupScenarioEnv';

import fs = require('fs');
import path = require('path');
import ma = require('azure-pipelines-task-lib/mock-answer');
import tmrm = require('azure-pipelines-task-lib/mock-run');

// Product modules must not be imported here: anything loaded before tr.run() bypasses the registered mocks.
import { INSTALLED_VERSION, MockHttpResponse, PLATFORMS, SCENARIO_VARIABLE, getScenarioPaths, getScenarios } from './ReleaseLookupScenarios';

const scenarioName: string = process.env[SCENARIO_VARIABLE] || '';
const scenario = getScenarios()[scenarioName];
const paths = getScenarioPaths(scenarioName);

const apiRoot = 'https://api.github.com/repos/Azure/kubelogin';
const downloadedZip = path.join(paths.tempDirectory, 'kubelogin-download.zip');
const extractedDirectory = path.join(paths.tempDirectory, 'extracted');
const kubeloginOnPath = path.join(paths.tempDirectory, 'bin', 'kubelogin');
const cacheDirectory = (version: string) => path.join(paths.toolsDirectory, 'Kubelogin', version, 'x64');

if (scenario.latestTagCache) {
  // Date.now() is fixed by TestHelper, so the task computes the same age.
  const resolvedAt = new Date(Date.now() - scenario.latestTagCache.ageMinutes * 60 * 1000);
  fs.mkdirSync(path.join(paths.toolsDirectory, 'Kubelogin'), { recursive: true });
  fs.writeFileSync(
    path.join(paths.toolsDirectory, 'Kubelogin', 'latest-release.json'),
    JSON.stringify({ tag: scenario.latestTagCache.tag, resolvedAtUtc: resolvedAt.toISOString() }));
}

const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'kubelogin.js'));

const exist: { [filePath: string]: boolean } = {};
exist[downloadedZip] = true;
(scenario.cachedVersions || []).forEach(version =>
  PLATFORMS.forEach(platform => exist[path.join(cacheDirectory(version), `kubelogin-${platform}.zip`)] = true));
const checkPath: { [filePath: string]: boolean } = {};
checkPath[kubeloginOnPath] = true;
tr.setAnswers(<ma.TaskLibAnswers>{ exist, checkPath, which: { kubelogin: kubeloginOnPath } });

const responses: { [apiPath: string]: MockHttpResponse[] } = JSON.parse(JSON.stringify(scenario.api || {}));

class MockWebRequest {
  public method: string;
  public uri: string;
  public body: any;
  public headers: any;
}

tr.registerMock('azure-pipelines-tasks-azure-arm-rest/webClient', {
  WebRequest: MockWebRequest,
  sendRequest: async (request: MockWebRequest, options?: any) => {
    const apiPath = request.uri.indexOf(apiRoot) === 0 ? request.uri.substring(apiRoot.length) : request.uri;
    const authenticated = !!(request.headers && request.headers['Authorization']);
    console.log(`MOCK_GITHUB_API ${apiPath} authenticated=${authenticated}`);
    console.log(`MOCK_GITHUB_API_OPTIONS retryCount=${options ? options.retryCount : ''} suppressErrorIssue=${options ? options.suppressErrorIssue : ''}`);
    const queue = responses[apiPath];
    const response: MockHttpResponse = queue && queue.length
      ? (queue.length > 1 ? queue.shift() : queue[0])
      : { statusCode: 404, body: { message: 'Not Found' } };
    if (response.networkError) {
      const error: any = new Error(`connect ${response.networkError}`);
      error.code = response.networkError;
      throw error;
    }
    return { statusMessage: '', headers: {}, ...response };
  },
  sleepFor: async (seconds: number) => {
    console.log(`MOCK_SLEEP ${seconds}`);
  }
});

tr.registerMock('azure-pipelines-tool-lib/tool', {
  cleanVersion: (version: string) => {
    const match = /^v?(\d+\.\d+\.\d+)$/.exec((version || '').trim());
    return match ? match[1] : '';
  },
  findLocalTool: (toolName: string, version: string) => {
    const cleaned = (version || '').replace(/^v/, '');
    const hit = (scenario.cachedVersions || []).indexOf(cleaned) >= 0;
    console.log(`MOCK_TOOL_CACHE_LOOKUP ${cleaned} hit=${hit}`);
    return hit ? cacheDirectory(cleaned) : '';
  },
  downloadTool: async (url: string) => {
    console.log(`MOCK_DOWNLOAD ${url}`);
    if ((scenario.missingDownloads || []).some(fragment => url.indexOf(fragment) >= 0)) {
      const error: any = new Error('Unexpected HTTP response: 404');
      error.httpStatusCode = 404;
      throw error;
    }
    return downloadedZip;
  },
  cacheFile: async (sourceFile: string, targetFile: string, toolName: string, version: string) => {
    console.log(`MOCK_CACHE_FILE ${version}`);
    return cacheDirectory(version.replace(/^v/, ''));
  },
  extractZip: async (zipPath: string) => {
    // Both binary names exist so the task finds the one for whichever platform it resolves.
    const binaryDirectory = path.join(extractedDirectory, 'bin');
    fs.mkdirSync(binaryDirectory, { recursive: true });
    fs.writeFileSync(path.join(binaryDirectory, 'kubelogin'), '');
    fs.writeFileSync(path.join(binaryDirectory, 'kubelogin.exe'), '');
    return extractedDirectory;
  },
  prependPath: (toolPath: string) => {
    console.log('MOCK_PREPEND_PATH');
  }
});

tr.registerMockExport('tool', (toolPath: string) => {
  const args: string[] = [];
  const toolRunner: any = {
    arg: (value: string) => {
      args.push(value);
      return toolRunner;
    },
    line: () => toolRunner,
    exec: async () => 0,
    execSync: () => {
      // Shows whether the task asked the binary it just extracted rather than one found on PATH.
      console.log(`MOCK_TOOL_EXEC_SYNC extracted=${path.dirname(toolPath) === path.join(extractedDirectory, 'bin')} ${args.join(' ')}`);
      const stdout = `kubelogin version\ngit hash: ${INSTALLED_VERSION}/0123456789abcdef\nGo version: go1.24.0\nPlatform: linux/amd64`;
      // A failing check still prints a version, so only its exit code keeps the version out of the log.
      return scenario.versionCheckFails
        ? { code: 1, stdout, stderr: 'mock version check failure', error: null }
        : { code: 0, stdout, stderr: '', error: null };
    }
  };
  return toolRunner;
});

tr.run();
