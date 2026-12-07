"use strict";

import * as fs from 'fs';
import tl = require('azure-pipelines-task-lib/task');
import path = require('path');

import ClusterConnection from "./clusterconnection";
import * as kubectl from "./kubernetescommand";
import * as kubectlConfigMap from "./kubernetesconfigmap";
import * as kubectlSecret from "./kubernetessecret";

import ACRAuthenticationTokenProvider from "azure-pipelines-tasks-docker-common/registryauthenticationprovider/acrauthenticationtokenprovider"
import RegistryAuthenticationToken from "azure-pipelines-tasks-docker-common/registryauthenticationprovider/registryauthenticationtoken"
import { getDockerRegistryEndpointAuthenticationToken } from "azure-pipelines-tasks-docker-common/registryauthenticationprovider/registryauthenticationtoken";

tl.setResourcePath(path.join(__dirname, '..' , 'task.json'));
// Change to any specified working directory
tl.cd(tl.getInput("cwd"));

// get the registry server authentication provider 
var registryType = tl.getInput("containerRegistryType", true);
const environmentVariableMaximumSize = 32766;
// open kubectl connection and run the command
var connection = new ClusterConnection();
const taskVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'task.json'), 'utf8')).version;
tl.debug(connection.externalOutputFilteringEnabled ? 'Kubectl external-output filtering is enabled.' : 'Kubectl external-output filtering is disabled.');
console.log("##vso[telemetry.publish area=%s;feature=%s]%s",
    "TaskEndpointId",
    "KubernetesV0ExternalOutputFiltering",
    JSON.stringify({
        taskVersion: `${taskVersion.Major}.${taskVersion.Minor}.${taskVersion.Patch}`,
        nodeVersion: process.version,
        protectionMode: connection.externalOutputFilteringEnabled ? 'filtered' : 'legacy',
        optOut: !connection.externalOutputFilteringEnabled,
        jobId: tl.getVariable('SYSTEM_JOBID'),
        taskInstanceId: tl.getVariable('SYSTEM_TASKINSTANCEID')
    }));
try
{
    connection.open(tl.getInput("kubernetesServiceEndpoint")).then(  
        () => { return run(connection) }
    ).then(
       () =>  {
           tl.setResult(tl.TaskResult.Succeeded, "");
           connection.close();
       }
    ).catch((error) => {
       tl.setResult(tl.TaskResult.Failed, error.message)
       connection.close();
    });
}
catch (error)
{
    tl.setResult(tl.TaskResult.Failed, error.message);
}

async function run(clusterConnection: ClusterConnection)
{
    let registryAuthenticationToken: RegistryAuthenticationToken;
    if ( registryType === 'Azure Container Registry'){
        registryAuthenticationToken = new ACRAuthenticationTokenProvider(tl.getInput("azureSubscriptionEndpoint"), tl.getInput("azureContainerRegistry")).getAuthenticationToken();
    } else {
        registryAuthenticationToken = await getDockerRegistryEndpointAuthenticationToken(tl.getInput("dockerRegistryEndpoint"));
    }
    var secretName = tl.getInput("secretName", false);
    var configMapName = tl.getInput("configMapName", false);
    var command = tl.getInput("command", false);

    if(secretName) {
        await kubectlSecret.run(clusterConnection, registryAuthenticationToken, secretName);
    }

    if(configMapName) {
        await kubectlConfigMap.run(clusterConnection, configMapName);
    }

    if (command) {
        await executeKubectlCommand(clusterConnection, command);
    }
}

// execute kubectl command
function executeKubectlCommand(clusterConnection: ClusterConnection, command: string) : any {
    var result = "";
    var outputVariableName =  tl.getInput("kubectlOutput", false);  
    var telemetry = {
        registryType: registryType,
        command: command,
        jobId: tl.getVariable('SYSTEM_JOBID')
    };

    console.log("##vso[telemetry.publish area=%s;feature=%s]%s",
        "TaskEndpointId",
        "KubernetesV0",
        JSON.stringify(telemetry));
    return kubectl.run(clusterConnection, command, (data) => result += data)
    .fin(function cleanup() {
        if(outputVariableName) {
            var commandOutputLength = result.length;
            if (commandOutputLength > environmentVariableMaximumSize) {
                tl.warning(tl.loc('OutputVariableDataSizeExceeded', commandOutputLength, environmentVariableMaximumSize));
            } else {
                tl.setVariable(outputVariableName, result);
            }
        }
    });
}