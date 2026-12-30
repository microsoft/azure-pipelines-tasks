'use strict';

import * as taskLib from 'azure-pipelines-task-lib/task';
import * as toolLib from 'azure-pipelines-tool-lib/tool';
import * as path from 'path';

import { isLatestVersion, getLatestVersionTag, getKubeloginRelease, downloadKubeloginRelease, unzipRelease, getKubeloginPath, KubeloginRelease } from './utils';
import { AcquiredKubelogin, RESILIENT_LOOKUP_FEATURE, acquireWithResilientLookup, logInstalledVersion } from './resilientInstaller';
import { markToolCacheHit, publishInstallTelemetry, setInstallStage, setResolutionSource, startInstallTelemetry } from './telemetry';

const TOOL_NAME: string = 'Kubelogin';
taskLib.setResourcePath(path.join(__dirname, 'task.json'));

async function acquireWithLegacyLookup(kubeloginVersion: string): Promise<AcquiredKubelogin> {
  const isLatest: boolean = isLatestVersion(kubeloginVersion);
  if (isLatest) {
    kubeloginVersion = await getLatestVersionTag();
  }

  const kubeloginRelease: KubeloginRelease = await getKubeloginRelease(kubeloginVersion);
  setResolutionSource('githubApi');

  console.log(taskLib.loc('Info_KubeloginRelease', kubeloginRelease.name));
  console.log(taskLib.loc('Info_KubeloginPlatform', kubeloginRelease.platform));
  console.log(taskLib.loc('Info_KubeloginVersion', kubeloginRelease.version));
  console.log(taskLib.loc('Info_KubeloginReleaseURL', kubeloginRelease.releaseUrl));

  taskLib.debug('Trying to get tool from local cache first');
  let toolPath: string = toolLib.findLocalTool(TOOL_NAME, kubeloginRelease.version);

  if (toolPath) {
    markToolCacheHit();
    toolPath = path.join(toolPath, kubeloginRelease.name);
    console.log(taskLib.loc('Info_ResolvedToolFromCache', kubeloginRelease.version));
  } else {
    setInstallStage('download');
    console.log(taskLib.loc('Info_KubeloginDownloading'));
    toolPath = await downloadKubeloginRelease(kubeloginRelease);
    console.log(taskLib.loc('Info_CachingTool', kubeloginRelease.version));
    toolLib.cacheFile(toolPath, kubeloginRelease.name, TOOL_NAME, kubeloginRelease.version);
  }

  return { zipPath: toolPath, release: kubeloginRelease };
}

async function run(resilientLookup: boolean) {
  const kubeloginVersion: string = taskLib.getInput('kubeloginVersion') || '';
  const acquired: AcquiredKubelogin = resilientLookup
    ? await acquireWithResilientLookup(kubeloginVersion)
    : await acquireWithLegacyLookup(kubeloginVersion);

  setInstallStage('extraction');
  const unzipPath: string = await unzipRelease(acquired.zipPath);

  const fileName: string = acquired.release.platform == 'win-amd64' ? 'kubelogin.exe' : 'kubelogin';
  const filePath: string = getKubeloginPath(unzipPath, fileName);
  if (filePath == undefined) {
    console.log(taskLib.loc('Err_VersionNotFound', acquired.release.version));
    taskLib.error('kubelogin was not found.');
    return;
  }

  if (acquired.versionUnknown) {
    logInstalledVersion(filePath);
  }

  toolLib.prependPath(path.dirname(filePath));
}

async function verifyKubelogin() {
  console.log(taskLib.loc('Info_VerifyKubeloginInstallation'));
  const kubectlToolPath: string = taskLib.which('kubelogin', true);
  const kubectlTool = taskLib.tool(kubectlToolPath);
  kubectlTool.arg('--help');
  return kubectlTool.exec();
}

const resilientLookup: boolean = taskLib.getPipelineFeature(RESILIENT_LOOKUP_FEATURE);
startInstallTelemetry(resilientLookup, isLatestVersion(taskLib.getInput('kubeloginVersion') || ''));

run(resilientLookup)
  .then(() => {
    setInstallStage('verification');
    return verifyKubelogin();
  })
  .then(() => {
    publishInstallTelemetry(true);
    taskLib.setResult(taskLib.TaskResult.Succeeded, taskLib.loc('SucceedMsg'));
  })
  .catch(error => {
    publishInstallTelemetry(false);
    taskLib.setResult(taskLib.TaskResult.Failed, !!error.message ? error.message : error);
  });
