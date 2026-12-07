'use strict';

import './windowsInvokerL0';
import { containsUnsupportedText, formatForLog, isLegacyLogOutputEnabled, neutralizeLogText, resetLegacyLogOutputEnabled } from '../operations/logOutput';

const assert = require('assert');
const ttm = require('azure-pipelines-task-lib/mock-test');
const tl = require('azure-pipelines-task-lib');
const path = require('path');
const taskLib = require('azure-pipelines-task-lib/task');

function setResponseFile(name) {
    process.env['MOCK_RESPONSES'] = path.join(__dirname, name);
}

function runValidations(validator: () => void, tr) {
    try {
        validator();
    }
    catch (error) {
        console.log("STDERR", tr.stderr);
        console.log("STDOUT", tr.stdout);
        throw error;
    }
}

describe('Azure VMSS Deployment', function () {
    this.timeout(30000);
    before((done) => {
        done();
    });
    after(function () {
    });

    process.env['AGENT_HOMEDIRECTORY'] = process.env['AGENT_HOMEDIRECTORY'] || "C:\\temp\\agent\\home";
    process.env['BUILD_SOURCESDIRECTORY'] = process.env['BUILD_SOURCESDIRECTORY'] || "C:\\temp\\agent\\home\\sources",
    process.env['SYSTEM_DEFAULTWORKINGDIRECTORY'] = process.env['SYSTEM_DEFAULTWORKINGDIRECTORY'] || "C:\\temp\\agent\\home";
    process.env["AGENT_TEMPDIRECTORY"] = process.env["AGENT_TEMPDIRECTORY"] || process.cwd();

    // uncomment to get test traces
    //	process.env['TASK_TEST_TRACE'] = "1";

    it("should fail closed when custom script arguments contain injection characters and the WI-75787 sanitizer is enabled (MSRC 129544)", async () => {
        process.env["_sanitizeArgsActivate_"] = "true";
        let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        delete process.env["_sanitizeArgsActivate_"];
        runValidations(() => {
            assert(tr.failed, "task should fail closed on unsafe custom script arguments");
            assert(tr.stdout.indexOf("loc_mock_ScriptArgsSanitized") > -1, "should surface the argument sanitization message");
        }, tr);
    });

    it("should fail closed when PowerShell custom script arguments contain a newline (CR/LF) and the WI-75787 sanitizer is enabled", async () => {
        process.env["_sanitizeArgsActivate_"] = "true";
        process.env["_crlfArgs_"] = "true";
        let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        delete process.env["_sanitizeArgsActivate_"];
        delete process.env["_crlfArgs_"];
        runValidations(() => {
            assert(tr.failed, "task should fail closed when arguments contain a newline statement separator");
            assert(tr.stdout.indexOf("loc_mock_ScriptArgsSanitized") > -1, "should surface the argument sanitization message");
        }, tr);
    });

    it("should fail closed when a PowerShell newline is preceded by a single backtick and the WI-75787 sanitizer is enabled", async () => {
        process.env["_sanitizeArgsActivate_"] = "true";
        process.env["_crlfBacktick1_"] = "true";
        let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        delete process.env["_sanitizeArgsActivate_"];
        delete process.env["_crlfBacktick1_"];
        runValidations(() => {
            assert(tr.failed, "task should fail closed when a backtick-preceded newline is present");
            assert(tr.stdout.indexOf("loc_mock_ScriptArgsSanitized") > -1, "should surface the argument sanitization message");
        }, tr);
    });

    it("should fail closed when a PowerShell newline is preceded by two backticks and the WI-75787 sanitizer is enabled", async () => {
        process.env["_sanitizeArgsActivate_"] = "true";
        process.env["_crlfBacktick2_"] = "true";
        let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        delete process.env["_sanitizeArgsActivate_"];
        delete process.env["_crlfBacktick2_"];
        runValidations(() => {
            assert(tr.failed, "task should fail closed when a double-backtick-preceded newline is present");
            assert(tr.stdout.indexOf("loc_mock_ScriptArgsSanitized") > -1, "should surface the argument sanitization message");
        }, tr);
    });

    it("should pass sanitizer-safe custom script arguments verbatim without doubling backticks when the WI-75787 sanitizer is enabled", async () => {
        process.env["_sanitizeArgsActivate_"] = "true";
        process.env["_safeArgs_"] = "true";
        process.env["existingExtensionName"] = "extensionNameTest";
        let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
        let tr = new ttm.MockTestRunner(tp);
        await tr.runAsync();
        delete process.env["_sanitizeArgsActivate_"];
        delete process.env["_safeArgs_"];
        delete process.env["existingExtensionName"];
        runValidations(() => {
            assert(tr.succeeded, "task should succeed when custom script arguments are sanitizer-safe");
            assert(tr.stdout.indexOf("-scriptArgs 'a`;b'") > -1, "backtick-escaped separator should be passed verbatim");
            assert(tr.stdout.indexOf("a``;b") === -1, "backtick should not be doubled when the sanitizer is enabled");
        }, tr);
    });

    describe('log output handling', function () {
        const commandText = '##vso[task.setvariable variable=vmssLogOutputTest]x';
        const logOutputKeys = ['_logOutputScriptsDir_', '_logOutputImageUrl_', '_logOutputVmssName_', '_logOutputSubscriptionId_', '_legacyLogOutput_', '_doNotArchive_', '_protocolAction_', 'customScriptNotSpecified'];

        async function runWindowsAgentMock(env: { [key: string]: string }) {
            // Telemetry is only written when an agent version is available.
            const keys = logOutputKeys.concat(['AGENT_VERSION']);
            const saved: { [key: string]: string | undefined } = {};
            for (const key of keys) {
                saved[key] = process.env[key];
                delete process.env[key];
            }
            process.env['AGENT_VERSION'] = '4.0.0';
            Object.keys(env).forEach(key => process.env[key] = env[key]);
            try {
                let tr = new ttm.MockTestRunner(path.join(__dirname, "updateImageOnWindowsAgent.js"));
                await tr.runAsync();
                return tr;
            } finally {
                for (const key of keys) {
                    if (saved[key] === undefined) {
                        delete process.env[key];
                    } else {
                        process.env[key] = saved[key];
                    }
                }
            }
        }

        function hasCommandOutsideDebug(tr): boolean {
            return tr.stdout.split(/\r?\n/).some(line => line.indexOf('##vso[task.debug]') !== 0 && line.indexOf(commandText) > -1);
        }

        it("should reject a custom scripts directory that contains a logging command", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir' + commandText });
            runValidations(() => {
                assert(tr.failed, "task should fail");
                assert(tr.stdout.indexOf("loc_mock_InputContainsUnsupportedText customScriptsDirectory") > -1, "should name the rejected input");
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts") === -1, "should stop before archiving");
                assert(tr.stdout.indexOf('"rejectedInputCount":1') > -1, "should emit telemetry for the check");
                assert(!hasCommandOutsideDebug(tr), "input value should not be written to the output");
            }, tr);
        });

        it("should reject a custom scripts directory that contains a line break", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir\r\nnext' });
            runValidations(() => {
                assert(tr.failed, "task should fail");
                assert(tr.stdout.indexOf("loc_mock_InputContainsUnsupportedText customScriptsDirectory") > -1, "should name the rejected input");
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts") === -1, "should stop before archiving");
            }, tr);
        });

        it("should reject an image URL that contains a logging command when updating the image", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputImageUrl_': 'https://someurl/' + commandText });
            runValidations(() => {
                assert(tr.failed, "task should fail");
                assert(tr.stdout.indexOf("loc_mock_InputContainsUnsupportedText imageUrl") > -1, "should name the rejected input");
                assert(!hasCommandOutsideDebug(tr), "input value should not be written to the output");
            }, tr);
        });

        it("should not check the image URL when only configuring application startup", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputImageUrl_': 'https://someurl/' + commandText, '_protocolAction_': 'Configure application startup' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_InputContainsUnsupportedText") === -1, "image URL is not used by this action");
                assert(tr.stdout.indexOf('"rejectedInputCount":0') > -1, "should emit telemetry for the check");
            }, tr);
        });

        it("should not emit telemetry when no inputs need to be checked", async () => {
            let tr = await runWindowsAgentMock({ '_protocolAction_': 'Configure application startup', 'customScriptNotSpecified': 'true' });
            runValidations(() => {
                assert(tr.stdout.indexOf("InputValidationForLogOutput") === -1, "should not emit telemetry without inputs to check");
            }, tr);
        });

        it("should escape formatting prefixes in the archiving log line", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir##[group]x' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts C:\\some\\dir#[group]x") > -1, "directory should be logged with an escaped prefix");
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts C:\\some\\dir##[group]x") === -1, "directory should not be logged as is");
            }, tr);
        });

        it("should escape formatting prefixes in the copied script and upload log lines", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir##[group]x', '_doNotArchive_': 'true' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_CopiedInvokerScript C:\\some\\dir#[group]x") > -1, "copied script line should use an escaped prefix");
                assert(tr.stdout.indexOf("loc_mock_UploadingCustomScriptsBlobs C:\\some\\dir#[group]x") > -1, "upload line should use an escaped prefix");
                assert(tr.stdout.indexOf("loc_mock_CopiedInvokerScript C:\\some\\dir##[group]x") === -1, "copied script line should not be logged as is");
                assert(tr.stdout.indexOf("loc_mock_UploadingCustomScriptsBlobs C:\\some\\dir##[group]x") === -1, "upload line should not be logged as is");
            }, tr);
        });

        it("should escape formatting prefixes in the scale set name log line", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputVmssName_': 'testvmss##[group]x', '_logOutputSubscriptionId_': 'noVMSSs' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_NoVMSSFound testvmss#[group]x") > -1, "scale set name should be logged with an escaped prefix");
                assert(tr.stdout.indexOf("loc_mock_NoVMSSFound testvmss##[group]x") === -1, "scale set name should not be logged as is");
            }, tr);
        });

        it("should keep the previous log output when the legacy log output feature is enabled", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir##[group]x', '_legacyLogOutput_': 'true' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts C:\\some\\dir##[group]x") > -1, "directory should be logged as before");
                assert(tr.stdout.indexOf("InputValidationForLogOutput") === -1, "should not emit telemetry for the check");
            }, tr);
        });

        it("should not check inputs when the legacy log output feature is enabled", async () => {
            let tr = await runWindowsAgentMock({ '_logOutputScriptsDir_': 'C:\\some\\dir' + commandText, '_legacyLogOutput_': 'true' });
            runValidations(() => {
                assert(tr.stdout.indexOf("loc_mock_InputContainsUnsupportedText") === -1, "input should not be rejected");
                assert(tr.stdout.indexOf("loc_mock_ArchivingCustomScripts C:\\some\\dir" + commandText) > -1, "directory should be logged as before");
            }, tr);
        });
    });

    if (tl.osType().match(/^Win/)) {
        it("should succeed if vmss image updated successfully", async () => {
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            process.env["existingExtensionName"] = "extensionNameTest";
            await tr.runAsync();
            delete process.env["existingExtensionName"];
            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName 'cs.zip' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("storageAccounts.listKeys is called") > -1, "storage accounts should be listed");
                assert(tr.stdout.indexOf("blobService.uploadBlobs is called with source C:\\users\\temp\\vstsvmss12345 and dest vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension extensionNameTest") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/file1") > -1, "vm extension should use correct file1");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/folder2/file2") > -1, "vm extension should use correct file2");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should succeed if linux vmss image updated successfully", async () => {
            process.env["_vmssOsType_"] = "Linux";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_vmssOsType_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.tar.gz of compression type targz from C:\\some\\dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: ./customScriptInvoker.sh 'cs.tar.gz' './\"set V'\"'\"'a\\\`r\\\$.sh\"' '\"first '\"'\"'arg'\"'\"'\" seco\\`nd\\$arg'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("blobService.uploadBlobs is called with source C:\\users\\temp\\vstsvmss12345 and dest vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") == -1, "virtualMachineExtensions.deleteMethod function should not be called as no custom-script-linux extension is present");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss2 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/file1") > -1, "vm extension should use correct file1");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/folder2/file2") > -1, "vm extension should use correct file2");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg2, VMSS: testvmss2 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should fail if failed to update VMSS image", async () => {
            process.env["imageUpdateFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["imageUpdateFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_VMSSImageUpdateFailed") > -1, "VMSS image update should fail");
            }, tr);
        });

        it("should fail if failed to list VMSSs", async () => {
            process.env["vmssListFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["vmssListFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") == -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_VMSSListFetchFailed") > -1, "VMSS list should be failed");
            }, tr);
        });

        it("should fail if failed to get matching VMSS", async () => {
            process.env["noMatchingVmss"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["noMatchingVmss"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") == -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_FailedToGetRGForVMSS") > -1, "VMSS list should be failed");
            }, tr);
        });

        it("should skip image update and update extension if image is already up-to-date", async () => {
            process.env["imageUrlAlreadyUptoDate"] = "true";
            process.env["existingExtensionName"] = "extensionNameTest";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["imageUrlAlreadyUptoDate"] = undefined;
            delete process.env["existingExtensionName"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension extensionNameTest") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("VMSSImageAlreadyUptoDate") > -1, "message should point out that image is already upto date");
            }, tr);
        });

        it("should succeed even if listing old extensions fails", async () => {
            process.env["extensionListFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["extensionListFailed"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_GetVMSSExtensionsListFailed") > -1, "should warn about list failure");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should fail if installing extension fails", async () => {
            process.env["extensionInstallFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["extensionInstallFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension CustomScriptExtension") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") == -1, "virtualMachinesScaleSets.updateImage function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_SettingVMExtensionFailed") > -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });

        it("should not remove extension if existing extensions are not custom script extension", async () => {
            process.env["noExistingExtension"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["noExistingExtension"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called with resource testvmss1 and extension AzureVmssDeploymentTask") == -1, "virtualMachineExtensions.deleteMethod function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should update image but skip installing extension if image custom script is not specified", async () => {
            process.env["customScriptNotSpecified"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["customScriptNotSpecified"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") == -1, "virtualMachineExtensions.list function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension CustomScriptExtension") == -1, "virtualMachineExtensions.createOrUpdate function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "message should point out that image is already upto date");
            }, tr);
        });

        it("should use unarchived custom scripts if archiving fails", async () => {
            process.env["_archivingFails_"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_archivingFails_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName '' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptsArchivingFailed Error: Create archive failed with error - some error") > -1, "warning should be logged");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to coorect account and container");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should use unarchived custom scripts if skipArchivingCustomScripts input is true", async () => {
            process.env["_doNotArchive_"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_doNotArchive_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir with'quote") == -1, "archive should not be created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName '' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptsArchivingFailed") === -1, "archiving failure must not be logged when archiving is skipped");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to coorect account and container");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("should fail task if uploading custom scripts fails while listing keys", async () => {
            process.env["_listAccessKeysFailed_"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_listAccessKeysFailed_"];

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("loc_mock_UploadingToStorageBlobsFailed You need permission to list keys") > -1, "error should be logged");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });

        it("should fail task if uploading custom scripts fails", async () => {
            process.env["_uploadingFails_"] = "true";
            let tp = path.join(__dirname, "updateImageOnWindowsAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_uploadingFails_"];

            runValidations(() => {
                assert(tr.failed, "Should have succeeded");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("loc_mock_UploadingToStorageBlobsFailed Error while uploading blobs: some error") > -1, "error should be logged");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });
    } else {
        it("[nix] should succeed if vmss image updated successfully", async () => {
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            process.env["existingExtensionName"] = "extensionNameTest";
            await tr.runAsync();
            delete process.env["existingExtensionName"];
            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("Creating archive /users/temp/vstsvmss12345/cs.zip of compression type zip from /some/dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName 'cs.zip' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("storageAccounts.listKeys is called") > -1, "storage accounts should be listed");
                assert(tr.stdout.indexOf("blobService.uploadBlobs is called with source /users/temp/vstsvmss12345 and dest vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension extensionNameTest") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/file1") > -1, "vm extension should use correct file1");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/folder2/file2") > -1, "vm extension should use correct file2");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should succeed if linux vmss image updated successfully", async () => {
            process.env["_vmssOsType_"] = "Linux";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_vmssOsType_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("Creating archive /users/temp/vstsvmss12345/cs.tar.gz of compression type targz from /some/dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: ./customScriptInvoker.sh 'cs.tar.gz' './\"set V'\"'\"'a\\\`r\\\$.sh\"' '\"first '\"'\"'arg'\"'\"'\" seco\\`nd\\$arg'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("blobService.uploadBlobs is called with source /users/temp/vstsvmss12345 and dest vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to correct account and container");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called") == -1, "virtualMachineExtensions.deleteMethod function should not be called as no custom-script-linux extension is present");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss2 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/file1") > -1, "vm extension should use correct file1");
                assert(tr.stdout.indexOf("custom script: teststorage1.blob.core.windows.net/vststasks/100-12345/200/5/folder1/folder2/file2") > -1, "vm extension should use correct file2");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg2, VMSS: testvmss2 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should fail if failed to update VMSS image", async () => {
            process.env["imageUpdateFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["imageUpdateFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_VMSSImageUpdateFailed") > -1, "VMSS image update should fail");
            }, tr);
        });

        it("[nix] should fail if failed to list VMSSs", async () => {
            process.env["vmssListFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["vmssListFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") == -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_VMSSListFetchFailed") > -1, "VMSS list should be failed");
            }, tr);
        });

        it("[nix] should fail if failed to get matching VMSS", async () => {
            process.env["noMatchingVmss"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["noMatchingVmss"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") == -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_FailedToGetRGForVMSS") > -1, "VMSS list should be failed");
            }, tr);
        });

        it("[nix] should skip image update and update extension if image is already up-to-date", async () => {
            process.env["imageUrlAlreadyUptoDate"] = "true";
            process.env["existingExtensionName"] = "extensionNameTest";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["imageUrlAlreadyUptoDate"] = undefined;
            delete process.env["existingExtensionName"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension extensionNameTest") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("VMSSImageAlreadyUptoDate") > -1, "message should point out that image is already upto date");
            }, tr);
        });

        it("[nix] should succeed even if listing old extensions fails", async () => {
            process.env["extensionListFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["extensionListFailed"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called with resource testvmss1 and extension AzureVmssDeploymentTask") == -1, "virtualMachineExtensions.deleteMethod function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_GetVMSSExtensionsListFailed") > -1, "should warn about list failure");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should fail if installing extension fails", async () => {
            process.env["extensionInstallFailed"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["extensionInstallFailed"] = undefined;

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension CustomScriptExtension") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") == -1, "virtualMachinesScaleSets.updateImage function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_SettingVMExtensionFailed") > -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });

        it("[nix] should not remove extension if existing extensions are not custom script extension", async () => {
            process.env["noExistingExtension"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["noExistingExtension"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") > -1, "virtualMachineExtensions.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.deleteMethod is called with resource testvmss1 and extension AzureVmssDeploymentTask") == -1, "virtualMachineExtensions.deleteMethod function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension AzureVmssDeploymentTask") > -1, "virtualMachineExtensions.createOrUpdate function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called with RG: testrg1, VMSS: testvmss1 and imageurl : https://someurl") > -1, "virtualMachinesScaleSets.updateImage function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should update image but skip installing extension if image custom script is not specified", async () => {
            process.env["customScriptNotSpecified"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            process.env["customScriptNotSpecified"] = undefined;

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("virtualMachineScaleSets.list is called") > -1, "virtualMachineScaleSets.list function should have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachinesScaleSets.updateImage is called") > -1, "virtualMachinesScaleSets.updateImage function should not be called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.list is called") == -1, "virtualMachineExtensions.list function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("virtualMachineExtensions.createOrUpdate is called with resource testvmss1 and extension CustomScriptExtension") == -1, "virtualMachineExtensions.createOrUpdate function should not have been called from azure-sdk");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "message should point out that image is already upto date");
            }, tr);
        });

        it("[nix] should use unarchived custom scripts if archiving fails", async () => {
            process.env["_archivingFails_"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_archivingFails_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("Creating archive /users/temp/vstsvmss12345/cs.zip of compression type zip from /some/dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName '' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptsArchivingFailed Error: Create archive failed with error - some error") > -1, "warning should be logged");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to coorect account and container");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should use unarchived custom scripts if skipArchivingCustomScripts input is true", async () => {
            process.env["_doNotArchive_"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_doNotArchive_"];

            runValidations(() => {
                assert(tr.succeeded, "Should have succeeded");
                assert(tr.stdout.indexOf("Creating archive C:\\users\\temp\\vstsvmss12345\\cs.zip of compression type zip from C:\\some\\dir with'quote") == -1, "archive should not be created");
                assert(tr.stdout.indexOf("Invoker command: powershell ./100-12345/200/5/customScriptInvoker.ps1 -zipName '' -script '.\\\\\"\"\"de`$p``l o''y.ps1\"\"\"' -scriptArgs '\"\"\"first ''arg''\"\"\" seco``nd`$arg' -prefixPath '100-12345/200/5'") > -1, "invoker command should be correct");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptsArchivingFailed") === -1, "archiving failure must not be logged when archiving is skipped");
                assert(tr.stdout.indexOf("loc_mock_DestinationBlobContainer teststorage1.blob.core.windows.net/vststasks") > -1, "scripts should be uploaded to coorect account and container");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") > -1, "new extension should be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") > -1, "VMSS image should be updated");
            }, tr);
        });

        it("[nix] should fail task if uploading custom scripts fails", async () => {
            process.env["_listAccessKeysFailed_"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_listAccessKeysFailed_"];

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("Creating archive /users/temp/vstsvmss12345/cs.zip of compression type zip from /some/dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("loc_mock_UploadingToStorageBlobsFailed You need permission to list keys") > -1, "error should be logged");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });

        it("[nix] should fail task if uploading custom scripts fails", async () => {
            process.env["_uploadingFails_"] = "true";
            let tp = path.join(__dirname, "updateImageOnLinuxAgent.js");
            let tr = new ttm.MockTestRunner(tp);
            await tr.runAsync();
            delete process.env["_uploadingFails_"];

            runValidations(() => {
                assert(tr.failed, "Should have failed");
                assert(tr.stdout.indexOf("Creating archive /users/temp/vstsvmss12345/cs.zip of compression type zip from /some/dir") > -1, "archive should be correctly created");
                assert(tr.stdout.indexOf("loc_mock_UploadingToStorageBlobsFailed Error while uploading blobs: some error") > -1, "error should be logged");
                assert(tr.stdout.indexOf("loc_mock_CustomScriptExtensionInstalled") == -1, "new extension should not be installed");
                assert(tr.stdout.indexOf("loc_mock_UpdatedVMSSImage") == -1, "VMSS image should not be updated");
            }, tr);
        });
    }
});

describe('VMSS log output helper', function () {
    const flagKey = 'DISTRIBUTEDTASK_TASKS_AZUREVMSSDEPLOYMENT_LEGACYLOGOUTPUTENABLED';
    let savedFlag: string | undefined;

    beforeEach(() => {
        savedFlag = process.env[flagKey];
        delete process.env[flagKey];
        resetLegacyLogOutputEnabled();
    });

    afterEach(() => {
        if (savedFlag === undefined) {
            delete process.env[flagKey];
        } else {
            process.env[flagKey] = savedFlag;
        }
        resetLegacyLogOutputEnabled();
    });

    it("should escape logging prefixes of any length and case", () => {
        assert.strictEqual(neutralizeLogText('a##vso[b]c'), 'a#vso[b]c');
        assert.strictEqual(neutralizeLogText('a####VsO[b]c'), 'a#vso[b]c');
        assert.strictEqual(neutralizeLogText('##[error]x ###[group]y'), '#[error]x #[group]y');
        assert.strictEqual(neutralizeLogText('C:\\some\\dir #1 [a]'), 'C:\\some\\dir #1 [a]');
    });

    it("should replace line breaks with a space unless asked to keep them", () => {
        assert.strictEqual(neutralizeLogText('a\r\n##vso[b'), 'a #vso[b');
        assert.strictEqual(neutralizeLogText('a#\n#vso[b'), 'a# #vso[b');
        assert.strictEqual(neutralizeLogText('a\n##[group]b', true), 'a\n#[group]b');
    });

    it("should return the message unchanged only when the legacy feature is enabled", () => {
        process.env[flagKey] = 'true';
        assert.strictEqual(formatForLog('a##[group]b\nc'), 'a##[group]b\nc');
        process.env[flagKey] = 'false';
        resetLegacyLogOutputEnabled();
        assert.strictEqual(formatForLog('a##[group]b\nc'), 'a#[group]b c');
        delete process.env[flagKey];
        resetLegacyLogOutputEnabled();
        assert.strictEqual(formatForLog('a##[group]b\nc'), 'a#[group]b c');
    });

    it("should read the legacy feature once per task run", () => {
        const original = taskLib.getPipelineFeature;
        let lookups = 0;
        taskLib.getPipelineFeature = (name: string) => { lookups++; return original(name); };
        try {
            process.env[flagKey] = 'true';
            assert.strictEqual(formatForLog('a##[group]b'), 'a##[group]b');
            process.env[flagKey] = 'false';
            assert.strictEqual(formatForLog('a##[group]b'), 'a##[group]b');
            assert.strictEqual(isLegacyLogOutputEnabled(), true);
            assert.strictEqual(lookups, 1);
        } finally {
            taskLib.getPipelineFeature = original;
        }
    });

    it("should use the current behavior when the feature lookup fails", () => {
        const original = taskLib.getPipelineFeature;
        taskLib.getPipelineFeature = () => { throw new Error('lookup failed'); };
        try {
            process.env[flagKey] = 'true';
            assert.strictEqual(isLegacyLogOutputEnabled(), false);
            assert.strictEqual(formatForLog('a##[group]b'), 'a#[group]b');
        } finally {
            taskLib.getPipelineFeature = original;
        }
    });

    it("should detect unsupported input text", () => {
        assert.strictEqual(containsUnsupportedText('C:\\dir#VSO[x'), true);
        assert.strictEqual(containsUnsupportedText('C:\\dir\rx'), true);
        assert.strictEqual(containsUnsupportedText('C:\\dir\nx'), true);
        assert.strictEqual(containsUnsupportedText('C:\\dir##[group]x'), false);
        assert.strictEqual(containsUnsupportedText('https://someurl/image.vhd'), false);
        assert.strictEqual(containsUnsupportedText(''), false);
    });
});
