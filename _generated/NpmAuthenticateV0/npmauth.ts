import * as path from 'path';
import * as tl from 'azure-pipelines-task-lib/task';
import * as fs from 'fs';
import * as os from 'os';
import { emitTelemetry } from "azure-pipelines-tasks-artifacts-common/telemetry";
import type { PackagingLocation } from 'azure-pipelines-tasks-packaging-common/locationUtilities';
import * as npmauthutils from './npmauthutils';
import type { NpmrcCredential } from './npmrcCredential';
import { NpmrcBackupManager, NpmrcFileIdentityTaskVariable } from './npmrcBackupManager';
import {
    AutoEnabledTempUserConfigTaskVariable,
    NpmAuthenticateTaskInput,
    NpmConfigTelemetryPhase,
    TempUserConfigEnabledVariable
} from './constants';
import { saveAndActivateTempUserConfig } from './npmTempUserConfig';
import type { TempUserConfigTelemetry } from './npmTempUserConfig';

let internalFeedSuccessCount = 0;
let externalFeedSuccessCount = 0;
let federatedFeedAuthSuccessCount = 0;
const tempUserConfigTelemetry: TempUserConfigTelemetry = {};
let useTempUserConfig = false;
let autoEnabledTempUserConfig = false;
let mixedModesDetected = false;

async function main(): Promise<void> {
    npmauthutils.emitNpmConfigTelemetry(NpmConfigTelemetryPhase.Main);
    tl.setResourcePath(path.join(__dirname, 'task.json'));
    // Persist temp mode before other work so failures cannot make a later step fall back to project mode.
    const explicitlyEnabledTempUserConfig = tl.getBoolInput(NpmAuthenticateTaskInput.UseTempUserConfig);
    autoEnabledTempUserConfig = !explicitlyEnabledTempUserConfig
        && tl.getVariable(TempUserConfigEnabledVariable) === 'true';
    useTempUserConfig = explicitlyEnabledTempUserConfig || autoEnabledTempUserConfig;
    if (useTempUserConfig) {
        tl.setVariable(TempUserConfigEnabledVariable, 'true');
        if (autoEnabledTempUserConfig) {
            tl.setTaskVariable(AutoEnabledTempUserConfigTaskVariable, 'true');
        }
    }
    // Path to user provided npmrc
    const npmrc = npmauthutils.validateNpmrcPath();
    mixedModesDetected = useTempUserConfig && !!tl.getVariable('SAVE_NPMRC_PATH');
    if (mixedModesDetected) {
        tl.warning(tl.loc('Warning_TempUserConfigMixedModes'));
    }
    const previouslyAuthenticatedUrls = npmauthutils.getPreviouslyAuthenticatedUrls();

    if (!useTempUserConfig) {
        // Preserve the original user provided .npmrc on first task execution, so the post-job cleanup can restore it.
        const backupDirectory = npmauthutils.initializeBackupDirectory();
        const backupManager = new NpmrcBackupManager(backupDirectory);
        const fileIdentity = backupManager.ensureBackedUp(npmrc);
        tl.setTaskVariable(NpmrcFileIdentityTaskVariable, JSON.stringify(fileIdentity));
    }
    let npmrcRegistries = npmauthutils.getRegistriesFromNpmrc(npmrc, useTempUserConfig ? 'readOnly' : undefined);
    
    let packagingLocation: PackagingLocation;
    try {
        packagingLocation = await npmauthutils.resolvePackagingLocation();
    } catch (error) {
        tl.error(tl.loc('Error_UnableToGetPackagingUris'));
        throw error;   
    }

    // Collect internal feeds (from .npmrc) and external registries (from service connections)
    const internalFeedCredentials = npmauthutils.resolveInternalFeedCredentials(npmrcRegistries, packagingLocation.PackagingUris);
    const endpointRegistries = await npmauthutils.resolveEndpointRegistries(previouslyAuthenticatedUrls);

    const tempUserConfigCredentials: NpmrcCredential[] = [];
    let recordCredential: (entry: NpmrcCredential, registryURL: URL) => void;
    if (useTempUserConfig) {
        recordCredential = entry => tempUserConfigCredentials.push(entry);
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
    if (useTempUserConfig) {
        saveAndActivateTempUserConfig(tempUserConfigCredentials, tempUserConfigTelemetry);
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
    if (!useTempUserConfig && tl.getVariable("NPM_AUTHENTICATE_TEMP_DIRECTORY")) {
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
        "FederatedFeedAuthCount": federatedFeedAuthSuccessCount,
        "TempUserConfigAccessDenied": tempUserConfigTelemetry.accessDenied,
        "TempUserConfigAutoEnabled": autoEnabledTempUserConfig,
        "TempUserConfigMixedModes": mixedModesDetected
    });
});
