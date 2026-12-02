import util = require("util");
import path = require("path");
import tl = require("azure-pipelines-task-lib/task");
import fs = require("fs");

import armDeployTaskParameters = require("../models/TaskParameters");
import { PowerShellParameters, NameValuePair } from "./ParameterParser";
import fileEncoding = require('./FileEncoding');
import { TemplateObject, ParameterValue } from "../models/Types";
import httpInterfaces = require("typed-rest-client/Interfaces");
import { DeploymentParameters } from "./DeploymentParameters";
import { IExecSyncOptions, IExecSyncResult } from 'azure-pipelines-task-lib/toolrunner';
import { setAzureCloudBasedOnServiceEndpoint, loginAzureRM } from 'azure-pipelines-tasks-azure-arm-rest/azCliUtility';
import { v4 as uuidv4 } from "uuid";
import { sanitizeForLoggingCommand } from "./sanitize";
import { isAtLeastVersion } from "./agentCompatibility";

var hm = require("typed-rest-client/HttpClient");
const taskVersion = require("../task.json").version;

let proxyUrl: string = tl.getVariable("agent.proxyurl");
var requestOptions: httpInterfaces.IRequestOptions = proxyUrl ? {
    proxy: {
        proxyUrl: proxyUrl,
        proxyUsername: tl.getVariable("agent.proxyusername"),
        proxyPassword: tl.getVariable("agent.proxypassword"),
        proxyBypassHosts: tl.getVariable("agent.proxybypasslist") ? JSON.parse(tl.getVariable("agent.proxybypasslist")) : null
    }
} : {};

let ignoreSslErrors: string = tl.getVariable("VSTS_ARM_REST_IGNORE_SSL_ERRORS");
requestOptions.ignoreSslError = ignoreSslErrors && ignoreSslErrors.toLowerCase() == "true";

let httpClient = new hm.HttpClient(tl.getVariable("AZURE_HTTP_USER_AGENT"), null, requestOptions);

function formatNumber(num: number): string {
    return ("0" + num).slice(-2);
}

class Utils {
    public static cleanupFileList = []
    public static readonly bicepKillSwitchFeature = "DisableBicepForArmTemplateDeployment";

    private static readonly bicepSafetyTelemetryArea = "TaskDeploymentMethod";
    private static readonly bicepSafetyTelemetryFeature = "AzureResourceManagerTemplateDeploymentBicepOutputSafety";

    public static isNonEmpty(str: string): boolean {
        return (!!str && !!str.trim());
    }

    private static sanitize(value: any): string {
        return sanitizeForLoggingCommand(this.getError(value)) || "";
    }

    private static externalExecOptions(): IExecSyncOptions {
        return {
            silent: true,
            externalOutput: {
                source: "childProcess",
                enableVsoCommands: false
            }
        };
    }

    private static writeSanitizedExternalOutput(value: string, destination: "stdout" | "stderr"): boolean {
        if (!value) {
            return false;
        }

        let changed = false;
        const lines = value.split(/\r\n|\n|\r/);
        for (let index = 0; index < lines.length; index++) {
            if (index === lines.length - 1 && lines[index] === "") {
                continue;
            }
            const sanitized = sanitizeForLoggingCommand(lines[index]) || "";
            changed = changed || sanitized !== lines[index];
            if (destination === "stderr") {
                console.error(sanitized);
            } else {
                console.log(sanitized);
            }
        }
        return changed;
    }

    private static publishBicepSafetyTelemetry(
        decision: "encoded" | "blocked",
        reasonCode: string,
        inputFields: string[],
        operationResult: string,
        inspectionComplete: boolean): void {
        if (!isAtLeastVersion(tl.getVariable("Agent.Version"), "2.120.0")) {
            return;
        }
        const summary = {
            version: taskVersion,
            hostType: tl.getVariable("System.HostType") || null,
            jobid: tl.getVariable("System.JobId") || null,
            taskInstanceId: tl.getVariable("System.TaskInstanceId") || null,
            decision: decision,
            reasonCode: reasonCode,
            inputFields: inputFields,
            operationResult: operationResult,
            inspectionComplete: inspectionComplete
        };
        try {
            tl.command("telemetry.publish", {
                area: this.bicepSafetyTelemetryArea,
                feature: this.bicepSafetyTelemetryFeature
            }, JSON.stringify(summary));
        } catch {
            tl.debug("Bicep output-safety telemetry publication failed.");
        }
    }

