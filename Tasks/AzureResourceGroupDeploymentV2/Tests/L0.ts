'use strict';

const assert = require('assert');
const ttm = require('azure-pipelines-task-lib/mock-test');
const path = require('path');
const fs = require('fs');

import { runSanitizeTests } from './sanitizeTests';
import { runAgentCompatibilityTests } from './agentCompatibilityTests';
import { parseAgentCommands, tryParseAgentCommand } from './agentCommandParser';

function setResponseFile(name) {
    process.env['MOCK_RESPONSES'] = path.join(__dirname, name);
}

describe('Azure Resource Group Deployment', function () {
    this.timeout(30000);

    describe('Logging command sanitization', runSanitizeTests);
    describe('Agent compatibility', runAgentCompatibilityTests);

    describe('Percent decoding output compatibility', () => {
        const cases = [
            { value: undefined, decodes: true },
            { value: '', decodes: true },
            { value: 'true', decodes: true },
            { value: '1', decodes: true },
            { value: '$true', decodes: true },
            { value: 'false', decodes: false },
            { value: ' true ', decodes: false },
            { value: '   ', decodes: false }
        ];
        for (const flagEnabled of [false, true]) {
            for (const testCase of cases) {
                it(`Preserves percent outputs with FF=${flagEnabled} and DECODE_PERCENTS=${JSON.stringify(testCase.value)}`, async () => {
                    const settings: { [name: string]: string | undefined } = {
                        csmFile: 'CSM.json',
                        csmParametersFile: 'CSM.json',
                        deploymentOutputs: 'someVar',
                        percentDeploymentOutputs: 'true',
                        useWithoutJSON: 'false',
                        agentVersion: '3.245.0',
                        DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES: String(flagEnabled),
                        DISTRIBUTEDTASK_TASKS_DISABLEARMTEMPLATELOGSANITIZATION: 'false',
                        DECODE_PERCENTS: testCase.value
                    };
                    const originalValues = Object.keys(settings).map(name => [name, process.env[name]]);
                    let tr;
                    try {
                        for (const name of Object.keys(settings)) {
                            if (settings[name] === undefined) {
                                delete process.env[name];
                            } else {
                                process.env[name] = settings[name];
                            }
                        }
                        tr = new ttm.MockTestRunner(path.join(__dirname, 'createOrUpdate.js'));
                        await tr.runAsync();
                        assert(tr.succeeded, "Should have succeeded");
                        const commands = tr.stdout.split(/\r?\n/)
                            .map(line => tryParseAgentCommand(line, testCase.decodes))
                            .filter(command => command && command.area === 'task' && command.event === 'setvariable');
                        const individual = commands.find(command => command.properties.variable === 'someVar.percent%name.value');
                        assert(individual, 'the declared percent-containing variable name should be preserved');
                        assert.strictEqual(individual.data, '"https://host/a%20b"', 'the percent in the value should round-trip');
                        const aggregate = commands.find(command => command.properties.variable === 'someVar');
                        assert(aggregate, 'the aggregate output should be published');
                        assert.deepStrictEqual(JSON.parse(aggregate.data), {
                            'percent%name': { type: 'string', value: 'https://host/a%20b' }
                        }, 'the aggregate output should preserve the percent characters');
                        const warned = parseAgentCommands(tr.stdout)
                            .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
                        assert.strictEqual(
                            warned.some(cmd => cmd.data.indexOf("loc_mock_SafeOutputVariablesPercentDecodingDisabled") >= 0),
                            flagEnabled && !testCase.decodes,
                            'only enabled, incompatible configurations should emit a fallback warning');
                        assert(
                            !warned.some(cmd => cmd.data.indexOf("loc_mock_OutputVariableNameChanged") >= 0),
                            'an ordinary percent should not trigger a rename warning');
                        assert.strictEqual(
                            tr.stdout.includes('variable=someVar.percent%AZP25name.value;]'),
                            flagEnabled && testCase.decodes,
                            'compatible flag-on runs should retain the safe command writer');
                    } catch (error) {
                        if (tr) {
                            console.log("STDERR", tr.stderr);
                            console.log("STDOUT", tr.stdout);
                        }
                        throw error;
                    } finally {
                        for (const [name, value] of originalValues) {
                            if (value === undefined) {
                                delete process.env[name];
                            } else {
                                process.env[name] = value;
                            }
                        }
                    }
                });
            }
        }
    });

    describe('Filename diagnostic compatibility', () => {
        for (const disabled of [undefined, 'false', 'true']) {
            for (const filename of [
                "deployment O'Brien [west];25%.json",
                'deployment##vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]value.json'
            ]) {
                const unsafe = filename.includes('##vso[');
                it(`Should handle ${unsafe ? 'command-shaped' : 'ordinary'} filename errors with kill switch ${disabled}`, async () => {
                    const settings = {
                        csmFile: 'diagnosticFiles',
                        csmParametersFile: '',
                        deploymentOutputs: '',
                        TEST_ARM_DIAGNOSTIC_FILENAME: filename,
                        DISTRIBUTEDTASK_TASKS_DISABLEARMTEMPLATELOGSANITIZATION: disabled
                    };
                    const saved = Object.keys(settings).map(key => [key, process.env[key]]);
                    try {
                        for (const key of Object.keys(settings)) {
                            if (settings[key] === undefined) { delete process.env[key]; }
                            else { process.env[key] = settings[key]; }
                        }
                        const runner = new ttm.MockTestRunner(path.join(__dirname, 'createOrUpdate.js'));
                        runner.nodePath = process.execPath;
                        await runner.runAsync();
                        assert.ok(runner.failed, 'Multiple matched files must still fail');
                        const complete = parseAgentCommands(runner.stdout)
                            .find(command => command.area === 'task' && command.event === 'complete');
                        assert.ok(complete, 'The task must report its result');
                        const displayed = unsafe && disabled !== 'true'
                            ? filename.replace('##vso[', '#vso[') : filename;
                        const file = path.join(__dirname, displayed);
                        assert.ok(complete.data === `Error: loc_mock_TemplateFilePatternMatchingMoreThanOneFile ${file},${file}`,
                            'The filename diagnostic must retain its legacy wording, prefix and ordinary characters');
                    } finally {
                        for (const [key, value] of saved) {
                            if (value === undefined) { delete process.env[key]; }
                            else { process.env[key] = value; }
                        }
                    }
                });
            }
        }
    });

    before(async () => {
        // Create required temp directories for tests
        const tempDir = "C:\\temp\\agent\\home\\temp";
        const sourcesDir = "C:\\temp\\agent\\home\\sources";
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }
        if (!fs.existsSync(sourcesDir)) {
            fs.mkdirSync(sourcesDir, { recursive: true });
        }
    });
    after(function () {
    });

    process.env['AGENT_HOMEDIRECTORY'] = process.env['AGENT_HOMEDIRECTORY'] || "C:\\temp\\agent\\home";
	process.env['BUILD_SOURCESDIRECTORY'] = process.env['BUILD_SOURCESDIRECTORY'] || "C:\\temp\\agent\\home\\sources",
	process.env['SYSTEM_DEFAULTWORKINGDIRECTORY'] = process.env['SYSTEM_DEFAULTWORKINGDIRECTORY'] || "C:\\temp\\agent\\home";
	process.env["AGENT_TEMPDIRECTORY"] = process.env["AGENT_TEMPDIRECTORY"] || "C:\\temp\\agent\\home\\temp";

// uncomment to get test traces
//	process.env['TASK_TEST_TRACE'] = "1";

    it("Successfully added Azure Pipelines Agent Extension on VM when option specified - Create or update RG", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "dummy";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") > 0, "Deployment group agent should have been added on all VMs");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("DGAgentHandlerMajorVersion") > 0, "Since agent major version has been upgraded, modify the task version and also in the loc string; both are in task.json.");
            assert(tr.stdout.indexOf("Copying VM tags") > 0, "Tags should be copied");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Task fails when incorrect PAT token endpoint is given - Create or update RG", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "IncorrectPat";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Should have failed");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been tried to be added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") <= 0, "TeamServicesAgent should not have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") > 0, "TeamServicesAgent should have been tried to be deleted from the VM, since the installation failed");
            assert(tr.stdout.indexOf("loc_mock_DeletionSucceeded") > 0, "TeamServicesAgent should have been deleted successfully");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Task fails when PAT service endpoint not of type Token is given  - Create or update RG", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "dummy";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Basic\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Should have failed");
            assert(tr.stdout.indexOf("loc_mock_OnlyTokenAuthAllowed") > 0, "TeamServicesAgent should not have been added on the VM");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Successfully removed failed extensions - Create or update RG", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "dummy_ProvisioningOfDeploymentGroupExtensionFailed";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Should have failed");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been tried to be added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") <= 0, "TeamServicesAgent should not have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") > 0, "TeamServicesAgent should have been tried to be deleted from the VM, since the installation failed");
            assert(tr.stdout.indexOf("loc_mock_DeletionSucceeded") > 0, "TeamServicesAgent should have been deleted successfully");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Did not add extensions if no vms present", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "noVMs";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") <= 0, "Deployment group agent should not have been added since there are no VMs");
            assert(tr.stdout.indexOf("Copying VM tags") <= 0, "Tags should not be copied since there are no VMs");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") <= 0, "TeamServicesAgent should not have been added since there are no VMs");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") <= 0, "TeamServicesAgent should not have been added since there are no VMs");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") <= 0, "VM details should not have been fetched since there are no VMs");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Started stopped vm and installed extension", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "StoppedVM";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") > 0, "Deployment group agent should have been added on all vms");
            assert(tr.stdout.indexOf("Copying VM tags") > 0, "Tags should be copied ");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been added");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") > 0, "TeamServicesAgent should have been added");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
            assert(tr.stdout.indexOf("VMStartFailed") <= 0, "");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Task Failed when a vm was transitioning", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "TransitioningVM";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Should have failed");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "virtualMachineExtensions.createOrUpdate function should not have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") <= 0, "Deployment group agent should not have been added on all vms");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_VMTransitioningSkipExtensionAddition") > 0, "VM is transitionin. Adding extension should be skipped and task aborted.");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") < 0, "TeamServicesAgent should not have been added on the VM. Task is supposed to abort before that.");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
            assert(tr.stdout.indexOf("VMStartFailed") <= 0, "");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Tags not copied when option not checked", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "dummy";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "false";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") > 0, "Deployment group agent should have been added on all VMs");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("Copying VM tags") <= 0, "Tags should not be copied because option is not checked");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Successfully added Azure Pipelines Agent Extension on VM - Select RG", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Select Resource Group";
        process.env["resourceGroupName"] = "dummy";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "a";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") > 0, "Deployment group agent should have been added on all VMs");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
            assert(tr.stdout.indexOf("Copying VM tags") > 0, "Tags should be copied");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Successfully added Azure Pipelines Agent Linux Extension on Linux VM", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "NonWindowsVM";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMWithDGAgent";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "virtualMachineExtensions.createOrUpdate  function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") > 0, "Deployment group agent should have been added on all VMs");
            assert(tr.stdout.indexOf("Copying VM tags") > 0, "Tags should be copied");
            assert(tr.stdout.indexOf("loc_mock_AddExtension") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") > 0, "TeamServicesAgent should have been added on the VM");
            assert(tr.stdout.indexOf("loc_mock_VMDetailsFetchSucceeded") > 0, "VM details should have been fetched");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Did not add Azure Pipelines Agent Extension on VM when option not specified", async () => {
        let tp = path.join(__dirname, "addVSTSExtension.js");
        process.env["action"] = "Create Or Update Resource Group";
        process.env["resourceGroupName"] = "dummy";
        process.env["enableDeploymentPrerequisites"] = "ConfigureVMwithWinRM";
        process.env["copyAzureVMTags"] = "true";
        process.env["outputVariable"] = "";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_DGAgentAddedOnAllVMs") <= 0, "Deployment group agent should not have been added on all VMs");
            assert(tr.stdout.indexOf("Copying VM tags") <= 0, "Tags should not be copied");
            assert(tr.stdout.indexOf("loc_mock_AddingExtensionSucceeded") <= 0, "TeamServicesAgent should not have been added on the VM, since option was not specified");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Successfully deleted Azure Pipelines Agent Extension on VM - Delete VMs", async () => {
        let tp = path.join(__dirname, "deleteVSTSExtension.js");
        process.env["action"] = "Delete";
        process.env["resourceGroupName"] = "NonWindowsVM";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") > 0, "virtualMachineExtensions.deleteMethod function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("virtualMachines.deleteMethod is called") > 0, "Should have deleted VM");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") > 0, "Deployment group agent should have been tried to be deleted from VM");
            assert(tr.stdout.indexOf("loc_mock_DeletionSucceeded") > 0, "Deployment group agent should have been deleted from VM");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Successfully deleted Azure Pipelines Agent Extension on VM - Delete RG", async () => {
        let tp = path.join(__dirname, "deleteVSTSExtension.js");
        process.env["action"] = "DeleteRG";
        process.env["resourceGroupName"] = "NonWindowsVM";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") > 0, "virtualMachineExtensions.deleteMethod function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentDeletedFromAllVMs") > 0, "Deployment group agent should have been deleted from all VMs");
            assert(tr.stdout.indexOf("resourceGroup.deleteMethod is called") > 0, "Task should have called resourceGroup.deleteMethod function from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") > 0, "Deployment group agent should have started to be deleted from VM");
            assert(tr.stdout.indexOf("loc_mock_DeletionSucceeded") > 0, "Deployment group agent should have been deleted from VM");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Did not delete extensions if no vms present - Delete VMs", async () => {
        let tp = path.join(__dirname, "deleteVSTSExtension.js");
        process.env["action"] = "Delete";
        process.env["resourceGroupName"] = "noVMs";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") <= 0, "virtualMachineExtensions.deleteMethod function should not have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentDeletedFromAllVMs") <= 0, "Deployment group agent should not have been deleted since there are no VMs");
            assert(tr.stdout.indexOf("loc_mock_VM_Delete") <= 0, "Should not have deleted VM since no vms present");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") <= 0, "Should not have tried to deleted extension since no vms are present");
            assert(tr.stdout.indexOf("virtualMachines.deleteMethod is called") <= 0, "Should not have called virtualMachines.deleteMethod function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Did not delete extensions on stopped vm but vm got deleted- Delete VMs", async () => {
        let tp = path.join(__dirname, "deleteVSTSExtension.js");
        process.env["action"] = "Delete";
        process.env["resourceGroupName"] = "StoppedVM";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") > 0, "virtualMachineExtensions.deleteMethod function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentDeletedFromAllVMs") <= 0, "Deployment group agent should not have been deleted from all VMs");
            assert(tr.stdout.indexOf("loc_mock_VM_Delete") > 0, "Should have deleted VM");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") > 0, "Should have tried to deleted extension");
            assert(tr.stdout.indexOf("loc_mock_DeleteAgentManually") > 0, "Deletion warning should have been prompted");
            assert(tr.stdout.indexOf("virtualMachines.deleteMethod is called") > 0, "Should have called virtualMachines.deleteMethod function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it("Did not delete extensions if no vms present - Delete RG", async () => {
        let tp = path.join(__dirname, "deleteVSTSExtension.js");
        process.env["action"] = "DeleteRG";
        process.env["resourceGroupName"] = "noVMs";
        process.env["outputVariable"] = "";
        process.env["ENDPOINT_AUTH_PatEndpoint"] = "{\"parameters\":{\"apitoken\":\"PAT\"},\"scheme\":\"Token\"}";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") <= 0, "virtualMachineExtensions.deleteMethod function should not have been called from azure-sdk");
            assert(tr.stdout.indexOf("loc_mock_DGAgentDeletedFromAllVMs") <= 0, "Deployment group agent should not have been deleted since there are not vms");
            assert(tr.stdout.indexOf("loc_mock_DeleteExtension") <= 0, "Should not have tried to deleted extension since no vms are present");
            assert(tr.stdout.indexOf("resourceGroup.deleteMethod is called") > 0, "Delete Resource Group function should have been called");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Successfully triggered createOrUpdate deployment', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf("set ") < 0, "deploymentsOutput should not have been updated");
            assert(tr.stdout.indexOf("properly sanitized") > 0, "Parameters should have been sanitized");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Preserves legacy deployment output commands when the feature flag is disabled', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["regularDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "false";
        process.env["agentVersion"] = "2.181.2";
        process.env["DECODE_PERCENTS"] = "false";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("properly sanitized") > 0, "Parameters should have been sanitized");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
            assert(tr.stdout.indexOf('##vso[task.setvariable variable=someVar.safeOutput.type;]"string"') >= 0, "individual deploymentOutput should use the legacy command format");
            assert(tr.stdout.indexOf("##vso[task.setvariable variable=someVar;]") >= 0, "deploymentsOutput should have been updated");
            assert(tr.stdout.indexOf("loc_mock_SafeOutputVariablesAgentTooOld") < 0, "the disabled feature should not check the agent version");
            assert(tr.stdout.indexOf("loc_mock_SafeOutputVariablesPercentDecodingDisabled") < 0, "the disabled feature should not check percent decoding");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["regularDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
            delete process.env["agentVersion"];
            delete process.env["DECODE_PERCENTS"];
        }
    });
    it('Warns when the aggregate deployment output name changes under the safe format', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "a]b";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=a%5Db;]{}") >= 0)[0];
            assert(emitted, "expected the aggregate output variable to use the safe format");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the aggregate output command should parse");
            assert.strictEqual(parsed.properties.variable, "a]b", "the aggregate name should round-trip intact");
            assert.strictEqual(parsed.data, "{}", "the empty outputs object should be preserved");
            const warned = parseAgentCommands(tr.stdout)
                .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
            assert(
                warned.some(cmd => cmd.data.indexOf("loc_mock_OutputVariableNameChanged a]b") >= 0),
                "expected a warning naming the changed aggregate output variable");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout);
            throw error;
        }
        finally {
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Round-trips literal percent characters in output names and values', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["percentDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("variable=someVar.percent%AZP25name.value;]") >= 0)[0];
            assert(emitted, "expected literal percent characters to be escaped during transport");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the percent output command should parse");
            assert.strictEqual(parsed.properties.variable, "someVar.percent%name.value", "the percent in the name should round-trip");
            assert.strictEqual(parsed.data, '"https://host/a%20b"', "the percent in the value should round-trip");
            assert(tr.stdout.indexOf("loc_mock_OutputVariableNameChanged") < 0, "an ordinary percent should not trigger a compatibility warning");
        }
        finally {
            delete process.env["percentDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Preserves legacy unescape tokens literally and warns about the changed name', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["legacyTokenDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("variable=someVar.a%AZP255Db.value;]") >= 0)[0];
            assert(emitted, "expected the leading percent in the legacy token to be escaped");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the legacy-token output command should parse");
            assert.strictEqual(parsed.properties.variable, "someVar.a%5Db.value", "the token spelling in the name should remain literal");
            assert.strictEqual(parsed.data, '"value%3B%0D%0A%AZP25"', "token spellings in the value should remain literal");
            const warned = parseAgentCommands(tr.stdout)
                .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
            assert(warned.some(cmd => cmd.data.indexOf("someVar.a%5Db.value") >= 0), "expected a compatibility warning for the changed name");
        }
        finally {
            delete process.env["legacyTokenDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Escapes ARM output names before creating deployment output variables', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["specialCharacterDeploymentOutputs"] = "true";
        process.env["useWithoutJSON"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            assert(
                tr.stdout.indexOf("variable=someVar.safe%3B%5D%0A##vso[task.setvariable variable=OUTPUT_VARIABLE_TEST_MARKER%3B%5Dconfirmed%0A##vso[task.setvariable variable=padding.type;") >= 0,
                "ARM output name should be escaped in the logging command");
            assert(
                tr.stdout.indexOf("\n##vso[task.setvariable variable=OUTPUT_VARIABLE_TEST_MARKER;]confirmed") < 0,
                "ARM output name should not inject a logging command");
            assert(
                tr.stdout.indexOf("loc_mock_AddedOutputVariable someVar.safe;] #vso[task.setvariable variable=OUTPUT_VARIABLE_TEST_MARKER;]confirmed #vso[task.setvariable variable=padding.type") >= 0,
                "ARM output name should be neutralized when included in informational logs");
            assert(
                tr.stdout.indexOf("harmless-marker%0A##vso[task.setvariable variable=OUTPUT_VALUE_TEST_MARKER;]confirmed") >= 0,
                "ARM output value should be escaped in the logging command");
            assert(
                tr.stdout.indexOf("\n##vso[task.setvariable variable=OUTPUT_VALUE_TEST_MARKER;]confirmed") < 0,
                "ARM output value should not inject a logging command");
            assert(
                tr.stdout.indexOf("##vso[task.setvariable variable=someVar;]") >= 0,
                "aggregate deploymentOutput should be updated");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["specialCharacterDeploymentOutputs"];
            delete process.env["useWithoutJSON"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Neutralizes an inline payload that contains no line break', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["inlinePayloadDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // The name keeps its ##vso[ text but loses the ; and ] that a command needs in
            // order to terminate, so the payload cannot close the surrounding command.
            assert(
                tr.stdout.indexOf("variable=someVar.safe##vso[task.setvariable variable=INLINE_NAME_MARKER%3B%5Dconfirmed.type;]") >= 0,
                "inline payload in the output name should be escaped in the logging command");
            // The agent honours the first marker on a line and treats the remainder as data,
            // so the property that matters is that no line parses into a command that sets
            // the payload's variables - not that the text never appears at all.
            const executed = parseAgentCommands(tr.stdout);
            const injected = executed.filter(cmd =>
                cmd.properties.variable === "INLINE_NAME_MARKER" || cmd.properties.variable === "INLINE_VALUE_MARKER");
            assert.strictEqual(injected.length, 0, "inline payload must not produce an executable logging command");
            // The informational log line is sanitized instead, which reduces the marker to a
            // single # so the agent's parser cannot see it.
            assert(
                tr.stdout.indexOf("loc_mock_AddedOutputVariable someVar.safe#vso[task.setvariable variable=INLINE_NAME_MARKER;]confirmed.type") >= 0,
                "inline payload should be neutralized in the informational log line");
            // Round-trip the emitted command through the agent's parser: the escaping has to
            // be lossless, and the payload has to come back as an inert variable name.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.safe") >= 0 && line.indexOf(".type;]") > 0)[0];
            assert(emitted, "expected a setvariable command for the payload output");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(parsed.area + '.' + parsed.event, "task.setvariable", "only one command should be parsed from the line");
            assert.strictEqual(
                parsed.properties.variable,
                'someVar.safe##vso[task.setvariable variable=INLINE_NAME_MARKER;]confirmed.type',
                "output name should survive escaping unchanged");
            // The value travels as the command's data. useWithoutJSON is deliberately left
            // unset here, so this also pins the default JSON.stringify formatting: a change
            // in quoting would otherwise slip through the checks above unnoticed.
            const emittedValue = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.safe") >= 0 && line.indexOf(".value;]") > 0)[0];
            assert(emittedValue, "expected a setvariable command for the payload output value");
            const parsedValue = tryParseAgentCommand(emittedValue);
            assert(parsedValue, "the emitted value line should parse as a command");
            assert.strictEqual(
                parsedValue.properties.variable,
                'someVar.safe##vso[task.setvariable variable=INLINE_NAME_MARKER;]confirmed.value',
                "output name should survive escaping unchanged on the value command");
            assert.strictEqual(
                parsedValue.data,
                '"harmless##vso[task.setvariable variable=INLINE_VALUE_MARKER;]confirmed"',
                "output value should round-trip as inert JSON data");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["inlinePayloadDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Neutralizes a payload carried by a nested output key', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["nestedPayloadDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // The recursive walk reaches keys below the output root, so a payload nested two
            // levels down has to be escaped on exactly the same terms as a top-level one.
            const executed = parseAgentCommands(tr.stdout);
            const injected = executed.filter(cmd => cmd.properties.variable === "NESTED_NAME_MARKER");
            assert.strictEqual(injected.length, 0, "nested payload must not produce an executable logging command");
            assert(
                tr.stdout.indexOf("variable=NESTED_NAME_MARKER%3B%5Dconfirmed;]") >= 0,
                "nested payload should be escaped in the logging command");
            assert(
                tr.stdout.indexOf("loc_mock_AddedOutputVariable someVar.safeParent.value.evil;] #vso[task.setvariable variable=NESTED_NAME_MARKER;]confirmed") >= 0,
                "nested payload should be neutralized in the informational log line");
            // The nested key must still round-trip to the exact name the template declared,
            // including the line break it contains.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.safeParent.value.evil") >= 0)[0];
            assert(emitted, "expected a setvariable command for the nested output");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(
                parsed.properties.variable,
                'someVar.safeParent.value.evil;]\n##vso[task.setvariable variable=NESTED_NAME_MARKER;]confirmed',
                "nested output name should survive escaping unchanged");
            assert.strictEqual(parsed.data, '"nested-payload-value"', "nested output value should be preserved");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["nestedPayloadDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Pins the legacy truncation of an output name that contains a closing bracket', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["bracketNameDeploymentOutputs"] = "true";
        delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // With the feature disabled the command is hand-built, so a bracket inside the
            // name terminates it early: the agent sets a truncated variable and treats the
            // rest of the name as data. That is pre-existing behaviour, pinned here so the
            // difference the escaped path introduces stays visible during the rollout.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.a") >= 0 && line.indexOf("b.value") >= 0)[0];
            assert(emitted, "expected a setvariable command for the bracketed output value");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(parsed.properties.variable, "someVar.a", "legacy name is truncated at the bracket");
            assert.strictEqual(parsed.data, 'b.value;]"bracket-value"', "the remainder of the name leaks into the data");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["bracketNameDeploymentOutputs"];
        }
    });
    it('Preserves an output name that contains a closing bracket', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["bracketNameDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // Escaping the bracket repairs the truncation above: the variable now carries the
            // name the template declared, and the value is no longer polluted by it. Callers
            // that referenced the truncated name will see it change once the flag is enabled.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.a%5Db.value") >= 0)[0];
            assert(emitted, "expected a setvariable command for the bracketed output value");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(parsed.properties.variable, "someVar.a]b.value", "the bracketed name round-trips intact");
            assert.strictEqual(parsed.data, '"bracket-value"', "the value is no longer polluted by the name");
            // A name the legacy format would have truncated has to raise a migration warning,
            // so the rename is visible in the log during the staged rollout instead of
            // silently changing which variable downstream steps resolve.
            const warned = parseAgentCommands(tr.stdout)
                .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
            assert(
                warned.some(cmd => cmd.data.indexOf("someVar.a]b.value") >= 0),
                "expected a warning naming the changed output variable");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
        finally {
            delete process.env["bracketNameDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
        }
    });
    it('Keeps the previous format when the agent cannot decode percent escaping', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["bracketNameDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        process.env["agentVersion"] = "2.183.0";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // An agent below 2.184.0 hands the caller the raw %AZP25 sequence instead of a '%',
            // so the task keeps the previous format rather than publishing a corrupted name.
            // The pipeline keeps working and the log explains why the safe format was skipped.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.a") >= 0 && line.indexOf("b.value") >= 0)[0];
            assert(emitted, "expected a setvariable command for the bracketed output value");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(parsed.properties.variable, "someVar.a", "the previous format is still in use");
            const warned = parseAgentCommands(tr.stdout)
                .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
            assert(
                warned.some(cmd => cmd.data.indexOf("loc_mock_SafeOutputVariablesAgentTooOld") >= 0),
                "expected a warning naming the unsupported agent version");
            assert(
                !warned.some(cmd => cmd.data.indexOf("loc_mock_OutputVariableNameChanged") >= 0),
                "no rename warning applies while the previous format is in use");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout);
            throw error;
        }
        finally {
            delete process.env["bracketNameDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
            delete process.env["agentVersion"];
        }
    });
    it('Keeps the previous format when percent decoding is turned off', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["bracketNameDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        process.env["DECODE_PERCENTS"] = "false";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            // A current agent still leaves %AZP25 alone when this variable turns decoding off,
            // so the same fallback applies.
            const emitted = tr.stdout.split(/\r?\n/)
                .filter(line => line.indexOf("##vso[task.setvariable variable=someVar.a") >= 0 && line.indexOf("b.value") >= 0)[0];
            assert(emitted, "expected a setvariable command for the bracketed output value");
            const parsed = tryParseAgentCommand(emitted);
            assert(parsed, "the emitted line should parse as a command");
            assert.strictEqual(parsed.properties.variable, "someVar.a", "the previous format is still in use");
            const warned = parseAgentCommands(tr.stdout)
                .filter(cmd => cmd.area + '.' + cmd.event === "task.issue" && cmd.properties.type === "warning");
            assert(
                warned.some(cmd => cmd.data.indexOf("loc_mock_SafeOutputVariablesPercentDecodingDisabled") >= 0),
                "expected a warning naming the variable that disabled decoding");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout);
            throw error;
        }
        finally {
            delete process.env["bracketNameDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
            delete process.env["DECODE_PERCENTS"];
        }
    });
    it('Prioritizes the old-agent warning when both compatibility checks fail', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        process.env["deploymentOutputs"] = "someVar";
        process.env["regularDeploymentOutputs"] = "true";
        process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"] = "true";
        process.env["agentVersion"] = "2.183.0";
        process.env["DECODE_PERCENTS"] = "false";
        let tr = new ttm.MockTestRunner(tp);
        try {
            await tr.runAsync();
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf('##vso[task.setvariable variable=someVar.safeOutput.type;]"string"') >= 0, "the legacy format should be used");
            assert(tr.stdout.indexOf("loc_mock_SafeOutputVariablesAgentTooOld") >= 0, "the old-agent warning should be emitted");
            assert(tr.stdout.indexOf("loc_mock_SafeOutputVariablesPercentDecodingDisabled") < 0, "only the primary incompatibility warning should be emitted");
        }
        finally {
            delete process.env["regularDeploymentOutputs"];
            delete process.env["DISTRIBUTEDTASK_TASKS_ENABLESAFEARMDEPLOYMENTOUTPUTVARIABLES"];
            delete process.env["agentVersion"];
            delete process.env["DECODE_PERCENTS"];
        }
    });
    it('Create or Update RG, failed on faulty CSM template file', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "faultyCSM.json";
        process.env["csmParametersFile"] = "faultyCSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Task should have failed");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") == -1, "Task should have failed before calling deployments.createOrUpdate function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Create or Update RG, succeeded on CSM template file with comments', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSMwithComments.json";
        process.env["csmParametersFile"] = "CSMwithComments.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Should have succeeded");
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") > 0, "deployments.createOrUpdate function should have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Selected Resource Group successfully', async () => {
        let tp = path.join(__dirname, 'selectResourceGroup.js');
        process.env["outputVariable"] = "output.variable.custom";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("set output.variable.custom") >= 0, "Should have written to the output variable.");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "Should have called networkInterfaces.list from azure-sdk");
            assert(tr.stdout.indexOf("publicIPAddresses.list is called") > 0, "Should have called publicIPAddresses.list from azure-sdk");
            assert(tr.stdout.indexOf("virtualMachines.list is called") > 0, "Should have called virtualMachines.list from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Selected Resource Group successfully in Azure Stack environment', async () => {
        let tp = path.join(__dirname, 'selectResourceGroup.js');
        process.env["outputVariable"] = "output.variable.custom";
        process.env["ENDPOINT_DATA_AzureRM_ENVIRONMENT"] = "AzureStack";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("set output.variable.custom") >= 0, "Should have written to the output variable.");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "Should have called networkInterfaces.list from azure-sdk");
            assert(tr.stdout.indexOf("publicIPAddresses.list is called") > 0, "Should have called publicIPAddresses.list from azure-sdk");
            assert(tr.stdout.indexOf("virtualMachines.list is called") > 0, "Should have called virtualMachines.list from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        } finally {
            delete process.env.ENDPOINT_DATA_AzureRM_ENVIRONMENT
        }
    });
    it('Select Resource Group neutralizes logging commands in the output variable name', async () => {
        let tp = path.join(__dirname, 'selectResourceGroup.js');
        process.env["outputVariable"] = "out ##vso[task.logissue type=error]injected";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            // The mock runner echoes the raw name in its own debug lines, so only a command at the start of a line counts as injected.
            assert(!/^##vso\[task\.logissue/m.test(tr.stdout), "Logging command in the output variable name should have been neutralized");
            assert(tr.stdout.indexOf("loc_mock_AddedToOutputVariable out #vso[task.logissue type=error]injected") >= 0, "Log message should contain the neutralized output variable name");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Select Resource Group failed on empty output Variable', async () => {
        let tp = path.join(__dirname, 'selectResourceGroup.js');
        process.env["outputVariable"] = "";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.failed, "Task should have failed");
            assert(tr.stdout.indexOf("loc_mock_OutputVariableShouldNotBeEmpty") > 0, "Should have logged the output variable requirement.");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    /* Disabled due to intermittently failing (timing out) during CI:
            Azure Resource Group Deployment Deleted Resource Group:
            Error: timeout of 30000ms exceeded. Ensure the done() callback is being called in this test.

    it("Deleted Resource Group", async () => {
        let tp = path.join(__dirname, 'deleteResourceGroup.js');
        process.env["outputVariable"] = null;
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_DeletingResourceGroup") > 0, "Delete Resource Group function should have been called");
            assert(tr.stdout.indexOf("resourceGroup.deleteMethod is called") > 0, "Task should have called resourceGroup.deleteMethod function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    */
    it('Started VMs', async () => {
        let tp = path.join(__dirname, 'VMOperations.js');
        process.env["operation"] = "Start";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_VM_Start") > 0, "Should have started VM");
            assert(tr.stdout.indexOf("virtualMachines.start is called") > 0, "Should have called virtualMachines.start function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Stopped VMs', async () => {
        let tp = path.join(__dirname, 'VMOperations.js');
        process.env["operation"] = "Stop";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_VM_Stop") > 0, "Should have stopped VM");
            assert(tr.stdout.indexOf("virtualMachines.powerOff is called") > 0, "Should have called virtualMachines.powerOff function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Stopped VMs with deallocating', async () => {
        let tp = path.join(__dirname, 'VMOperations.js');
        process.env["operation"] = "StopWithDeallocate";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_VM_Deallocate") > 0, "Should have deallocated VM");
            assert(tr.stdout.indexOf("virtualMachines.deallocate is called") > 0, "Should have called virtualMachines.deallocate function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Restarted VMs', async () => {
        let tp = path.join(__dirname, 'VMOperations.js');
        process.env["operation"] = "Restart";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_VM_Restart") > 0, "Should have started VM");
            assert(tr.stdout.indexOf("virtualMachines.restart is called") > 0, "Should have called virtualMachines.restart function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Deleted VMs', async () => {
        let tp = path.join(__dirname, 'VMOperations.js');
        process.env["operation"] = "Delete";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loc_mock_VM_Delete") > 0, "Should have started VM");
            assert(tr.stdout.indexOf("virtualMachines.deleteMethod is called") > 0, "Should have called virtualMachines.deleteMethod function from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Vms doesnot have windows VM', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "NonWindowsVM";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("Enabling winrm for virtual machine") <= 0, "Should not enable winrm if the Operating System is not windows");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('No LB present, Vm Doesnot contain Custom Script Extension, Vm has no NSG', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionNotPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rule for the LB");
            assert(tr.stdout.indexOf("Enabling winrm for virtual machine") > 0, "Should add Custom Script Extension to the virual machine");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should try getting the extension on the virtual machine");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should call createOrUpdate of virtual Machine extensions");
            assert(tr.stdout.indexOf("Addition of extension completed for vm: customVM") > 0, "Should be able to add the extension");
            assert(tr.stdout.indexOf("Provisioning of CustomScriptExtension on vm customVM is in Succeeded State") > 0, "Provisioning of the Custom Script Extension should be in succeeded state");
            assert(tr.stdout.indexOf("Trying to add a network security group rule") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('1 LB 1 VM present, No Inbound Nat Rule Present', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBOneVM";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not try adding custom Script Extension as winrmHttps Listener is already enabled");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    //Assertion check
    it('1 LB 2 Vms present, No Inbound Nat Rules Present', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBTwoVMs";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not enable winrm as it is already present");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 1 VM present, Inbound Nat Rule Present but has no VM attached', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBOneVMInboundNatRulesPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not enable winrm as it is already present");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 2 VMs present, Inbound Nat Rule Present but has no VM attached', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBTwoVMsInboundNatRulesPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not enable winrm as it is already present");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 1 VM present, Inbound Nat Rule Present and has VM attached', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBOneVMInboundNatRulesPresentVMAttached";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not enable winrm as it is already present");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 2 Vms Present, Inbound Nat Rule Present and has VM attached', async () => {
        // VM has WinRMHttps Listener enabled, but no NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBTwoVMsInboundNatRulesPresentVMsAttached";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not enable winrm as it is already present");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('VM doesnot have WinRMHttps Listener enabled, but has no Nsg', async () => {
        // No LB present, No NSg
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionNotPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should get the status for Custom Script Extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should enable winrm Https Listener");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script Extension is present on the VM, status is succeeded, substatus is succeeded', async () => {
        //No LB
        //1 VM
        //No NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should get the list of all the Custom Script Extensions");
            assert(tr.stdout.indexOf("Custom Script extension is for enabling Https Listener on VM") > 0, "The present custom script extension should enable winrm Https Listener");
            assert(tr.stdout.indexOf("Validating the winrm configuration custom script extension status") > 0, "Should validate the substatus of the extension");
            assert(tr.stdout.indexOf("virtualMachines.get is called with options: { expand: 'instanceView' }") > 0, "Should try to get the substatus of the extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should not add Custom Script Extension");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script Extension is present on the VM , status is succeeded, substatus is failed', async () => {
        //No LB
        //1 VM
        //No NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionPresentInvalidSubstatus";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("Custom Script extension is for enabling Https Listener on VM") > 0, "The present custom script extension should enable winrm Https Listener");
            assert(tr.stdout.indexOf("Validating the winrm configuration custom script extension status") > 0, "Should validate the substatus of the extension present");
            assert(tr.stdout.indexOf("virtualMachines.get is called with options: { expand: 'instanceView' }") > 0, "Should try to get the substatus of the extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should add the extension");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script Extension is present on the VM, status is failed', async () => {
        //No LB
        //1 VM
        //No NSG
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionPresentProvisioningStateIsNotSucceeded";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "The extensions on the vm should be listed to get the extension of concern");
            assert(tr.stdout.indexOf("Custom Script extension is for enabling Https Listener on VM") > 0, "The present custom script extension should enable winrm Https Listener");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") > 0, "Should remove the extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should add the extension");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try adding NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('Vms have NSG', async () => {
        //No LB
        //1 VM
        //WinRMHttps Listener enabled
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionPresentNSGPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("Custom Script extension is for enabling Https Listener on VM") > 0, "The present custom script extension should enable winrm Https Listener");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") <= 0, "Should add the extension");
            assert(tr.stdout.indexOf("Validating the winrm configuration custom script extension status") > 0, "Should Validate the Custom Script Extension");
            assert(tr.stdout.indexOf("networkSecurityGroups.list is called") > 0, "Should list the Network Security Groups");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") > 0, "Shouldn't try to add NSG rule");
            assert(tr.stdout.indexOf("securityRules.get is called") > 0, "Should try to get the security rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script Extension present is not for enabling WinRMHttpsListener', async () => {
        // No LB
        // 1 VM, No Nsg
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionPresentWinRMHttpsListenerNotEnabled";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "The extensions on the vm should be listed to get the extension of concern");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should update the extension to enable WinrmHttps Listener");
            assert(tr.stdout.indexOf("networkSecurityGroups.list is called") > 0, "Should list the Network Security Groups");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") <= 0, "Shouldn't try to add NSG rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script is not present, VM has NSG associated', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "ExtensionNotPresentNSGPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("Updating the load balancers with the appropriate Inbound Nat rules") <= 0, "Shouldn't add Inbound Nat Rules to the LB");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") <= 0, "LoadBalancers.createOrUpdate should not have been called");
            assert(tr.stdout.indexOf("Updating the NIC of the concerned vms") <= 0, "The NIC of the VMs should not be updated");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should add the extension");
            assert(tr.stdout.indexOf("networkSecurityGroups.list is called") > 0, "Should list the Network Security Groups");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") > 0, "Shouldn't try to add NSG rule");
            assert(tr.stdout.indexOf("securityRules.get is called") > 0, "Should try to get the security rule");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 1 VM, WinRM Custom Script extension is not present, VM has NSG associated', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBOneVMExtensionNotPresentNSGPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should try to list all the Custom Script Extensions");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should enable winrm Https Listener");
            assert(tr.stdout.indexOf("networkSecurityGroups.list is called") > 0, "Should list the Network Security Groups");
            assert(tr.stdout.indexOf("securityRules.get is called") > 0, "Should try to get the security rule");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") > 0, "Should add NSG Rules");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('1 LB 2 Vms, WinRM Custom Script Extension is not present, VMs have NSG associated', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "OneLBTwoVMsExtensionNotPresentNSGPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("loadBalancers.list is called") > 0, "loadBalancers.list should have been called");
            assert(tr.stdout.indexOf("loadBalancers.createOrUpdate is called") > 0, "LoadBalancers.createOrUpdate should have been called");
            assert(tr.stdout.indexOf("networkInterfaces.list is called") > 0, "The network Interfaces of the vms should be listed");
            assert(tr.stdout.indexOf("networkInterfaces.createOrUpdate is called") > 0, "The network Interfaces of the vms should be updated with appropriate Inbound Nat Rules of LB");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should try to get the Custom Script Extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should enable winrm Https Listener");
            assert(tr.stdout.indexOf("networkSecurityGroups.list is called") > 0, "Should list the Network Security Groups");
            assert(tr.stdout.indexOf("securityRules.get is called") > 0, "Should try to get the security rule");
            assert(tr.stdout.indexOf("securityRules.createOrUpdate is called: Added rule Name VSO-Custom-WinRM-Https-Port to the security Group") > 0, "Should add NSG Rules");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });
    it('WinRM Custom Script Extension is not present, but some other CustomScriptExtension is present', async () => {
        let tp = path.join(__dirname, 'EnablePrereq.js');
        process.env["resourceGroupName"] = "SomeOtherCustomScriptExtensionPresent";
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();

        try {
            assert(tr.succeeded, "Task should have succeeded");
            assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > 0, "Should try to get the Custom Script Extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") > 0, "Should try to delete the already existing Custom Script extension");
            assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called") > 0, "Should enable winrm Https Listener");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('createOrUpdate deployment should fail when no template file is found', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSMNotThere.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(!tr.succeeded, "Should have failed");
            assert(tr.stdout.indexOf("TemplateFilePatternMatchingNoFile") > 0, "should have printed TemplateFilePatternMatchingNoFile")
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") < 0, "deployments.createOrUpdate function should not have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('createOrUpdate deployment should fail when multiple template files are found', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSMmultiple.json";
        process.env["csmParametersFile"] = "CSM.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(!tr.succeeded, "Should have failed");
            assert(tr.stdout.indexOf("TemplateFilePatternMatchingMoreThanOneFile") > 0, "should have printed TemplateFilePatternMatchingMoreThanOneFile")
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") < 0, "deployments.createOrUpdate function should not have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('createOrUpdate deployment should fail when no parameter file is found', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSMNotThere.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(!tr.succeeded, "Should have failed");
            assert(tr.stdout.indexOf("TemplateParameterFilePatternMatchingNoFile") > 0, "should have printed TemplateParameterFilePatternMatchingNoFile")
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") < 0, "deployments.createOrUpdate function should not have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

    it('createOrUpdate deployment should fail when multiple template files are found', async () => {
        let tp = path.join(__dirname, 'createOrUpdate.js');
        process.env["csmFile"] = "CSM.json";
        process.env["csmParametersFile"] = "CSMmultiple.json";
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        try {
            assert(!tr.succeeded, "Should have failed");
            assert(tr.stdout.indexOf("TemplateParameterFilePatternMatchingMoreThanOneFile") > 0, "should have printed TemplateFilePatternMatchingMoreThanOneFile")
            assert(tr.stdout.indexOf("deployments.createOrUpdate is called") < 0, "deployments.createOrUpdate function should not have been called from azure-sdk");
        }
        catch (error) {
            console.log("STDERR", tr.stderr);
            console.log("STDOUT", tr.stdout); throw error;
        }
    });

});



