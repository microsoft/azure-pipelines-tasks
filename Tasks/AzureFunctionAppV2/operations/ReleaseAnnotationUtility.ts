import tl = require('azure-pipelines-task-lib/task');
import { AzureAppService } from 'azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service';
import { AzureApplicationInsights, ApplicationInsightsResources} from 'azure-pipelines-tasks-azure-arm-rest/azure-arm-appinsights';
import { AzureEndpoint } from 'azure-pipelines-tasks-azure-arm-rest/azureModels';
import { sanitizeAzureResourceNameForLog } from './sanitize';

import { v4 as uuidV4 } from 'uuid';

export async function addReleaseAnnotation(endpoint: AzureEndpoint, azureAppService: AzureAppService, isDeploymentSuccess: boolean): Promise<void> {
    try {
        var appSettings = await azureAppService.getApplicationSettings();
        var instrumentationKey = getInstrumentationKey(appSettings);
        if(instrumentationKey) {
            let appinsightsResources: ApplicationInsightsResources = new ApplicationInsightsResources(endpoint);
            var appInsightsResources = await appinsightsResources.list(null, [`$filter=InstrumentationKey eq '${instrumentationKey}'`]);
            if(appInsightsResources.length > 0) {
                var appInsights: AzureApplicationInsights = new AzureApplicationInsights(endpoint, appInsightsResources[0].id.split('/')[4], appInsightsResources[0].name);
                var releaseAnnotationData = getReleaseAnnotation(isDeploymentSuccess);
                await appInsights.addReleaseAnnotation(releaseAnnotationData);
                // appInsightsResources[0].name is an ARM resource name returned by Azure - untrusted, since
                // anyone with Microsoft.Insights/components/write RBAC on a resource group can set it to an
                // arbitrary string, including a "##vso[...]" logging-command marker.
                console.log(tl.loc("SuccessfullyAddedReleaseAnnotation", sanitizeAzureResourceNameForLog(appInsightsResources[0].name)));
            }
            else {
                tl.debug(`Unable to find Application Insights resource with Instrumentation key ${instrumentationKey}. Skipping adding release annotation.`);
            }
        }
        else {
            tl.debug(`Application Insights is not configured for the App Service. Skipping adding release annotation.`);
        }
    }
    catch(error) {
        // The error message from azure-arm-appinsights embeds the same untrusted App Insights resource name.
        console.log(sanitizeAzureResourceNameForLog(tl.loc("FailedAddingReleaseAnnotation", error)));
    }
}

function getReleaseAnnotation(isDeploymentSuccess: boolean): {[key: string]: any} {
    let annotationName = "Release Annotation";
    let releaseUri = tl.getVariable("Release.ReleaseUri");
    let buildUri = tl.getVariable("Build.BuildUri");

    if (!!releaseUri) {
        annotationName = `${tl.getVariable("Release.DefinitionName")} - ${tl.getVariable("Release.ReleaseName")}`;
    }
    else if (!!buildUri) {
        annotationName = `${tl.getVariable("Build.DefinitionName")} - ${tl.getVariable("Build.BuildNumber")}`;
    }

    let releaseAnnotationProperties = {
        "Label": isDeploymentSuccess ? "Success" : "Error", // Label decides the icon for release annotation
        "Deployment Uri": getDeploymentUri(),
        "BuildNumber": getPipelineVariable("Build.BuildNumber"),
        "BuildRepositoryName": getPipelineVariable("Build.Repository.Name"),
        "BuildRepositoryProvider": getPipelineVariable("Build.Repository.Provider"),
        "SourceBranch": getPipelineVariable("Build.SourceBranch"),
        "ReleaseId": getPipelineVariable("Release.ReleaseId"),
        "ReleaseDescription": getPipelineVariable("Release.ReleaseDescription"),
        "ReleaseDefinitionName": getPipelineVariable("Release.DefinitionName"),
        "ReleaseEnvironmentName": getPipelineVariable("Release.EnvironmentName"),
        "ReleaseRequestedFor": getPipelineVariable("Release.RequestedForId") || getPipelineVariable("Release.RequestedFor")
    };

    let releaseAnnotation = {
        "AnnotationName": annotationName,
        "Category": "Deployment",
        "EventTime": new Date(),
        "Id": uuidV4(),
        "Properties": JSON.stringify(releaseAnnotationProperties)
    };

    return releaseAnnotation;
}

function getDeploymentUri(): string {
    let buildUri = tl.getVariable("Build.BuildUri");
    let releaseWebUrl = tl.getVariable("Release.ReleaseWebUrl");
    let collectionUrl = tl.getVariable('System.TeamFoundationCollectionUri');
    let teamProject = tl.getVariable('System.TeamProjectId');
    let buildId = tl.getVariable('build.buildId');

    if (!!releaseWebUrl) {
        return releaseWebUrl;
    }

    if (!!buildUri) {
        return `${collectionUrl}${teamProject}/_build?buildId=${buildId}&_a=summary`;
    }

    return "";
}

function getPipelineVariable(variableName: string): string | undefined {
    let variable = tl.getVariable(variableName);
    //we dont want to set a variable to be empty string
    return !!variable ? variable : undefined;
}


function getInstrumentationKey(appSettings: any): string | undefined {
    let connectionString = appSettings?.properties?.APPLICATIONINSIGHTS_CONNECTION_STRING;
    if (connectionString){
        const FIELDS_SEPARATOR = ";";
        const FIELD_KEY_VALUE_SEPARATOR = "=";

        const kvPairs = connectionString.split(FIELDS_SEPARATOR);
        for (const kvPair of kvPairs) {
            const pair = kvPair.split(FIELD_KEY_VALUE_SEPARATOR);
            if (pair.length === 2 && pair[0].trim().toLowerCase() === "instrumentationkey") {
                return pair[1].trim();
            }
        }
    }
    return appSettings?.properties?.APPINSIGHTS_INSTRUMENTATIONKEY;
}