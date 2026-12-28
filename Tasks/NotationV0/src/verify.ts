import * as taskLib from 'azure-pipelines-task-lib/task';
import * as path from 'path';
import { TRUST_STORE, X509 } from './lib/constants';
import { getNotationConfigDir } from './lib/fs';
import { execNotation } from './lib/notation';
import { notationRunner } from './lib/runner';
import { getArtifactReferences } from './lib/variables';

export async function verify(): Promise<void> {
    const artifactRefs = getArtifactReferences();
    const trustPolicy = taskLib.getInput('trustPolicy', true) || '';
    const trustStore = taskLib.getInput('trustStore', true) || '';
    const allowReferrerAPI = taskLib.getBoolInput('allowReferrersAPI', false);
    const debug = taskLib.getVariable('system.debug')

    // config trust policy
    await configTrustPolicy(trustPolicy);
    // config trust store; clear the trust store Notation will actually read, so that certificates
    // pre-placed in a directory selected through NOTATION_CONFIG cannot be trusted.
    taskLib.rmRF(path.join(getNotationConfigDir(), TRUST_STORE));
    await configTrustStore(trustStore);

    let env = { ...process.env }
    if (allowReferrerAPI) {
        env["NOTATION_EXPERIMENTAL"] = "1";
    }

    // run notation verify for each artifact
    await notationRunner(artifactRefs, (artifactRef: string) => {
        const args = ['verify', artifactRef, '--verbose'];
        if (allowReferrerAPI) args.push('--allow-referrers-api');
        if (debug && debug.toLowerCase() === 'true') args.push('--debug');
        return args;
    }, { env });
}

async function configTrustPolicy(trustPolicy: string): Promise<void> {
    // run notation command to install trust policy
    let code = await execNotation(['policy', 'import', '--force', trustPolicy]);
    if (code !== 0) {
        throw new Error(taskLib.loc('FailedToImportTrustPolicy', trustPolicy));
    }

    code = await execNotation(['policy', 'show']);
    if (code !== 0) {
        throw new Error(taskLib.loc('FailedToShowTrustPolicy'));
    }
}

// configTrustStore configures Notation trust store based on specs.
// Reference: https://github.com/notaryproject/specifications/blob/v1.0.0-rc.2/specs/trust-store-trust-policy.md#trust-store
async function configTrustStore(dir: string): Promise<void> {
    const trustStoreX509 = path.join(dir, X509); // .github/truststore/x509
    if (!taskLib.exist(trustStoreX509)) {
        throw new Error(taskLib.loc('CannotFindTrustStore', trustStoreX509));
    }

    // traverse all trust store types
    for (var trustStoreTypePath of getSubdir(trustStoreX509)) {  // [.github/truststore/x509/ca, .github/truststore/x509/signingAuthority, ...]
        const trustStoreType = path.basename(trustStoreTypePath);

        // traverse all trust stores
        for (var trustStorePath of getSubdir(trustStoreTypePath)) {  // [.github/truststore/x509/ca/<my_store1>, .github/truststore/x509/ca/<my_store2>, ...]
            const trustStore = path.basename(trustStorePath);

            // get all certs
            const certs = getFilesFromDir(trustStorePath); // [.github/truststore/x509/ca/<my_store1>/<my_cert1>, .github/truststore/x509/ca/<my_store1>/<my_cert2>, ...]

            // run notation command to add cert to trust store
            const code = await execNotation(['cert', 'add', '--type', trustStoreType, '--store', trustStore, ...certs]);
            if (code !== 0) {
                throw new Error(taskLib.loc('FailedToAddCertToTrustStore', trustStore));
            }
        }
    }

    // list trust store
    const code = await execNotation(['cert', 'list']);
    if (code !== 0) {
        throw new Error(taskLib.loc('FailedToListTrustStore'));
    }
}

// getSubdir gets all sub dirs under dir without recursive
function getSubdir(dir: string): string[] {
    return taskLib.ls('', [dir])
        .map(filename => path.join(dir, filename))
        .filter(filepath => taskLib.stats(filepath).isDirectory())
}

// getFilesFromDir gets all files under dir without recursive
function getFilesFromDir(dir: string): string[] {
    return taskLib.ls('', [dir])
        .map(filename => path.join(dir, filename))
        .filter(filepath => taskLib.stats(filepath).isFile())
}