    private static getBicepInputFields(taskParameters: armDeployTaskParameters.TaskParameters): string[] {
        if (taskParameters.templateLocation !== "Linked artifact") {
            return [];
        }
        const fields: string[] = [];
        if (this.isResolvedBicepInput(taskParameters.csmFile)) {
            fields.push("csmFile");
        }
        if (this.isResolvedBicepInput(taskParameters.csmParametersFile)) {
            fields.push("csmParametersFile");
        }
        return fields;
    }

    private static isResolvedBicepInput(value: string): boolean {
        if (!value) {
            return false;
        }
        const isBicepPath = (candidate: string) => /(?:\.bicep|\.bicepparam)$/i.test(candidate);
        if (isBicepPath(value)) {
            return true;
        }

        const matches = tl.findMatch(
            tl.getVariable("System.DefaultWorkingDirectory"),
            this.escapeBlockCharacters(value));
        return matches.some(isBicepPath);
    }

    private static rejectDisabledBicepBuild(inputFields: string[]): void {
        this.publishBicepSafetyTelemetry(
            "blocked",
            "BicepKillSwitch",
            inputFields,
            "not-started",
            true);
        throw new Error(tl.loc("BicepBuildDisabled", this.bicepKillSwitchFeature));
    }

    public static assertBicepBuildAllowed(taskParameters: armDeployTaskParameters.TaskParameters): void {
        if (!tl.getPipelineFeature(this.bicepKillSwitchFeature)) {
            return;
        }
        const inputFields = this.getBicepInputFields(taskParameters);
        if (inputFields.length > 0) {
            this.rejectDisabledBicepBuild(inputFields);
        }
    }

    private static getBicepGeneratedFilePath(filePath: string, extension: string): string {
        const separatorIndex = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
        const directory = separatorIndex >= 0 ? filePath.substring(0, separatorIndex + 1) : "";
        const fileName = filePath.substring(separatorIndex + 1);
        const stem = fileName.substring(0, fileName.length - extension.length - 1);
        const outputStem = extension === "bicepparam" ? stem.split('.')[0] : stem;
        const outputExtension = extension === "bicepparam" ? ".parameters.json" : ".json";
        return directory + outputStem + outputExtension;
    }

    private static getAzureCliBicepInvocation(azureCliPath: string): {
        tool: string;
        prefixArgs: string[];
    } {
        if (process.platform !== "win32") {
            return { tool: azureCliPath, prefixArgs: [] };
        }

        const resolvedAzPath = path.isAbsolute(azureCliPath)
            ? azureCliPath
            : tl.which(azureCliPath, false);
        if (!resolvedAzPath || !/\.(?:cmd|bat)$/i.test(resolvedAzPath)) {
            return { tool: resolvedAzPath || azureCliPath, prefixArgs: [] };
        }

        const pythonPath = path.join(path.dirname(path.dirname(resolvedAzPath)), "python.exe");
        if (!fs.existsSync(pythonPath) || !fs.statSync(pythonPath).isFile()) {
            throw new Error(tl.loc("AzureCliDirectLauncherNotFound"));
        }
        return {
            tool: pythonPath,
            prefixArgs: ["-IBm", "azure.cli"]
        };
    }

    public static getError(error: any): string {
        if (error && error.message) {
            return JSON.stringify(error.message);
        }

        if (typeof error === "string") {
            return error;
        }

        return JSON.stringify(error);
    }

    public static buildErrorString(errors: string[]): string {
        let index: number = 1;
        return errors.map(error => !!error ? util.format("%s. %s \n", index++, error) : "").join("");
    }

