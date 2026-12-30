'use strict';

import * as tl from 'azure-pipelines-task-lib/task';
import * as  path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as yaml from 'js-yaml';
import * as  helmutility from 'azure-pipelines-tasks-kubernetes-common/helmutility';
import { v4 as uuidV4 } from 'uuid';
import { IExecOptions } from 'azure-pipelines-task-lib/toolrunner';
import { getNonSecretVariable } from 'azure-pipelines-tasks-secret-variable-guard/secretVariableGuard';

import { getTempDirectory } from '../utils/FileHelper';
import { Helm, NameValuePair } from 'azure-pipelines-tasks-kubernetes-common/helm-object-model';
import * as TaskParameters from '../models/TaskInputParameters';
import { KomposeInstaller } from '../utils/installers';
import * as utils from '../utils/utilities';
import * as DeploymentHelper from '../utils/DeploymentHelper';
import * as TaskInputParameters from '../models/TaskInputParameters';

const komposeBakeDisableLogSanitizationFeature = 'KubernetesManifestKomposeBakeDisableLogSanitization';

abstract class RenderEngine {
    public bake: () => Promise<any>;
    protected getTemplatePath = () => {
        return path.join(getTempDirectory(), 'baked-template-' + uuidV4() + '.yaml');
    }
    protected updateImages(filePath: string) {
        if (TaskInputParameters.containers.length > 0 && fs.existsSync(filePath)) {
            const updatedFilesPaths: string[] = DeploymentHelper.updateResourceObjects([filePath], [], TaskInputParameters.containers);
            let fileContents: string[] = [];
            updatedFilesPaths.forEach((path) => {
                const content = yaml.safeDump(JSON.parse(fs.readFileSync(path).toString()));
                fileContents.push(content);
            });
            fs.writeFileSync(filePath, fileContents.join("\n---\n"));
        }
    }
}

class HelmRenderEngine extends RenderEngine {
    public bake = async (): Promise<any> => {
        // Helm latest releases require restricted permissions on Kubeconfig
        const kubeconfigPath = getNonSecretVariable('KUBECONFIG', 'Kubernetes.DisableSecretKubeConfigCheck', 'SecretKubeConfigVariableIgnored').value;
        if (kubeconfigPath)
            fs.chmodSync(kubeconfigPath, '600');
        const helmPath = await helmutility.getHelm();
        const helmCommand = new Helm(helmPath, TaskParameters.namespace);
        const helmReleaseName = utils.validateReleaseName(tl.getInput('releaseName', false));
        const result = helmCommand.template(helmReleaseName, tl.getPathInput('helmChart', true), tl.getDelimitedInput('overrideFiles', '\n'), this.getOverrideValues());
        if (result.stderr) {
            tl.setResult(tl.TaskResult.Failed, result.stderr);
            return;
        }
        const pathToBakedManifest = this.getTemplatePath();
        fs.writeFileSync(pathToBakedManifest, result.stdout);
        this.updateImages(pathToBakedManifest);
        tl.debug('Helm rendering completed; generated manifest file written.');
        tl.setVariable('manifestsBundle', pathToBakedManifest);
    }

    private getOverrideValues() {
        const overridesInput = tl.getDelimitedInput('overrides', '\n');
        const overrideValues = [];
        overridesInput.forEach(arg => {
            const overrideInput = arg.split(':');
            const overrideName = utils.escapeHelmSetToken(overrideInput[0]);
            const overrideValue = utils.escapeHelmSetToken(overrideInput.slice(1).join(':'), true);
            overrideValues.push({
                name: overrideName,
                value: overrideValue
            } as NameValuePair);
        });

        return overrideValues;
    }
}

class KomposeRenderEngine extends RenderEngine {
    public bake = async (): Promise<any> => {
        if (!tl.filePathSupplied('dockerComposeFile')) {
            throw new Error(tl.loc('DockerComposeFilePathNotSupplied'));
        }

        const dockerComposeFilePath = tl.getPathInput('dockerComposeFile', true, true);
        const installer = new KomposeInstaller();
        let path = installer.checkIfExists();
        if (!path) {
            path = await installer.install();
        }
        const tool = tl.tool(path);
        const pathToBakedManifest = this.getTemplatePath();
        const komposeArgs = ['convert', '-f', dockerComposeFilePath, '-o', pathToBakedManifest];
        tool.arg(komposeArgs);

        const disableLogSanitization = tl.getPipelineFeature(komposeBakeDisableLogSanitizationFeature);
        let result;
        if (disableLogSanitization) {
            result = tool.execSync();
        } else {
            tl.writeExternalOutput(`[command] ${path} ${komposeArgs.join(' ')}` + os.EOL, { source: 'repository' });
            result = tool.execSync({ silent: true } as IExecOptions);
        }

        if (result.code !== 0 || result.error) {
            throw result.error;
        }
        tl.debug(result.stdout);
        this.updateImages(pathToBakedManifest);
        tl.setVariable('manifestsBundle', pathToBakedManifest);
    }
}

class KustomizeRenderEngine extends RenderEngine {
    public bake = async () => {
        const kubectlPath = await utils.getKubectl();
        this.validateKustomize(kubectlPath);
        const command = tl.tool(kubectlPath);
        const kustomizationPath = tl.getPathInput('kustomizationPath');
        tl.writeExternalOutput(`[command] ${kubectlPath} kustomize ${kustomizationPath}` + os.EOL, { source: 'repository' });
        command.arg(['kustomize', kustomizationPath]);

        const result = command.execSync({ silent: true } as IExecOptions);
        if (result.stderr) {
            tl.setResult(tl.TaskResult.Failed, result.stderr);
            return;
        }
        const pathToBakedManifest = this.getTemplatePath();
        fs.writeFileSync(pathToBakedManifest, result.stdout);
        this.updateImages(pathToBakedManifest);
        tl.debug('Kustomize rendering completed; generated manifest file written.');
        tl.setVariable('manifestsBundle', pathToBakedManifest);
    };

    private validateKustomize(kubectlPath: string) {
        const command = tl.tool(kubectlPath);
        command.arg(['version', '--client=true', '-o', 'json']);
        const result = command.execSync();
        if (result.code !== 0) {
            throw result.error;
        }
        const clientVersion = JSON.parse(result.stdout).clientVersion;
        if (clientVersion && parseInt(clientVersion.major) >= 1 && parseInt(clientVersion.minor) >= 14) {
            // Do nothing
        } else {
            throw new Error(tl.loc('KubectlShouldBeUpgraded'));
        }
    }
}

export async function bake(ignoreSslErrors?: boolean) {
    const renderType = tl.getInput('renderType', true);
    let renderEngine: RenderEngine;
    switch (renderType) {
        case 'helm':
        case 'helm2':
            renderEngine = new HelmRenderEngine();
            break;
        case 'kompose':
            renderEngine = new KomposeRenderEngine();
            break;
        case 'kustomize':
            renderEngine = new KustomizeRenderEngine();
            break;
        default:
            throw Error(tl.loc('UnknownRenderType'));
    }
    await renderEngine.bake();
}
