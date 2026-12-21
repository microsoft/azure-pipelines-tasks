import * as taskLib from 'azure-pipelines-task-lib/task';
import { IExecOptions, ToolRunner } from 'azure-pipelines-task-lib/toolrunner';
import * as fs from 'fs';
import * as path from 'path';
import { AZURE_KV_PLUGIN_VERSION_FILE, NOTATION_BINARY, PLUGINS } from './lib/constants';
import { removeCredentialFile } from './lib/credentialFile';
import { getVaultCredentials } from './lib/credentials';
import { copyLegacyRegistryConfig, createSigningRoot, getPinnedNotationEnv } from './lib/env';
import { getDownloadInfo, installFromURL } from './lib/install';
import { notationRunner } from './lib/runner';
import { getArtifactReferences } from './lib/variables';

export async function sign(): Promise<void> {
    const artifactRefs = getArtifactReferences();
    const keyid = taskLib.getInput('keyid', true) || '';
    const signatureFormat = taskLib.getInput('signatureFormat', false) || 'cose';
    const allowReferrerAPI = taskLib.getBoolInput('allowReferrersAPI', false);
    const debug = taskLib.getVariable('system.debug');

    const pluginName = taskLib.getInput('plugin', true);
    switch (pluginName) {
        case 'azureKeyVault':
            const tempDirectory = taskLib.getVariable('Agent.TempDirectory');
            if (!tempDirectory) {
                throw new Error(taskLib.loc('TempDirectoryNotSet'));
            }
            const signingRoot = createSigningRoot(tempDirectory);
            try {
                const legacy = !supportsLibexec();
                const env = getPinnedNotationEnv(signingRoot, legacy);
                if (legacy) {
                    copyLegacyRegistryConfig(env.NOTATION_CONFIG);
                }
                if (allowReferrerAPI) {
                    env["NOTATION_EXPERIMENTAL"] = "1";
                }

                // install akv plugin
                const akvPluginVersion = taskLib.getInput('akvPluginVersion', true) || '';
                const installedVersion = await installAzureKV(akvPluginVersion, signingRoot, env);

                // get plugin config
                const caCertBundle = taskLib.getInput('caCertBundle', false) || '';
                const selfSignedCert = taskLib.getBoolInput('selfSigned', false);

                // get timestamp flags
                const timestampURL = taskLib.getInput('timestampURL', false) || '';
                const timestampRootCert = taskLib.getInput('timestampRootCert', false) || '';

                // setup env
                const credentials = await getVaultCredentials();
                try {
                    const keyVaultPluginEnv = { ...env, ...credentials.env };

                    await notationRunner(artifactRefs, async (notation: ToolRunner, artifactRef: string, execOptions: IExecOptions) => {
                        execOptions.env = keyVaultPluginEnv;
                        return notation
                            .arg(['sign', artifactRef,
                                '--plugin', 'azure-kv',
                                '--id', keyid,
                                '--signature-format', signatureFormat])
                            .argIf(timestampURL, `--timestamp-url=${timestampURL}`)
                            .argIf(timestampRootCert, `--timestamp-root-cert=${timestampRootCert}`)
                            .argIf(allowReferrerAPI, '--allow-referrers-api')
                            .argIf(caCertBundle, `--plugin-config=ca_certs=${caCertBundle}`)
                            .argIf(selfSignedCert, '--plugin-config=self_signed=true')
                            .argIf(isSupportCredentialType(installedVersion), `--plugin-config=credential_type=${credentials.credentialType}`)
                            .argIf(debug && debug.toLowerCase() === 'true', '--debug')
                            .exec(execOptions);
                    })
                } finally {
                    removeCredentialFile(credentials.credentialFile);
                }
            } finally {
                fs.rmSync(signingRoot, { recursive: true, force: true, maxRetries: 3 });
            }
            break;
        default:
            throw new Error(taskLib.loc('UnknownPlugin', pluginName));
    }
}

// Probe the installed CLI, not the requested plugin version or a previous install step.
function supportsLibexec(): boolean {
    const result = taskLib.tool(NOTATION_BINARY).arg('version').execSync({ silent: true });
    if (result.error) {
        throw result.error;
    }
    const version = /^Version:\s+v?(\d+)\.(\d+)\.\d+(?:\+[\w.-]+)?\s*$/m.exec(result.stdout);
    if (result.code !== 0 || !version) {
        taskLib.debug(`Could not determine the Notation CLI version (exit code ${result.code}). Isolating the legacy plugin path.`);
        return false;
    }
    const [, major, minor] = version;
    return Number(major) > 1 || (Number(major) === 1 && Number(minor) >= 1);
}

// install azurekv plugin into the task-owned libexec directory and return the installed version
//
// The plugin is always installed from the checksum-validated download, because any plugin already
// present on the agent may have been placed there by an untrusted earlier step.
//
// the versionPrefix is the version range to match the version of the plugin
// For example: 1, 1.1, 1.1.0
async function installAzureKV(versionPrefix: string, signingRoot: string, env: { [key: string]: string }): Promise<string> {
    const pluginDir = path.join(env.NOTATION_LIBEXEC, PLUGINS, 'azure-kv');
    const downloadInfo = getDownloadInfo(versionPrefix, AZURE_KV_PLUGIN_VERSION_FILE);

    // keep the archive in the task-owned directory so it is removed with it and repeated sign steps
    // in the same job do not collide on the download path
    await installFromURL(downloadInfo.url, downloadInfo.checksum, pluginDir, signingRoot);
    taskLib.tool(NOTATION_BINARY).arg(['plugin', 'list']).execSync({ env });
    return downloadInfo.version;
}

// check if the plugin version supports credential type
//
// if version >= 1.1.0, support credential type
function isSupportCredentialType(version: string): boolean {
    const versionParts = version.split('.');
    if (versionParts.length < 2) {
        return false;
    }
    const major = parseInt(versionParts[0]);
    const minor = parseInt(versionParts[1]);

    if (major > 1) {
        return true;
    }

    if (major === 1 && minor >= 1) {
        return true;
    }

    return false
}
