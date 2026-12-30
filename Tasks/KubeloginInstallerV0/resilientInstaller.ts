import * as fs from 'fs';
import * as path from 'path';

import * as taskLib from 'azure-pipelines-task-lib/task';
import * as toolLib from 'azure-pipelines-tool-lib/tool';

import { GitHubApiError, resolveGitHubApiAuth, sendGitHubApiRequest } from './githubApi';
import { markToolCacheHit, setInstallStage, setResolutionSource } from './telemetry';
import { KubeloginRelease, Platform, isLatestVersion, resolvePlatform } from './utils';

export const RESILIENT_LOOKUP_FEATURE = 'KubeloginInstallerResilientReleaseLookup';

const TOOL_NAME = 'Kubelogin';
const RELEASES_URL = 'https://github.com/Azure/kubelogin/releases';
const LATEST_TAG_CACHE_FILE = 'latest-release.json';
const LATEST_TAG_FRESH_MS = 60 * 60 * 1000;
const LATEST_TAG_STALE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
const RELEASE_TAG_PATTERN = /^v\d+\.\d+\.\d+$/;
const INSTALLED_VERSION_PATTERN = /\bv\d+\.\d+\.\d+\b/;

export interface AcquiredKubelogin {
  zipPath: string;
  release: KubeloginRelease;
  // True after a latest-link download; only the installed binary can report its version.
  versionUnknown?: boolean;
}

interface CachedLatestTag {
  tag: string;
  ageMs: number;
}

interface LatestRelease {
  release: KubeloginRelease;
  // False when GitHub's latest-release download link was used, because the exact version is unknown.
  cacheable: boolean;
  fromTagCache: boolean;
}

class ReleaseNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseNotFoundError';
    Object.setPrototypeOf(this, ReleaseNotFoundError.prototype);
  }
}

export async function acquireWithResilientLookup(requestedVersion: string): Promise<AcquiredKubelogin> {
  const platform = resolvePlatform();

  if (!isLatestVersion(requestedVersion)) {
    setResolutionSource('explicitVersion');
    return acquireVersionedRelease(createRelease(normalizeVersion(requestedVersion), platform));
  }

  const latest = await resolveLatestRelease(platform);
  if (!latest.cacheable) {
    return acquireUncachedRelease(latest.release);
  }

  try {
    return await acquireVersionedRelease(latest.release);
  } catch (error) {
    // A remembered tag can outlive its release; recover through the latest link instead of failing.
    if (!latest.fromTagCache || !(error instanceof ReleaseNotFoundError)) {
      throw error;
    }

    clearLatestTagCache();
    return acquireUncachedRelease(useLatestDownloadLink(platform, error.message).release);
  }
}

function normalizeVersion(version: string): string {
  const cleanedVersion = toolLib.cleanVersion(version);
  if (!cleanedVersion) {
    throw new Error(taskLib.loc('Err_NotAValidSemverVersion'));
  }

  return 'v' + cleanedVersion;
}

function getReleaseName(platform: Platform): string {
  return `kubelogin-${platform}.zip`;
}

function createRelease(version: string, platform: Platform, releaseUrl?: string): KubeloginRelease {
  const name = getReleaseName(platform);
  const url = releaseUrl || `${RELEASES_URL}/download/${version}/${name}`;
  return { version, platform, name, releaseUrl: url, checksumUrl: `${url}.sha256` };
}

async function resolveLatestRelease(platform: Platform): Promise<LatestRelease> {
  const cachedTag = readLatestTagCache();
  if (cachedTag && cachedTag.ageMs < LATEST_TAG_FRESH_MS) {
    setResolutionSource('latestTagCache');
    console.log(taskLib.loc('Info_UsingCachedLatestVersion', cachedTag.tag, toMinutes(cachedTag.ageMs)));
    return { release: createRelease(cachedTag.tag, platform), cacheable: true, fromTagCache: true };
  }

  try {
    const response = await sendGitHubApiRequest('/releases/latest', resolveGitHubApiAuth());
    const tag = response.body ? response.body['tag_name'] : undefined;
    if (typeof tag !== 'string' || !RELEASE_TAG_PATTERN.test(tag)) {
      throw new GitHubApiError(taskLib.loc('Err_LatestTagNotFound'), response.statusCode, false);
    }

    // The latest-release response already lists the assets, so no second lookup by tag is needed.
    const name = getReleaseName(platform);
    const assets: any[] = Array.isArray(response.body['assets']) ? response.body['assets'] : [];
    const asset = assets.filter(candidate => candidate && candidate.name === name)[0];

    writeLatestTagCache(tag);
    setResolutionSource('githubApi');
    return { release: createRelease(tag, platform, asset ? asset.browser_download_url : undefined), cacheable: true, fromTagCache: false };
  } catch (error) {
    if (!(error instanceof GitHubApiError)) {
      throw error;
    }

    if (cachedTag && cachedTag.ageMs < LATEST_TAG_STALE_LIMIT_MS) {
      taskLib.warning(taskLib.loc('Warn_UsingStaleLatestVersion', cachedTag.tag, toMinutes(cachedTag.ageMs), error.message));
      setResolutionSource('latestTagCacheStale');
      return { release: createRelease(cachedTag.tag, platform), cacheable: true, fromTagCache: true };
    }

    return useLatestDownloadLink(platform, error.message);
  }
}

