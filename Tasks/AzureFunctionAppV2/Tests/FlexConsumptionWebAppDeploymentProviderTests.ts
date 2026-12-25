import * as assert from 'assert';

const { AzureRmWebAppDeploymentProvider } = require('../deploymentProvider/AzureRmWebAppDeploymentProvider');
const { AzureAppServiceUtilityExt } = require('../operations/AzureAppServiceUtilityExt');

/** A provider whose post-deployment step runs against a mock app service. */
function createProvider(isFlexConsumption: boolean, scmType: string) {
    const calls: { updatedConfigurations: any[], patchedMetadata: any[] } = { updatedConfigurations: [], patchedMetadata: [] };
    const appService: any = {
        getConfiguration: async () => ({ properties: { scmType: scmType, functionAppScaleLimit: 200 } }),
        updateConfiguration: async (configuration: any) => {
            calls.updatedConfigurations.push(configuration);
            // What a Flex Consumption site answers (#22254).
            throw new Error("Failed to update App service 'func-test' configuration. Error: BadRequest - The following site "
                + "configuration property (Site.SiteConfig.FunctionAppScaleLimit) for Flex Consumption sites is invalid. (CODE: 400)");
        },
        getMetadata: async () => ({ properties: {} }),
        patchMetadata: async (properties: any) => { calls.patchedMetadata.push(properties); },
        getSlot: () => 'production'
    };

    const taskParams: any = { isFlexConsumption: isFlexConsumption, Package: { getPath: () => __filename } };
    const provider: any = new AzureRmWebAppDeploymentProvider(taskParams);
    provider.appService = appService;
    provider.appServiceUtilityExt = new AzureAppServiceUtilityExt(appService);
    return { provider, calls };
}

describe('AzureFunctionAppV2 post-deployment configuration', function () {
    it('leaves the site configuration of a Flex Consumption app alone', async function () {
        const { provider, calls } = createProvider(true, 'None');

        await provider.PostDeploymentStep();

        assert.deepStrictEqual(calls.updatedConfigurations, []);
    });

    it('still records the pipeline details of a Flex Consumption app', async function () {
        const { provider, calls } = createProvider(true, 'VSTSRM');

        await provider.PostDeploymentStep();

        assert.deepStrictEqual(calls.updatedConfigurations, []);
        assert.strictEqual(calls.patchedMetadata.length, 1);
    });

    it('sets the SCM type of an app that is not Flex Consumption', async function () {
        const { provider, calls } = createProvider(false, 'None');

        await provider.PostDeploymentStep();

        assert.strictEqual(calls.updatedConfigurations.length, 1);
        assert.strictEqual(calls.updatedConfigurations[0].properties.scmType, 'VSTSRM');
    });
});
