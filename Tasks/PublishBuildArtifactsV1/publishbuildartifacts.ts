import os = require('os');
import path = require('path');
var process = require('process');
import * as fs from 'fs';
import * as tl from 'azure-pipelines-task-lib/task';
import * as tr from 'azure-pipelines-task-lib/toolrunner';
import { error } from 'console';

// PowerShell treats these five characters as single-quote delimiters/escape targets:
// ' (U+0027), ‘ (U+2018), ’ (U+2019), ‚ (U+201A), ‛ (U+201B).
// All are legal Windows filename characters, so each must be escaped by doubling the
// exact character encountered -- never normalized/converted to a different character,
// or the resulting string no longer matches the real file on disk.
const psSingleQuoteFamily = /['\u2018\u2019\u201A\u201B]/g;

// used for escaping the path to the Invoke-Robocopy.ps1 script that is passed to the powershell command
let pathToScriptPSString = (filePath: string) => {
    // double quotes need no special handling inside a single-quoted PowerShell string literal --
    // do not strip them, or filenames containing " no longer match the real file.
    // double-up each single-quote-family character (in place) and enclose in single quotes.
    let result: string = filePath.replace(psSingleQuoteFamily, (m) => m + m);
    return `'${result}'`;
}

// used for escaping file paths that are ultimately passed to robocopy (via the powershell command)
let pathToRobocopyPSString = (filePath: string) => {
    // the path needs to be fixed-up due to a robocopy quirk handling trailing backslashes.
    //
    // according to http://ss64.com/nt/robocopy.html:
    //   If either the source or desination are a "quoted long foldername" do not include a
    //   trailing backslash as this will be treated as an escape character, i.e. "C:\some path\"
    //   will fail but "C:\some path\\" or "C:\some path\." or "C:\some path" will work.
    //
    // furthermore, PowerShell implicitly double-quotes arguments to external commands when the
    // argument contains unquoted spaces.
    //
    // note, details on PowerShell quoting rules for external commands can be found in the
    // source code here:
    // https://github.com/PowerShell/PowerShell/blob/v0.6.0/src/System.Management.Automation/engine/NativeCommandParameterBinder.cs

    // append a "." if the path ends with a backslash. e.g. "C:\some path\" -> "C:\some path\."
    let result: string = filePath;
    if (result.endsWith('\\')) {
        result += '.';
    }

    // double-up each single-quote-family character (in place);.
    result = result.replace(psSingleQuoteFamily, (m) => m + m);
    return `'${result}'`;
}

const emptyOrDotsAndSpaces = /^[. ]*$/;
const forbiddenArtifactNameChars = /[<>:"\/\\|?*\x00-\x1f]/g;

function isFeatureEnabled(name: string): boolean {
    const value = process.env[name];
    return value ? value.toLowerCase() === 'true' : false;
}

function isValidArtifactName(artifactName: string): boolean {
    return !emptyOrDotsAndSpaces.test(artifactName) && !artifactName.match(forbiddenArtifactNameChars);
}

// Reports each offending character once: the whole name when it is empty or only dots/spaces, otherwise only forbidden characters.
function getInvalidCharacters(artifactName: string): string {
    const invalid = emptyOrDotsAndSpaces.test(artifactName)
        ? artifactName
        : (artifactName.match(forbiddenArtifactNameChars) || []).join('');
    return Array.from(new Set(invalid)).join('');
}

// Uses the same area, feature and properties as the agent's artifact name validation telemetry so both can be queried together.
function publishArtifactNameValidationTelemetry(artifactName: string, enforcementEnabled: boolean): void {
    try {
        tl.command('telemetry.publish', { area: 'AzurePipelinesAgent', feature: 'ArtifactNameValidation' }, JSON.stringify({
            TaskName: 'PublishBuildArtifacts@1',
            Outcome: 'Invalid',
            InvalidCharacters: getInvalidCharacters(artifactName),
            EnforcementEnabled: enforcementEnabled ? 'True' : 'False',
            PlanId: tl.getVariable('System.PlanId') || '',
            JobId: tl.getVariable('System.JobId') || ''
        }));
    } catch (err) {
        tl.debug(`Unable to publish artifact name validation telemetry: ${err}`);
    }
}

/**
 * Creates plain (not compressed) tar archive from files located in `filesPath`.
 * `filesPath` input may contain a file or a folder with files.
 * Puts created tar file to temp directory ($(Agent.TempDirectory)/`artifactName`.tar).
 * 
 * @param filesPath path to a file or a directory of files to add to a tar archive
 * @param artifactName the name of the artifact. This will be used to determine tar archive name
 * @returns string
 */
function createTarArchive(filesPath: string, artifactName: string): string {
    const tar: tr.ToolRunner = tl.tool(tl.which('tar', true));
    const outputFilePath: string = path.join(tl.getVariable('Agent.TempDirectory'), `${artifactName}.tar`);

    if (tl.stats(filesPath).isFile()) {
        // If filesPath is a file, we only have to add a single file
        tar.arg(['cf', outputFilePath, '--directory', path.dirname(filesPath), path.basename(filesPath)]);
    } else {
        // If filesPath is a directory, we have to add all files from that directory to the tar archive
        tar.arg(['cf', outputFilePath, '--directory', filesPath, '.']);
    }

    const tarExecResult: tr.IExecSyncResult = tar.execSync();

    if (tarExecResult.error || tarExecResult.code !== 0) {
        throw new Error(`Couldn't add artifact files to a tar archive: ${tarExecResult.error}`);
    }

    return outputFilePath;
}

/**
 * If the `StoreAsTar` input is set to false, return path to publish unaltered;
 * otherwise add all files from this path to a tar archive and return path to that archive
 *
 * @param pathToPublish value of `PathtoPublish` input
 * @param shouldStoreAsTar value of `PathtoPublish` input
 * @param artifactName value of `ArtifactName` input
 * @returns string
 */
function getPathToUploadAndCreateTarIfNeeded(
    pathToPublish: string,
    shouldStoreAsTar: boolean,
    artifactName: string
): string {
    if (!shouldStoreAsTar) {
        return pathToPublish;
    }

    return createTarArchive(pathToPublish, artifactName);
}

async function run() {
    try {
        tl.setResourcePath(path.join(__dirname, 'task.json'));

        const shouldStoreAsTar: boolean = tl.getBoolInput('StoreAsTar');
        const isWindows = os.platform() === 'win32';
        if (isWindows && shouldStoreAsTar) {
            tl.setResult(tl.TaskResult.Failed, tl.loc('TarExtractionNotSupportedInWindows'));
            return;
        }

        // pathToPublish is a folder or a single file that may be added to a tar archive later
        const pathToPublish: string = tl.getPathInput('PathtoPublish', true, true);
        var artifactName: string = tl.getInput('ArtifactName', true);
        
        // if FF EnableBuildArtifactsPlusSignWorkaround is enabled or AZP_TASK_FF_ENABLE_BUILDARTIFACTS_PLUS_SIGN_WORKAROUND environment variable is set:
        // replacing '+' symbol by its representation ' '(space) - workaround for the DownloadBuildArtifactV0 task,
        // where downloading of part of artifact is not possible if there is a plus symbol
        const enableBuildArtifactsPlusSignWorkaround = process.env.AZP_TASK_FF_ENABLE_BUILDARTIFACTS_PLUS_SIGN_WORKAROUND ? process.env.AZP_TASK_FF_ENABLE_BUILDARTIFACTS_PLUS_SIGN_WORKAROUND.toLowerCase() === "true" : false;

        if (enableBuildArtifactsPlusSignWorkaround)
            artifactName = artifactName.replace(/\+/g, ' ');

        // pathToUpload is an actual folder or file that will get uploaded
        const pathToUpload: string = getPathToUploadAndCreateTarIfNeeded(pathToPublish, shouldStoreAsTar, artifactName);

        let artifactType: string = tl.getInput('ArtifactType', true);


        let hostType = tl.getVariable('system.hostType');
        if ((hostType && hostType.toUpperCase() != 'BUILD') && (artifactType.toUpperCase() !== "FILEPATH")) {
            tl.setResult(tl.TaskResult.Failed, tl.loc('ErrorHostTypeNotSupported'));
            return;
        }


        artifactType = artifactType.toLowerCase();
        let data = {
            artifacttype: artifactType,
            artifactname: artifactName
        };

        let maxArtifactSize: number = getMaxArtifactSize();
        if (maxArtifactSize != 0 ){
            let artifactSize : number = getArtifactSize(pathToUpload)
            if (artifactSize > maxArtifactSize){
                tl.warning(tl.loc('ArtifactSizeExceeded', artifactSize, maxArtifactSize));
            }
        }

        // upload or copy
        if (artifactType === "container") {
            data["containerfolder"] = artifactName;

            // add localpath to ##vso command's properties for back compat of old Xplat agent
            data["localpath"] = pathToUpload;
            tl.command("artifact.upload", data, pathToUpload);
        }
        else if (artifactType === "filepath") {
            let targetPath: string = tl.getInput('TargetPath', true);
            const enableArtifactNameValidation = isFeatureEnabled('AZP_TASK_FF_ENABLE_ARTIFACT_NAME_VALIDATION');
            const enableArtifactNameValidationTelemetry = isFeatureEnabled('AZP_TASK_FF_ENABLE_ARTIFACT_NAME_VALIDATION_TELEMETRY');
            if ((enableArtifactNameValidation || enableArtifactNameValidationTelemetry) && !isValidArtifactName(artifactName)) {
                if (enableArtifactNameValidationTelemetry) {
                    publishArtifactNameValidationTelemetry(artifactName, enableArtifactNameValidation);
                }

                if (enableArtifactNameValidation) {
                    throw new Error(`Invalid artifact name '${artifactName}'.`);
                }
            }
            const artifactPath = path.join(targetPath, artifactName);
            data['artifactlocation'] = targetPath; // artifactlocation for back compat with old xplat agent

            if (os.platform() == 'win32') {
                tl.mkdirP(artifactPath);

                // create the artifact. at this point, mkdirP already succeeded so the path is good.
                // the artifact should get cleaned up during retention even if the copy fails in the
                // middle
                tl.command("artifact.associate", data, targetPath);

                let parallel: boolean = tl.getBoolInput('Parallel', false);
                let parallelCount = 1;
                if (parallel) {
                    parallelCount = getParallelCount();
                }

                // copy the files
                let script: string = path.join(__dirname, 'Invoke-Robocopy.ps1');
                let command: string = `& ${pathToScriptPSString(script)} -Source ${pathToRobocopyPSString(pathToUpload)} -Target ${pathToRobocopyPSString(artifactPath)} -ParallelCount ${parallelCount}`
                if (tl.stats(pathToUpload).isFile()) {
                    let parentFolder = path.dirname(pathToUpload);
                    let file = path.basename(pathToUpload);
                    command = `& ${pathToScriptPSString(script)} -Source ${pathToRobocopyPSString(parentFolder)} -Target ${pathToRobocopyPSString(artifactPath)} -ParallelCount ${parallelCount} -File ${pathToRobocopyPSString(file)}`
                }

                let powershell = new tr.ToolRunner('powershell.exe');
                powershell.arg('-NoLogo');
                powershell.arg('-Sta');
                powershell.arg('-NoProfile');
                powershell.arg('-NonInteractive');
                powershell.arg('-ExecutionPolicy');
                powershell.arg('Unrestricted');
                powershell.arg('-Command');
                powershell.arg(command);
                let execOptions = {
                    externalOutput: {
                        source: 'childProcess'
                    }
                } as tr.IExecOptions;
                await powershell.exec(execOptions);
            }
            else {
                // file share artifacts are not currently supported on OSX/Linux.
                tl.setResult(tl.TaskResult.Failed, tl.loc('ErrorFileShareLinux'));
                return;
            }
        }
    }
    catch (err) {
        tl.setResult(tl.TaskResult.Failed, tl.loc('PublishBuildArtifactsFailed', err.message));
    }

}

function getParallelCount(): number {
    let result = 8;
    let inputValue: string = tl.getInput('ParallelCount', false);
    if (Number.isNaN(Number(inputValue))) {
        tl.warning(tl.loc('UnexpectedParallelCount', inputValue));
    }
    else {
        let parsedInput = parseInt(inputValue);
        if (parsedInput < 1) {
            tl.warning(tl.loc('UnexpectedParallelCount', parsedInput));
            result = 1;
        }
        else if (parsedInput > 128) {
            tl.warning(tl.loc('UnexpectedParallelCount', parsedInput));
            result = 128;
        }
        else {
            result = parsedInput;
        }
    }

    return result;
}

function getMaxArtifactSize(): number {
    let result = 0;
    let inputValue: string = tl.getInput('MaxArtifactSize', false);
    if (!(Number.isNaN(Number(inputValue)))) {
        result = parseInt(inputValue);
    }
    return result;
}


function getArtifactSize(
    pathToUpload : string
): number {
    let totalSize = 0;
    if(tl.stats(pathToUpload).isFile()) {
        totalSize = tl.stats(pathToUpload).size;
    }
    else if(tl.stats(pathToUpload).isDirectory()) {
        const files = fs.readdirSync(pathToUpload);
        files.forEach (file => {
            totalSize = totalSize + getArtifactSize(path.join(pathToUpload, file));
        })
    }
    return totalSize;
}

run();