function useLatestDownloadLink(platform: Platform, reason: string): LatestRelease {
  taskLib.warning(taskLib.loc('Warn_UsingLatestDownloadLink', reason));
  setResolutionSource('latestDownloadLink');
  const name = getReleaseName(platform);
  const url = `${RELEASES_URL}/latest/download/${name}`;
  return { release: { version: 'latest', platform, name, releaseUrl: url, checksumUrl: `${url}.sha256` }, cacheable: false, fromTagCache: false };
}

async function acquireVersionedRelease(release: KubeloginRelease): Promise<AcquiredKubelogin> {
  logRelease(release);

  const cachedPath = toolLib.findLocalTool(TOOL_NAME, release.version);
  if (cachedPath) {
    markToolCacheHit();
    console.log(taskLib.loc('Info_ResolvedToolFromCache', release.version));
    return { zipPath: path.join(cachedPath, release.name), release };
  }

  const zipPath = await downloadRelease(release);
  console.log(taskLib.loc('Info_CachingTool', release.version));
  await toolLib.cacheFile(zipPath, release.name, TOOL_NAME, release.version);
  return { zipPath, release };
}

async function acquireUncachedRelease(release: KubeloginRelease): Promise<AcquiredKubelogin> {
  logRelease(release);
  return { zipPath: await downloadRelease(release), release, versionUnknown: true };
}

async function downloadRelease(release: KubeloginRelease): Promise<string> {
  setInstallStage('download');
  console.log(taskLib.loc('Info_KubeloginDownloading'));

  try {
    const downloadPath = await toolLib.downloadTool(release.releaseUrl);
    console.log(taskLib.loc('Info_ToolDownloaded', downloadPath));
    return downloadPath;
  } catch (error) {
    if (error && error['httpStatusCode'] === 404) {
      throw new ReleaseNotFoundError(taskLib.loc('Err_VersionNotFound', release.version));
    }

    throw new Error(taskLib.loc('Info_DownloadingFailed', error));
  }
}

function logRelease(release: KubeloginRelease): void {
  console.log(taskLib.loc('Info_KubeloginRelease', release.name));
  console.log(taskLib.loc('Info_KubeloginPlatform', release.platform));
  console.log(taskLib.loc('Info_KubeloginVersion', release.version));
  console.log(taskLib.loc('Info_KubeloginReleaseURL', release.releaseUrl));
}

export function logInstalledVersion(kubeloginPath: string): void {
  try {
    const result = taskLib.tool(kubeloginPath).arg('--version').execSync({ silent: true });
    const version = result.code === 0 ? INSTALLED_VERSION_PATTERN.exec(result.stdout || '') : null;
    if (version) {
      console.log(taskLib.loc('Info_InstalledKubeloginVersion', version[0]));
    } else {
      taskLib.debug(`Unable to read the installed kubelogin version (exit code ${result.code}): ${result.error || result.stderr || result.stdout}`);
    }
  } catch (error) {
    taskLib.debug(`Unable to read the installed kubelogin version: ${error}`);
  }
}

function toMinutes(milliseconds: number): number {
  return Math.round(milliseconds / 60000);
}

function getLatestTagCachePath(): string | undefined {
  const toolsDirectory = taskLib.getVariable('Agent.ToolsDirectory');
  return toolsDirectory ? path.join(toolsDirectory, TOOL_NAME, LATEST_TAG_CACHE_FILE) : undefined;
}

function readLatestTagCache(): CachedLatestTag | undefined {
  const cachePath = getLatestTagCachePath();
  if (!cachePath || !fs.existsSync(cachePath)) {
    return undefined;
  }

  try {
    const entry = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const resolvedAtMs = Date.parse(entry.resolvedAtUtc);
    const ageMs = Date.now() - resolvedAtMs;
    if (typeof entry.tag !== 'string' || !RELEASE_TAG_PATTERN.test(entry.tag) || isNaN(resolvedAtMs) || ageMs < -CLOCK_SKEW_TOLERANCE_MS) {
      taskLib.debug('Ignoring an invalid cached latest kubelogin version.');
      return undefined;
    }

    return { tag: entry.tag, ageMs: Math.max(0, ageMs) };
  } catch (error) {
    taskLib.debug(`Unable to read the cached latest kubelogin version: ${error}`);
    return undefined;
  }
}

function clearLatestTagCache(): void {
  const cachePath = getLatestTagCachePath();
  if (!cachePath) {
    return;
  }

  try {
    fs.rmSync(cachePath, { force: true });
  } catch (error) {
    taskLib.debug(`Unable to clear the cached latest kubelogin version: ${error}`);
  }
}

function writeLatestTagCache(tag: string): void {
  const cachePath = getLatestTagCachePath();
  if (!cachePath) {
    return;
  }

  // Write then rename so concurrent jobs sharing the tool cache never read a partial file.
  const temporaryPath = `${cachePath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(temporaryPath, JSON.stringify({ tag, resolvedAtUtc: new Date(Date.now()).toISOString() }));
    fs.renameSync(temporaryPath, cachePath);
  } catch (error) {
    taskLib.debug(`Unable to cache the latest kubelogin version: ${error}`);
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch (cleanupError) {
      taskLib.debug(`Unable to remove ${temporaryPath}: ${cleanupError}`);
    }
  }
}