    public static stripJsonComments(content) {
        if (!content || (content.indexOf("//") < 0 && content.indexOf("/*") < 0)) {
            return content;
        }

        var currentChar;
        var nextChar;
        var insideQuotes = false;
        var contentWithoutComments = '';
        var insideComment = 0;
        var singlelineComment = 1;
        var multilineComment = 2;

        for (var i = 0; i < content.length; i++) {
            currentChar = content[i];
            nextChar = i + 1 < content.length ? content[i + 1] : "";

            if (insideComment) {
                var update = false;
                if (insideComment == singlelineComment && (currentChar + nextChar === '\r\n' || currentChar === '\n')) {
                    i--;
                    insideComment = 0;
                    continue;
                }

                if (insideComment == multilineComment && currentChar + nextChar === '*/') {
                    i++;
                    insideComment = 0;
                    continue;
                }

            } else {
                if (insideQuotes && currentChar == "\\") {
                    contentWithoutComments += currentChar + nextChar;
                    i++; // Skipping checks for next char if escaped
                    continue;
                }
                else {
                    if (currentChar == '"') {
                        insideQuotes = !insideQuotes;
                    }

                    if (!insideQuotes) {
                        if (currentChar + nextChar === '//') {
                            insideComment = singlelineComment;
                            i++;
                        }

                        if (currentChar + nextChar === '/*') {
                            insideComment = multilineComment;
                            i++;
                        }
                    }
                }
            }

            if (!insideComment) {
                contentWithoutComments += content[i];
            }
        }

        return contentWithoutComments;
    }

    public static writeDeploymentErrors(taskParameters: armDeployTaskParameters.TaskParameters, error): void {
        console.log(tl.loc("ErrorsInYourDeployment", this.sanitize(error && error.code)));
        if (error.message) {
            tl.error(this.sanitize(error.message));
            if (error.details) {
                tl.error(tl.loc("Details"));


                for (var i = 0; i < error.details.length; i++) {
                    var errorMessage = null;
                    let policyLink = null;

                    if (error.details[i].code === "RequestDisallowedByPolicy") {
                        policyLink = this.getPolicyHelpLink(taskParameters, error.details[i]);
                        errorMessage = this.getPolicyErrorMessage(error.details[i]);
                    } else {
                        errorMessage = util.format("%s: %s", error.details[i].code, error.details[i].message);
                        if(error.details[i].details) {
                            if(typeof error.details[i].details == 'object') {
                                errorMessage += " " + JSON.stringify(error.details[i].details);
                            } else {
                                errorMessage += " " + String(error.details[i].details);
                            }
                        }
                    }

                    tl.error(this.sanitize(errorMessage));
                    if (policyLink) {
                        tl.error(this.sanitize(util.format(
                            "[%s](%s)",
                            tl.loc("MoreInformationOnAzurePortal"),
                            policyLink)));
                    }
                }


            }
        } else {
            tl.error(this.sanitize(error));
        }
    }

    public static async getDeploymentObjectForPublicURL(taskParameters: armDeployTaskParameters.TaskParameters): Promise<DeploymentParameters> {
        var properties = {};
        properties["templateLink"] = {
            uri: taskParameters.csmFileLink
        };
        var parameters: Map<string, ParameterValue> = {} as Map<string, ParameterValue>;
        var deploymentParameters = new DeploymentParameters(properties);

        if (this.isNonEmpty(taskParameters.csmParametersFileLink)) {
            if (this.isNonEmpty(taskParameters.overrideParameters)) {
                var contents = await this.downloadFile(taskParameters.csmParametersFileLink);
                parameters = JSON.parse(this.stripJsonComments(contents)).parameters;
            }
            else {
                deploymentParameters.properties["parametersLink"] = {
                    uri: taskParameters.csmParametersFileLink
                };
            }
        }

        if (this.isNonEmpty(taskParameters.overrideParameters)) {
            tl.debug("Downloading CSM Template File.. " + sanitizeForLoggingCommand(taskParameters.csmFileLink));
            var templateFile = await this.downloadFile(taskParameters.csmFileLink);
            var template;
            try {
                var template = JSON.parse(this.stripJsonComments(templateFile));
                tl.debug("Loaded CSM File");
            }
            catch (error) {
                throw new Error(tl.loc("TemplateParsingFailed", this.sanitize(error && error.message)));
            }
            parameters = this.updateOverrideParameters(taskParameters, template, parameters);
            parameters = this.sanitizeParameters(parameters);
            deploymentParameters.properties["parameters"] = parameters;
        }

        deploymentParameters.updateCommonProperties(taskParameters.deploymentMode);
        return deploymentParameters;
    }

