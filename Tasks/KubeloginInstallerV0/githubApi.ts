import * as taskLib from 'azure-pipelines-task-lib/task';

import webClient = require('azure-pipelines-tasks-azure-arm-rest/webClient');

import { recordGitHubApiResponse, recordRateLimitWait, setGitHubApiAuthenticated } from './telemetry';

const packagejson = require('./package.json');

const KUBELOGIN_API_URL = 'https://api.github.com/repos/Azure/kubelogin';
const USER_AGENT = 'kubelogin-installer-task-' + packagejson.version;

// Keep the shared client's transient retries short and quiet; callers fall back instead of failing.
const API_REQUEST_OPTIONS = <webClient.WebRequestOptions>{ retryCount: 2, suppressErrorIssue: true };

// Wait only when GitHub says the limit clears soon; a primary limit can take up to an hour to reset.
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_JITTER_SECONDS = 5;

export interface GitHubApiAuth {
  token?: string;
}

export interface RateLimitInfo {
  isRateLimited: boolean;
  waitSeconds?: number;
  resetAt?: Date;
}

export class GitHubApiError extends Error {
  constructor(message: string, public readonly statusCode: number, public readonly rateLimited: boolean) {
    super(message);
    this.name = 'GitHubApiError';
    Object.setPrototypeOf(this, GitHubApiError.prototype);
  }
}

function getHeader(headers: any, name: string): string | undefined {
  const value = headers ? headers[name] : undefined;
  return Array.isArray(value) ? value[0] : value;
}

export function getRateLimitInfo(response: webClient.WebResponse): RateLimitInfo {
  if (response.statusCode !== 403 && response.statusCode !== 429) {
    return { isRateLimited: false };
  }

  const remaining = getHeader(response.headers, 'x-ratelimit-remaining');
  const retryAfter = Number(getHeader(response.headers, 'retry-after'));
  const reset = Number(getHeader(response.headers, 'x-ratelimit-reset'));
  const message: string = response.body && typeof response.body.message === 'string' ? response.body.message : '';
  const exhausted = remaining !== undefined && Number(remaining) <= 0;
  const isRateLimited = response.statusCode === 429 || exhausted || !isNaN(retryAfter) || /rate limit/i.test(message);

  if (!isRateLimited) {
    return { isRateLimited: false };
  }

  const nowMs = Date.now();
  if (!isNaN(retryAfter) && retryAfter >= 0) {
    return { isRateLimited, waitSeconds: retryAfter, resetAt: new Date(nowMs + retryAfter * 1000) };
  }

  // x-ratelimit-reset only says when an exhausted primary limit clears; a secondary limit gives no safe wait.
  if (exhausted && !isNaN(reset) && reset > 0) {
    return { isRateLimited, waitSeconds: Math.max(0, reset - nowMs / 1000), resetAt: new Date(reset * 1000) };
  }

  return { isRateLimited };
}

// A supplied connection authenticates lookups; configuration problems fall back to anonymous requests.
export function resolveGitHubApiAuth(): GitHubApiAuth {
  const connection = taskLib.getInput('gitHubConnection', false);
  if (!connection) {
    if (taskLib.getBoolFeatureFlag('USE_AUTHORIZATION_FOR_API_CALL')) {
      taskLib.warning(taskLib.loc('Warn_GitHubConnectionMissing'));
    }
    return {};
  }

  let authorization: taskLib.EndpointAuthorization | undefined;
  try {
    authorization = taskLib.getEndpointAuthorization(connection, true);
  } catch (error) {
    taskLib.debug(`Unable to read the GitHub connection: ${error}`);
  }

  // PersonalAccessToken connections store 'accessToken'; OAuth and Token connections store 'AccessToken'.
  const parameters = authorization && authorization.parameters ? authorization.parameters : {};
  const tokenKey = Object.keys(parameters).filter(key => key.toLowerCase() === 'accesstoken')[0];
  const token = tokenKey ? parameters[tokenKey] : undefined;
  if (!token) {
    taskLib.warning(taskLib.loc('Warn_GitHubConnectionUnusable', authorization && authorization.scheme ? authorization.scheme : 'unknown'));
    return {};
  }

  return { token };
}

export async function sendGitHubApiRequest(apiPath: string, auth: GitHubApiAuth): Promise<webClient.WebResponse> {
  let retries = 0;

  while (true) {
    const request = new webClient.WebRequest();
    request.uri = KUBELOGIN_API_URL + apiPath;
    request.method = 'GET';
    request.headers = { 'User-Agent': USER_AGENT, 'Accept': 'application/vnd.github+json' };
    if (auth.token) {
      request.headers['Authorization'] = 'token ' + auth.token;
    }
    setGitHubApiAuthenticated(!!auth.token);

    let response: webClient.WebResponse;
    try {
      response = await webClient.sendRequest(request, API_REQUEST_OPTIONS);
    } catch (error) {
      recordGitHubApiResponse(0, false);
      throw new GitHubApiError(taskLib.loc('Err_GitHubApiUnreachable', error && error.message ? error.message : error), 0, false);
    }

    const rateLimit = getRateLimitInfo(response);
    recordGitHubApiResponse(response.statusCode, rateLimit.isRateLimited);

    if (response.statusCode < 400) {
      return response;
    }

    if (response.statusCode === 401 && auth.token) {
      taskLib.warning(taskLib.loc('Warn_GitHubTokenRejected'));
      auth.token = undefined;
      continue;
    }

    if (rateLimit.isRateLimited) {
      if (retries < MAX_RATE_LIMIT_RETRIES && rateLimit.waitSeconds !== undefined && rateLimit.waitSeconds <= MAX_RATE_LIMIT_WAIT_SECONDS) {
        retries++;
        // Jitter keeps agents behind the same address from retrying in lockstep.
        const delaySeconds = Math.max(1, Math.ceil(rateLimit.waitSeconds)) + Math.random() * MAX_JITTER_SECONDS;
        console.log(taskLib.loc('Info_GitHubRateLimitWaiting', Math.ceil(delaySeconds), retries, MAX_RATE_LIMIT_RETRIES));
        recordRateLimitWait(delaySeconds * 1000);
        await webClient.sleepFor(delaySeconds);
        continue;
      }

      const message = rateLimit.resetAt
        ? taskLib.loc('Err_GitHubApiRateLimited', response.statusCode, rateLimit.resetAt.toISOString())
        : taskLib.loc('Err_GitHubApiRateLimitedNoReset', response.statusCode);
      throw new GitHubApiError(message, response.statusCode, true);
    }

    taskLib.debug(`GitHub API request ${apiPath} failed: ${response.statusCode} ${response.statusMessage}`);
    throw new GitHubApiError(taskLib.loc('Err_GitHubApiRequestFailed', response.statusCode), response.statusCode, false);
  }
}
