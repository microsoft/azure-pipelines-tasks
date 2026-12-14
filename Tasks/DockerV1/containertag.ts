"use strict";

import { filterExternalOutput } from "azure-pipelines-task-lib/externaloutput";
import * as tl from "azure-pipelines-task-lib/task";
import ContainerConnection from "azure-pipelines-tasks-docker-common/containerconnection";
import * as utils from "./utils";
import * as Q from 'q';
import { createSanitizedExecOptions } from "azure-pipelines-tasks-docker-common/dockercommandutils";

const useDockerSkipRedundantTagFeature = "UseDockerSkipRedundantTag";
const sanitizeDockerTagLogOutputFeature = "DockerTagSanitizeLogOutput";

function dockerTag(connection: ContainerConnection, sourceImage: string, targetImage: string, qualifyImageName: boolean, qualifySourceImageName: boolean, shouldSkipRedundantTag: boolean, shouldSanitizeLogOutput: boolean): Q.Promise<void> {
    let command = connection.createCommand();
    command.arg("tag");
    if (qualifyImageName) {
        targetImage = connection.getQualifiedImageNameIfRequired(targetImage);
    }
    if (qualifySourceImageName) {
        sourceImage = connection.getQualifiedImageNameIfRequired(sourceImage);
    }

    // Skip only when the feature flag is enabled and source/target are identical.
    if (shouldSkipRedundantTag && sourceImage === targetImage) {
        if (!shouldSanitizeLogOutput) {
            console.log(`Skipping tag because ${useDockerSkipRedundantTagFeature} is enabled and source/target are identical: ${sourceImage}`);
            return Q.resolve();
        }

        const safeImageName = filterExternalOutput(sourceImage, {
            source: "repository",
            enableVsoCommands: true,
            vsoCommandMode: "blockOnly"
        }).toString("utf8");
        console.log(`Skipping tag because ${useDockerSkipRedundantTagFeature} is enabled and source/target are identical: ${safeImageName}`);
        return Q.resolve();
    }

    command.arg(sourceImage);
    command.arg(targetImage);

    tl.debug(`Tagging image ${sourceImage} with ${targetImage}.`);
    return connection.execCommand(command, createSanitizedExecOptions());
}

export function run(connection: ContainerConnection): Q.Promise<void> {
    let imageNames;
    let useMultiImageMode = tl.getBoolInput("tagMultipleImages");
    if (useMultiImageMode) {
        imageNames = utils.getImageNames();
    } else {
        imageNames = [utils.getImageName()];
    }
    var qualifyImageName = tl.getBoolInput("qualifyImageName");
    const qualifySourceImageName = tl.getBoolInput("qualifySourceImageName");
    const shouldSkipRedundantTag = tl.getPipelineFeature(useDockerSkipRedundantTagFeature);
    const shouldSanitizeLogOutput = tl.getPipelineFeature(sanitizeDockerTagLogOutputFeature);
    let additionalImageTags = tl.getDelimitedInput("arguments", "\n");
    let imageMappings = utils.getImageMappings(connection, imageNames, additionalImageTags);

    let firstMapping = imageMappings.shift();
    let promise = dockerTag(connection, firstMapping.sourceImageName, firstMapping.targetImageName, qualifyImageName, qualifySourceImageName, shouldSkipRedundantTag, shouldSanitizeLogOutput);
    imageMappings.forEach(mapping => {
        promise = promise.then(() => dockerTag(connection, mapping.sourceImageName, mapping.targetImageName, qualifyImageName, qualifySourceImageName, shouldSkipRedundantTag, shouldSanitizeLogOutput));
    });

    return promise;
}