    public static createDeploymentName(taskParameters: armDeployTaskParameters.TaskParameters): string {
        var name: string;
        if (taskParameters.templateLocation == "Linked artifact") {
            name = tl.findMatch(tl.getVariable("System.DefaultWorkingDirectory"), this.escapeBlockCharacters(taskParameters.csmFile))[0];
        } else {
            name = taskParameters.csmFileLink;
        }
        name = path.basename(name).split(".")[0].replace(/\s/g, "");
        name = name.substr(0, 40);
        var timestamp = new Date(Date.now());
        var uniqueId = uuidv4().substr(0, 4);
        var suffix = util.format("%s%s%s-%s%s%s-%s", timestamp.getFullYear(),
            formatNumber(timestamp.getMonth() + 1),
            formatNumber(timestamp.getDate()),
            formatNumber(timestamp.getHours()),
            formatNumber(timestamp.getMinutes()),
            formatNumber(timestamp.getSeconds()),
            uniqueId);
        var deploymentName = util.format("%s-%s", name, suffix);
        if (deploymentName.match(/^[-\w\._\(\)]+$/) === null) {
            deploymentName = util.format("deployment-%s", suffix);
        }
        return deploymentName;
    }

    public static async getDeploymentDataForLinkedArtifact(taskParameters: armDeployTaskParameters.TaskParameters): Promise<DeploymentParameters> {
        var template: TemplateObject;
        var fileMatches = tl.findMatch(tl.getVariable("System.DefaultWorkingDirectory"), this.escapeBlockCharacters(taskParameters.csmFile));
        if (fileMatches.length > 1) {
            throw new Error(tl.loc("TemplateFilePatternMatchingMoreThanOneFile", this.sanitize(fileMatches)));
        }
        if (fileMatches.length < 1) {
            throw new Error(tl.loc("TemplateFilePatternMatchingNoFile"));
        }
        var csmFilePath = fileMatches[0];
        if (!fs.lstatSync(csmFilePath).isDirectory()) {
            tl.debug("Loading CSM Template File.. " + sanitizeForLoggingCommand(csmFilePath));
            csmFilePath = await this.getFilePathForLinkedArtifact(csmFilePath, taskParameters)
            try {
                template = JSON.parse(this.stripJsonComments(fileEncoding.readFileContentsAsText(csmFilePath)));
            }
            catch (error) {
                throw new Error(tl.loc("TemplateParsingFailed",
                    sanitizeForLoggingCommand(csmFilePath),
                    this.sanitize(error && error.message)));
            }
            tl.debug("Loaded CSM File");
        } else {
            throw new Error(tl.loc("CsmFilePatternMatchesADirectoryInsteadOfAFile", sanitizeForLoggingCommand(csmFilePath)));
        }

        var parameters: Map<string, ParameterValue> = {} as Map<string, ParameterValue>;
        if (this.isNonEmpty(taskParameters.csmParametersFile)) {
            var fileMatches = tl.findMatch(tl.getVariable("System.DefaultWorkingDirectory"), this.escapeBlockCharacters(taskParameters.csmParametersFile));
            if (fileMatches.length > 1) {
                throw new Error(tl.loc("TemplateParameterFilePatternMatchingMoreThanOneFile", this.sanitize(fileMatches)));
            }
            if (fileMatches.length < 1) {
                throw new Error(tl.loc("TemplateParameterFilePatternMatchingNoFile"));
            }
            var csmParametersFilePath = fileMatches[0];
            if (!fs.lstatSync(csmParametersFilePath).isDirectory()) {
                tl.debug("Loading Parameters File.. " + sanitizeForLoggingCommand(csmParametersFilePath));
                csmParametersFilePath = await this.getFilePathForLinkedArtifact(csmParametersFilePath, taskParameters)
                try {
                    var parameterFile = JSON.parse(this.stripJsonComments(fileEncoding.readFileContentsAsText(csmParametersFilePath)));
                    tl.debug("Loaded Parameters File");
                    parameters = parameterFile["parameters"] as Map<string, ParameterValue>;
                } catch (error) {
                    throw new Error(tl.loc("ParametersFileParsingFailed",
                        sanitizeForLoggingCommand(csmParametersFilePath),
                        this.sanitize(error && error.message)));
                }
            } else {
                if (tl.filePathSupplied("csmParametersFile")) {
                    throw new Error(tl.loc(
                        "ParametersPatternMatchesADirectoryInsteadOfAFile",
                        sanitizeForLoggingCommand(csmParametersFilePath)));
                }
            }
        }

        if (this.isNonEmpty(taskParameters.overrideParameters)) {
            parameters = this.updateOverrideParameters(taskParameters, template, parameters);
        }

        parameters = this.sanitizeParameters(parameters);

        var deploymentParameters = new DeploymentParameters({
            template: template,
            parameters: parameters
        });
        deploymentParameters.updateCommonProperties(taskParameters.deploymentMode);
        return deploymentParameters;
    }

