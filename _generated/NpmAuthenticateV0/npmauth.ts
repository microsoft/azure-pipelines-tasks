import * as path from 'path';
import * as tl from 'azure-pipelines-task-lib/task';
import * as fs from 'fs';
import * as os from 'os';
import { emitTelemetry } from "azure-pipelines-tasks-artifacts-common/telemetry";
import * as npmauthutils from './npmauthutils';
import { NpmrcCredential } from './npmrcCredential';
import { NpmrcBackupManager, NpmrcFileIdentityTaskVariable } from './npmrcBackupManager';
import { NpmConfigTelemetryPhase } from './constants';
import { saveAndActivateUserConfig } from './npmUserConfig';

let internalFeedSuccessCount: number = 0;
let externalFeedSuccessCount: number = 0;
let federatedFeedAuthSuccessCount: number = 0;

async function main(): Promise<void> {
    npmauthutils.emitNpmConfigTelemetry(NpmConfigTelemetryPhase.Main);
    tl.setResourcePath(path.join(__dirname, 'task.json'));
    // Path to user provided npmrc
    const npmrc = npmauthutils.validateNpmrcPath();
    const useUserConfig = tl.getBoolInput('useUserConfig');
    const previouslyAuthenticatedUrls = npmauthutils.getPreviouslyAuthenticatedUrls();

    let userCredentials: NpmrcCredential[];
    let registrySettings: npmauthutils.NpmrcRegistrySetting[];
    let npmrcRegistries: string[];
    if (useUserConfig) {
        // Leave the project .npmrc untouched; its registry keys are copied into the user config.
        userCredentials = [];
        registrySettings = npmauthutils.getRegistriesFromNpmrc(npmrc, 'readOnlySettings');
        npmrcRegistries = registrySettings.map(setting => setting.url);
    } else {
        // Preserve the original user provided .npmrc on first task execution, so the post-job cleanup can restore it.
        const backupDirectory = npmauthutils.initializeBackupDirectory();
        const backupManager = new NpmrcBackupManager(backupDirectory);
        const fileIdentity = backupManager.ensureBackedUp(npmrc);
        tl.setTaskVariable(NpmrcFileIdentityTaskVariable, JSON.stringify(fileIdentity));
        npmrcRegistries = npmauthutils.getRegistriesFromNpmrc(npmrc);
    }
    
    let packagingLocation;
    try {
        packagingLocation = await npmauthutils.resolvePackagingLocation();
    } catch (error) {
        tl.error(tl.loc('Error_UnableToGetPackagingUris'));
        throw error;   
    }

    // Collect internal feeds (from .npmrc) and external registries (from service connections)
    const internalFeedCredentials = npmauthutils.resolveInternalFeedCredentials(npmrcRegistries, packagingLocation.PackagingUris);
    const endpointRegistries = await npmauthutils.resolveEndpointRegistries(previouslyAuthenticatedUrls);

    let recordCredential: (entry: NpmrcCredential, registryURL: URL) => void;
    if (useUserConfig) {
        recordCredential = entry => userCredentials.push(entry);
    } else {
        // Read the target .npmrc into memory for credential line replacement
        const npmrcFile = fs.readFileSync(npmrc, 'utf8').split(os.EOL);
        const addedRegistries: URL[] = [];
        recordCredential = (entry, registryURL) => writeCredentialEntry(npmrc, npmrcFile, entry, registryURL, addedRegistries);
    }


    for (const registryUrlString of npmrcRegistries) {
        let registryURL: URL;
        try {
            registryURL = new URL(registryUrlString);
        } catch {
            tl.warning(tl.loc('InvalidRegistryUrl', registryUrlString));
            continue;
        }

        // Auth resolution priority: WIF > external service connection > internal feed.
        // First match wins; subsequent sources are skipped for this registry.

        if (endpointRegistries.length > 0) {
            const npmrcEntry = npmauthutils.tryResolveFromEndpoints(registryUrlString, endpointRegistries);
            if (npmrcEntry) {
                npmauthutils.writeRepositoryOutput(tl.loc("AddingEndpointCredentials", registryURL.host));
                recordCredential(npmrcEntry, new URL(npmrcEntry.url));
                externalFeedSuccessCount++;
                continue;
            }
        }

        const npmrcEntry = npmauthutils.tryResolveFromLocalRegistries(
            registryUrlString,
            internalFeedCredentials,
            previouslyAuthenticatedUrls,
            registryURL.host
        );
        if (npmrcEntry) {
            npmauthutils.writeRepositoryOutput(tl.loc("AddingLocalCredentials"));
            recordCredential(npmrcEntry, new URL(npmrcEntry.url));
            internalFeedSuccessCount++;
            continue;
        }

        npmauthutils.writeRepositoryOutput(tl.loc("IgnoringRegistry", registryURL.host));
    }
    if (useUserConfig) {
        saveAndActivateUserConfig(registrySettings, userCredentials);
    }
}

/** Removes any pre-existing credential lines for the registry, then appends fresh auth. */
function writeCredentialEntry(
    npmrcPath: string,
    npmrcFile: string[],
    entry: NpmrcCredential,
    registryURL: URL,
    addedRegistries: URL[]
): void {
    addedRegistries.push(registryURL);
    npmauthutils.removeExistingCredentialEntries(npmrcPath, npmrcFile, registryURL, addedRegistries);
    tl.debug(tl.loc('AddingAuthRegistry', entry.url));
    npmauthutils.appendAuthToNpmrc(npmrcPath, entry.auth);
    npmrcFile.push(os.EOL + entry.auth + os.EOL);
}


main().catch(error => {
    // User mode writes only to Agent.TempDirectory, which the agent removes after the job.
    if (!tl.getBoolInput('useUserConfig') && tl.getVariable("NPM_AUTHENTICATE_TEMP_DIRECTORY")) {
        tl.rmRF(tl.getVariable("NPM_AUTHENTICATE_TEMP_DIRECTORY"));
        // Clear the variables after we rm-rf the main root directory
        tl.setVariable("SAVE_NPMRC_PATH", "", false);
        tl.setVariable("NPM_AUTHENTICATE_TEMP_DIRECTORY", "", false);
    } 
    tl.setResult(tl.TaskResult.Failed, error);
}).finally(() => {
    emitTelemetry("Packaging", "NpmAuthenticateV0", {
        "InternalFeedAuthCount": internalFeedSuccessCount,
        "ExternalFeedAuthCount": externalFeedSuccessCount,
        "FederatedFeedAuthCount": federatedFeedAuthSuccessCount
    });
});
