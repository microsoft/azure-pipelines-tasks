import * as taskLib from 'azure-pipelines-task-lib/task';

export type InstallStage = 'releaseLookup' | 'download' | 'extraction' | 'verification';
export type ResolutionSource = 'none' | 'githubApi' | 'explicitVersion' | 'latestTagCache' | 'latestTagCacheStale' | 'latestDownloadLink';

// One bounded event per run. It must not carry tokens, URLs, response bodies, or organization/job identity.
interface InstallTelemetry {
  taskVersion: string;
  resilientLookup: boolean;
  versionMode: 'latest' | 'explicit' | 'unknown';
  selfHosted: string;
  resolutionSource: ResolutionSource;
  toolCacheHit: boolean;
  githubApiCalls: number;
  githubApiAuthenticated: boolean;
  githubApiLastStatus: number;
  rateLimited: boolean;
  rateLimitRetries: number;
  rateLimitWaitMs: number;
  outcome: 'succeeded' | 'failed' | 'unknown';
  failureStage: string;
  durationMs: number;
}

const telemetry: InstallTelemetry = {
  taskVersion: 'unknown',
  resilientLookup: false,
  versionMode: 'unknown',
  selfHosted: 'unknown',
  resolutionSource: 'none',
  toolCacheHit: false,
  githubApiCalls: 0,
  githubApiAuthenticated: false,
  githubApiLastStatus: 0,
  rateLimited: false,
  rateLimitRetries: 0,
  rateLimitWaitMs: 0,
  outcome: 'unknown',
  failureStage: '',
  durationMs: 0
};

let stage: InstallStage = 'releaseLookup';
let startedAtMs: number = Date.now();

export function startInstallTelemetry(resilientLookup: boolean, latest: boolean): void {
  startedAtMs = Date.now();
  telemetry.resilientLookup = resilientLookup;
  telemetry.versionMode = latest ? 'latest' : 'explicit';
  telemetry.taskVersion = readTaskVersion();
  const selfHosted = taskLib.getVariable('Agent.IsSelfHosted');
  telemetry.selfHosted = selfHosted === '1' || selfHosted === '0' ? selfHosted : 'unknown';
}

export function setInstallStage(nextStage: InstallStage): void {
  stage = nextStage;
}

export function setResolutionSource(source: ResolutionSource): void {
  telemetry.resolutionSource = source;
}

export function markToolCacheHit(): void {
  telemetry.toolCacheHit = true;
}

// Reflects the most recent request, so a token rejected with 401 and retried anonymously reports false.
export function setGitHubApiAuthenticated(authenticated: boolean): void {
  telemetry.githubApiAuthenticated = authenticated;
}

export function recordGitHubApiResponse(statusCode: number, rateLimited: boolean): void {
  telemetry.githubApiCalls++;
  telemetry.githubApiLastStatus = statusCode;
  telemetry.rateLimited = telemetry.rateLimited || rateLimited;
}

export function recordRateLimitWait(waitMs: number): void {
  telemetry.rateLimitRetries++;
  telemetry.rateLimitWaitMs += Math.round(waitMs);
}

export function publishInstallTelemetry(succeeded: boolean): void {
  telemetry.outcome = succeeded ? 'succeeded' : 'failed';
  telemetry.failureStage = succeeded ? '' : stage;
  telemetry.durationMs = Math.max(0, Date.now() - startedAtMs);

  try {
    console.log('##vso[telemetry.publish area=TaskEndpointId;feature=KubeloginInstaller]' + JSON.stringify(telemetry));
  } catch (error) {
    taskLib.debug(`Unable to publish kubelogin installation telemetry: ${error}`);
  }
}

function readTaskVersion(): string {
  try {
    const version = require('./task.json').version;
    return `${version.Major}.${version.Minor}.${version.Patch}`;
  } catch (error) {
    return 'unknown';
  }
}