    public static deleteGeneratedFiles(): void{
        this.cleanupFileList.forEach(filePath => {
            try{
                fs.unlinkSync(filePath);
            }catch(err){
                console.log(tl.loc("BicepFileCleanupFailed", this.sanitize(err)))
            }
        });
    }

    private static getPolicyHelpLink(taskParameters: armDeployTaskParameters.TaskParameters, errorDetail) {
        var additionalInfo = errorDetail.additionalInfo;
        if (!!additionalInfo) {
            for (var i = 0; i < additionalInfo.length; i++) {
                if (!!additionalInfo[i].info && !!additionalInfo[i].info.policyAssignmentId) {
                    let portalUrl = taskParameters.endpointPortalUrl ? taskParameters.endpointPortalUrl : "https://portal.azure.com";
                    return portalUrl + "#blade/Microsoft_Azure_Policy/EditAssignmentBlade/id/" + encodeURIComponent(additionalInfo[i].info.policyAssignmentId);
                }
            }
        }

        return null;
    }

    private static getPolicyErrorMessage(errorDetail): string {
        var errorMessage = errorDetail.message;

        if (!!errorMessage) {
            errorMessage = errorMessage.split(".")[0] + ".";
        }

        var additionalInfo = errorDetail.additionalInfo;
        if (!!additionalInfo) {
            for (var i = 0; i < additionalInfo.length; i++) {
                if (!!additionalInfo[i].info) {
                    errorMessage = util.format("%s %s %s, %s %s, %s %s.", errorMessage, tl.loc("ErrorType"), additionalInfo[i].type, tl.loc("PolicyDefinitionName"), additionalInfo[i].info.policyDefinitionDisplayName, tl.loc("PolicyAssignmentName"), additionalInfo[i].info.policyAssignmentName);
                }
            }
        }

        return errorMessage;
    }

    private static castToType(value: string, type: string): any {
        switch (type.toLowerCase()) {
            case "int":
            case "object":
            case "secureobject":
            case "array":
            case "bool":
                return JSON.parse(value);
            case "string":
            case "securestring":
                return JSON.parse(`"` + value + `"`); // Adding trailing quotes for JSON parser to detect string
            default:
                // Sending as string
                break;
        }
        return value;
    }

    private static updateOverrideParameters(taskParameters: armDeployTaskParameters.TaskParameters, template: TemplateObject, parameters: Map<string, ParameterValue>): Map<string, ParameterValue> {
        tl.debug("Overriding Parameters..");

        var overrideParameters: NameValuePair[] = PowerShellParameters.parse(taskParameters.overrideParameters, true, "\\");
        for (var overrideParameter of overrideParameters) {
            tl.debug("Overriding key: " + sanitizeForLoggingCommand(overrideParameter.name));
            if (taskParameters.addSpnToEnvironment) {
                if (overrideParameter.value === "$servicePrincipalId") {
                    overrideParameter.value = tl.getEndpointAuthorizationParameter(taskParameters.connectedService, 'serviceprincipalid', true);
                }
                if (overrideParameter.value === "$servicePrincipalKey") {
                    overrideParameter.value = tl.getEndpointAuthorizationParameter(taskParameters.connectedService, 'serviceprincipalkey', false);
                }
            }

            try {
                if (template.parameters[overrideParameter.name] === undefined) {
                    tl.error(tl.loc(
                        "ErrorWhileOverrideParameterUndefined",
                        sanitizeForLoggingCommand(taskParameters.csmFile),
                        sanitizeForLoggingCommand(overrideParameter.name)));
                }
                else {
                    overrideParameter.value = this.castToType(overrideParameter.value, template.parameters[overrideParameter.name].type);
                }
            } catch (error) {
                console.log(tl.loc(
                    "ErrorWhileParsingParameter",
                    sanitizeForLoggingCommand(overrideParameter.name),
                    this.sanitize(error)));
            }
            parameters[overrideParameter.name] = {
                value: overrideParameter.value
            } as ParameterValue;
        }
        return parameters;
    }

