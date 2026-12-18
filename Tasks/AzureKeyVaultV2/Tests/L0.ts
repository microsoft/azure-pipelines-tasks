import { ApplicationTokenCredentials } from 'azure-pipelines-tasks-azure-arm-rest/azure-arm-common';
import { promisify } from 'util';
import { KeyVaultClient } from '../operations/azure-arm-keyvault';

const assert = require('assert');
const path = require('path');

const ttm = require('azure-pipelines-task-lib/mock-test');

describe('Azure Key Vault', function () {
    this.timeout(30000);

    for (const [flagState, isAzureStack, apiVersion] of [
        [undefined, false, '2016-10-01'],
        ['false', false, '2016-10-01'],
        ['true', false, '2026-04-01'],
        ['true', true, '2016-10-01'],
    ] as const) {
        it(`Pages secrets with API version ${apiVersion} when the feature flag is ${flagState === undefined ? 'unset' : flagState}${isAzureStack ? ' on Azure Stack' : ''}`, async () => {
            const flagVariable = 'DISTRIBUTEDTASK_TASKS_AZUREKEYVAULTUSESTABLESECRETSAPIENABLED';
            const originalFlagState = process.env[flagVariable];
            const vaultUrl = 'https://test-vault.example';
            const credentials = new ApplicationTokenCredentials(
                'test-connection', 'test-client', 'test-tenant', 'test-secret',
                'https://management.example/', 'https://login.example/', vaultUrl, false);
            let client: KeyVaultClient;
            try {
                if (flagState === undefined) {
                    delete process.env[flagVariable];
                } else {
                    process.env[flagVariable] = flagState;
                }
                client = new KeyVaultClient(credentials, 'test-subscription', 'test-vault', vaultUrl, isAzureStack);
            } finally {
                if (originalFlagState === undefined) {
                    delete process.env[flagVariable];
                } else {
                    process.env[flagVariable] = originalFlagState;
                }
            }

            const firstPage = `${vaultUrl}/secrets?maxresults=25&api-version=${apiVersion}`;
            const nextLink = `${vaultUrl}/secrets?api-version=${apiVersion}&$skiptoken=opaque%2Btoken`;
            const secret = (name: string) => ({ id: `${vaultUrl}/secrets/${name}`, attributes: { enabled: true } });
            const responses = {
                [firstPage]: { value: [secret('first-page-secret')], nextLink },
                [nextLink]: { value: [secret('second-page-secret')] },
            };
            const requestedUrls: string[] = [];
            client.beginRequest = async request => {
                requestedUrls.push(request.uri);
                return { statusCode: 200, statusMessage: 'OK', headers: {}, body: responses[request.uri] || { value: 'secret-value' } };
            };

            const secrets = await promisify(client.getSecrets.bind(client))(null) as { name: string }[];
            await promisify(client.getSecretValue.bind(client))('named-secret');

            assert.deepStrictEqual(secrets.map(s => s.name), ['first-page-secret', 'second-page-secret']);
            assert.deepStrictEqual(requestedUrls, [
                firstPage,
                nextLink,
                `${vaultUrl}/secrets/named-secret?api-version=${apiVersion}`,
            ]);
        });
    }

    it("Successfully download all secrets", async () => {
        let tp = path.join(__dirname, "downloadAllSecrets.js");
        let tr = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        assert(tr.succeeded, "Should have succeeded");
        assert(tr.stdout.indexOf("KeyVaultNameLabel RmCdpKeyVault") > 0, "KeyVaultNameLabel RmCdpKeyVault");
        assert(tr.stdout.indexOf("set SYSTEM_UNSAFEALLOWMULTILINESECRET=true") > 0, "set SYSTEM_UNSAFEALLOWMULTILINESECRET=true");
        assert(tr.stdout.indexOf("Downloading all secrets from subscriptionId: sId, vault: RmCdpKeyVault") > 0, "Downloading all secrets from subscriptionId: sId, vault: RmCdpKeyVault");
        assert(tr.stdout.indexOf("keyVaultClient.getSecrets is called") > 0, "keyVaultClient.getSecrets is called");
        assert(tr.stdout.indexOf("NumberOfSecretsFound RmCdpKeyVault 5") > 0, "NumberOfSecretsFound RmCdpKeyVault 5");
        assert(tr.stdout.indexOf("NumberOfEnabledSecretsFound RmCdpKeyVault 4") > 0, "NumberOfEnabledSecretsFound RmCdpKeyVault 4");
        assert(tr.stdout.indexOf("getSecretValue is called for secret1") > 0, "getSecretValue is called for secret1");
        assert(tr.stdout.indexOf("getSecretValue is called for secret2") > 0, "getSecretValue is called for secret2");
        assert(tr.stdout.indexOf("getSecretValue is called for secret3") > 0, "getSecretValue is called for secret3");

        assert(tr.stdout.indexOf("getSecretValue is called for secret4") < 0, "getSecretValue should not be called for secret4");

        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret1;isOutput=false;issecret=true;]secret1-value") > 0, "##vso[task.setvariable variable=secret1;isOutput=false;issecret=true;]secret1-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret2;isOutput=false;issecret=true;]secret2-value") > 0, "##vso[task.setvariable variable=secret2;isOutput=false;issecret=true;]secret2-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret3;isOutput=false;issecret=true;]secret3-value") > 0, "##vso[task.setvariable variable=secret3;isOutput=false;issecret=true;]secret3-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret5_%AZP253B;isOutput=false;issecret=true;]secret5_%AZP253B-value") > 0, "##vso[task.setvariable variable=secret5_%AZP253B;isOutput=false;issecret=true;]secret5_%AZP253B-value");

        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret4;isOutput=false;issecret=true;]secret4-value") < 0, "secret4 value should not be set");
    });

    it("Successfully download selected secrets", async () => {
        let tp = path.join(__dirname, "downloadSelectedSecrets.js");
        let tr = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        assert(tr.succeeded, "Should have succeeded");
        assert(tr.stdout.indexOf("KeyVaultNameLabel RmCdpKeyVault") > 0, "KeyVaultNameLabel RmCdpKeyVault");
        assert(tr.stdout.indexOf("set SYSTEM_UNSAFEALLOWMULTILINESECRET=true") > 0, "set SYSTEM_UNSAFEALLOWMULTILINESECRET=true");
        assert(tr.stdout.indexOf("Downloading all secrets from subscriptionId: sId, vault: RmCdpKeyVault") < 0, "Should not downloading all secrets");
        assert(tr.stdout.indexOf("keyVaultClient.getSecrets is called") < 0, "keyVaultClient.getSecrets should not be called");
        assert(tr.stdout.indexOf("NumberOfSecretsFound RmCdpKeyVault") < 0, "NumberOfSecretsFound RmCdpKeyVault should not be there");

        assert(tr.stdout.indexOf("getSecretValue is called for secret1") > 0, "getSecretValue is called for secret1");
        assert(tr.stdout.indexOf("getSecretValue is called for secret2") > 0, "getSecretValue is called for secret2");
        assert(tr.stdout.indexOf("getSecretValue is called for secret3/versionIdentifierGuid") > 0, "getSecretValue is called for secret3/versionIdentifierGuid");

        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret1;isOutput=false;issecret=true;]secret1-value") > 0, "##vso[task.setvariable variable=secret1;isOutput=false;issecret=true;]secret1-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret2;isOutput=false;issecret=true;]secret2-value") > 0, "##vso[task.setvariable variable=secret2;isOutput=false;issecret=true;]secret2-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret3;isOutput=false;issecret=true;]secret3/versionIdentifierGuid-value") > 0, "##vso[task.setvariable variable=secret3;isOutput=false;issecret=true;]secret3/versionIdentifierGuid-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret3/versionIdentifierGuid;isOutput=false;issecret=true;]secret3/versionIdentifierGuid-value") > 0, "##vso[task.setvariable variable=secret3/versionIdentifierGuid;isOutput=false;issecret=true;]secret3/versionIdentifierGuid-value");
        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret5_%AZP253B;isOutput=false;issecret=true;]secret5_%AZP253B-value") > 0, "##vso[task.setvariable variable=secret5_%AZP253B;isOutput=false;issecret=true;]secret5_%AZP253B-value");

        assert(tr.stdout.indexOf("##vso[task.setvariable variable=secret4;isOutput=false;issecret=true;]secret4-value") < 0, "secret4 value should not be set");
    });

    it("Task fails if key vault name is not specified", async () => {
        let tp = path.join(__dirname, "downloadSecretsWithoutKeyVault.js");
        let tr = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        assert(tr.failed, "Should have failed");
        assert(tr.stdout.indexOf("Error: Input required: KeyVaultName") > 0, "Error: Input required: KeyVaultName");
    });

    it("Task fails if secret filter is not specified", async () => {
        let tp = path.join(__dirname, "downloadSecretsWithoutSecrets.js");
        let tr = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        assert(tr.failed, "Should have failed");
        assert(tr.stdout.indexOf("Error: Input required: SecretsFilter") > 0, "Error: Input required: SecretsFilter");
    });
});