    private static downloadFile(url): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            httpClient.get(url, {}).then(async (response) => {
                if (response.message.statusCode == 200) {
                    let contents: string = "";
                    try {
                        contents = await response.readBody();
                        contents = contents.replace(/^\uFEFF/, ''); // Remove UTF-8 BOM if present.
                    } catch (error) {
                        reject(tl.loc("UnableToReadResponseBody", this.sanitize(error)));
                    }
                    resolve(contents);
                } else {
                    var errorMessage = response.message.statusCode.toString() + ": " + response.message.statusMessage;
                    return reject(tl.loc(
                        "FileFetchFailed",
                        sanitizeForLoggingCommand(url),
                        this.sanitize(errorMessage)));
                }
            }, (error) => {
                return reject(tl.loc(
                    "FileFetchFailed",
                    sanitizeForLoggingCommand(url),
                    this.sanitize(error)));
            });
        });
    }

    private static sanitizeParameters(parameters: Map<string, ParameterValue>): Map<string, ParameterValue> {
        var result: Map<string, ParameterValue> = {} as Map<string, ParameterValue>;
        for (var key in parameters) {
            if (!!parameters[key]) {
                if (parameters[key].hasOwnProperty("value")) {
                    result[key] = {
                        value: parameters[key].value
                    } as ParameterValue;
                } else if (parameters[key].hasOwnProperty("reference")) {
                    result[key] = {
                        reference: parameters[key].reference
                    } as ParameterValue;
                }
            }
        }

        return result;
    }

    private static escapeBlockCharacters(str: string): string {
        return str.replace(/[\[]/g, '$&[]');
    }

    private static async getFilePathForLinkedArtifact(filePath: string, taskParameters: armDeployTaskParameters.TaskParameters): Promise<string> {
        var filePathExtension: string = filePath.split('.').pop();
        if(filePathExtension.startsWith('bicep')){
            if (tl.getPipelineFeature(this.bicepKillSwitchFeature)) {
                this.rejectDisabledBicepBuild([
                    filePathExtension === "bicep" ? "bicepFile" : "bicepParametersFile"
                ]);
            }
            let azureCliPath = "az";
            const useResolvedAzureCliPath = tl.getPipelineFeature("UseResolvedAzureCliPathForArmTemplateDeployment");
            if (useResolvedAzureCliPath) {
                azureCliPath = tl.which("az", false);
                if (!azureCliPath) {
                    throw new Error(tl.loc("AzureCLINotFound"));
                }
            }

            let azcliversion = await this.getAzureCliVersion(useResolvedAzureCliPath ? azureCliPath : undefined)
            if(parseFloat(azcliversion)){
                if(this.isBicepAvailable(azcliversion, filePathExtension)){
                    setAzureCloudBasedOnServiceEndpoint(taskParameters.connectedService, azureCliPath);
                    await loginAzureRM(taskParameters.connectedService, azureCliPath);
                    filePath = await this.execBicepBuildAndLogout(filePath, azureCliPath);
                }else{
                    //Maintain backwards compatibility for runs that are not using bicep param and do not require higher version
                    if(filePathExtension === 'bicep'){
                        throw new Error(tl.loc("IncompatibleAzureCLIVersion"));
                    }
                    else{
                        throw new Error(tl.loc("IncompatibleAzureCLIVersionBicepParam"));
                    }
                }
            }else{
                throw new Error(tl.loc("AzureCLINotFound"));
            }
        }

        return filePath
    }

    private static async getAzureCliVersion(azureCliPath?: string): Promise<string> {
        let azcliversion: string = "" ;
        const result: IExecSyncResult = tl.execSync(
            azureCliPath || "az",
            ["version"],
            this.externalExecOptions());
        this.writeSanitizedExternalOutput(result.stdout, "stdout");
        this.writeSanitizedExternalOutput(result.stderr, "stderr");
        if(result && result.code !== 0){
            throw new Error(tl.loc("FailedToFetchAzureCLIVersion", this.sanitize(result.stderr)));
        }else{
            try{
                azcliversion = JSON.parse(result.stdout)["azure-cli"]
            }catch(err){
                throw new Error(tl.loc("FailedToFetchAzureCLIVersion", this.sanitize(err)));
            }
        }
        return azcliversion
    }

    private static async execBicepBuild(filePath, azureCliPath: string): Promise<string> {
        var filePathExtension: string = filePath.split('.').pop();
        const outputPath = this.getBicepGeneratedFilePath(filePath, filePathExtension);
        var args: string[];

        if(filePathExtension === 'bicep'){
            args = ["bicep", "build", "--file", filePath];
        }
        else{
            //Using --outfile to avoid overwriting primary bicep file in the case bicep and param file have the the same file name.
            args = [
                "bicep",
                "build-params",
                "--file",
                filePath,
                "--outfile",
                outputPath
            ];
        }

        const inputFields: string[] = [];
        if (sanitizeForLoggingCommand(filePath) !== filePath) {
            inputFields.push(filePathExtension === "bicep" ? "bicepFile" : "bicepParametersFile");
        }

        let invocation: { tool: string; prefixArgs: string[] };
        try {
            invocation = this.getAzureCliBicepInvocation(azureCliPath);
        } catch (error) {
            if(filePathExtension === 'bicep'){
                throw new Error(tl.loc("BicepBuildFailed", this.sanitize(error)));
            }
            throw new Error(tl.loc("BicepParamBuildFailed", this.sanitize(error)));
        }

        console.log("[command]" + sanitizeForLoggingCommand(
            [invocation.tool].concat(invocation.prefixArgs, args).join(" ")));

        let result: IExecSyncResult;
        try {
            result = tl.execSync(
                invocation.tool,
                invocation.prefixArgs.concat(args),
                this.externalExecOptions());
        } catch (error) {
            const safeError = this.sanitize(error && error.message);
            if (safeError !== this.getError(error && error.message)) {
                inputFields.push("commandError");
            }
            if (inputFields.length > 0) {
                this.publishBicepSafetyTelemetry(
                    "encoded",
                    "LoggingCommandSanitized",
                    Array.from(new Set(inputFields)),
                    "failed",
                    false);
            }
            if(filePathExtension === 'bicep'){
                throw new Error(tl.loc("BicepBuildFailed", safeError));
            }
            throw new Error(tl.loc("BicepParamBuildFailed", safeError));
        }

        if (this.writeSanitizedExternalOutput(result.stdout, "stdout")) {
            inputFields.push("stdout");
        }
        if (this.writeSanitizedExternalOutput(result.stderr, "stderr")) {
            inputFields.push("stderr");
        }
        if (inputFields.length > 0) {
            this.publishBicepSafetyTelemetry(
                "encoded",
                "LoggingCommandSanitized",
                Array.from(new Set(inputFields)),
                result && result.code === 0 ? "succeeded" : "failed",
                true);
        }
        if(result && result.code !== 0){
            const safeError = this.sanitize(result.stderr);
            if(filePathExtension === 'bicep'){
                throw new Error(tl.loc("BicepBuildFailed", safeError));
            }
            throw new Error(tl.loc("BicepParamBuildFailed", safeError));
        }

        this.cleanupFileList.push(outputPath);
        return outputPath;
    }

    private static async execBicepBuildAndLogout(filePath: string, azureCliPath: string): Promise<string> {
        let buildError: any = null;
        let outputPath: string = null;
        try {
            outputPath = await this.execBicepBuild(filePath, azureCliPath);
        } catch (error) {
            buildError = error;
        }

        try {
            await this.logoutAzure(azureCliPath);
        } catch (logoutError) {
            const safeLogoutError = this.sanitize(logoutError && logoutError.message);
            if (buildError) {
                tl.warning(tl.loc("AzureLogoutFailed", safeLogoutError));
            } else {
                throw new Error(tl.loc("AzureLogoutFailed", safeLogoutError));
            }
        }

        if (buildError) {
            throw buildError;
        }
        return outputPath;
    }

    private static async logoutAzure(azureCliPath: string) {
        const result: IExecSyncResult = tl.execSync(
            azureCliPath,
            ["account", "clear"],
            this.externalExecOptions());
        this.writeSanitizedExternalOutput(result.stdout, "stdout");
        this.writeSanitizedExternalOutput(result.stderr, "stderr");
        if(result && result.code !== 0){
            throw new Error(tl.loc("AzureLogoutFailed", this.sanitize(result.stderr)));
        }
    }

    private static isBicepAvailable(azcliversion,extension): Boolean{
        let majorVersion = azcliversion.split('.')[0]
        let minorVersion = azcliversion.split('.')[1]
        // Support for Bicep format was introduced in az-cli 2.20.0   
        if(((majorVersion == 2 && minorVersion >= 20) && extension === 'bicep') || majorVersion > 2){
            return true
        }
        // Support for Bicep Param format was introduced in az-cli 2.47.0
        else if(((majorVersion == 2 && minorVersion >= 47) && extension === 'bicepparam') || majorVersion > 2){
            return true
        }
        return false
    }
}

export = Utils;