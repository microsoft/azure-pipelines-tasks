import assert = require("assert");
import fs = require("fs");
import os = require("os");
import path = require("path");
import tl = require("azure-pipelines-task-lib");

import { sanitizeForLoggingCommand, wasTruncatedByLegacyCommandFormat } from "../operations/sanitize";
import { detectFileEncoding, readFileContentsAsText } from "../operations/FileEncoding";
import { parseAgentCommands } from "./agentCommandParser";
import Utils = require("../operations/Utils");

// Unit tests for sanitizeForLoggingCommand - prevents ##vso[ logging-command injection
// through ARM deployment output names and values that reach the build log.
export function runSanitizeTests() {
    before(() => tl.setResourcePath(path.join(__dirname, '../task.json')));

    it('Should leave ordinary output names unchanged', () => {
        assert.strictEqual(sanitizeForLoggingCommand('armOut.storageName'), 'armOut.storageName');
        assert.strictEqual(sanitizeForLoggingCommand('armOut.storage_Account-1'), 'armOut.storage_Account-1');
    });

    it('Should neutralize a newline-delimited injection payload', () => {
        const malicious = 'armOut.storageName\n##vso[task.setvariable variable=INJECTED]pwned';
        const sanitized = sanitizeForLoggingCommand(malicious);
        assert.ok(!sanitized.includes('##vso['), 'marker must not survive');
        assert.ok(!/[\r\n]/.test(sanitized), 'must not span more than one line');
    });

    // The agent locates the marker with an index-of match, so a payload needs no newline
    // at all - it only has to appear somewhere on the line.
    it('Should neutralize an injection payload that contains no newline', () => {
        const malicious = 'armOut.safe##vso[task.setvariable variable=INJECTED]pwned';
        const sanitized = sanitizeForLoggingCommand(malicious);
        assert.ok(!sanitized.includes('##vso['), 'marker must not survive without a newline');
    });

    it('Should neutralize a prependpath payload', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x##vso[task.prependpath]C:\\EVIL');
        assert.ok(!sanitized.includes('##vso['), 'prependpath marker must not survive');
    });

    it('Should neutralize a setendpoint payload regardless of casing', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x ##VSO[task.setendpoint id=SystemVssConnection;field=url]http://evil');
        assert.ok(!/##vso\[/i.test(sanitized), 'upper-case marker must not survive');
    });

    // A single pass over "##vso[" would rewrite the inner match and leave a live marker
    // behind, so the pattern matches a run of leading hashes instead.
    it('Should fully neutralize a marker padded with extra hashes', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x####vso[task.prependpath]/tmp/evil');
        assert.ok(!sanitized.includes('##vso['), 'residual marker must not remain after replacement');
    });

    it('Should neutralize formatting commands', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x##[section]Injected section');
        assert.ok(!sanitized.includes('##['), 'formatting marker must not survive');
    });

    // CR/LF runs collapse to a space rather than to nothing, so the two halves cannot be
    // rejoined into a live marker.
    it('Should not rejoin a marker that is split by a newline', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x##\nvso[task.setvariable variable=INJECTED]pwned');
        assert.ok(!sanitized.includes('##vso['), 'split marker must not be rejoined');
    });

    it('Should collapse CRLF sequences', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x\r\n##vso[task.complete result=Failed]');
        assert.ok(!sanitized.includes('##vso['), 'marker must not survive');
        assert.ok(!/[\r\n]/.test(sanitized), 'CRLF must be collapsed');
    });

    it('Should neutralize every marker when several are present', () => {
        const sanitized = sanitizeForLoggingCommand('##vso[task.setvariable variable=A]x ##vso[task.setvariable variable=B]y');
        assert.ok(!sanitized.includes('##vso['), 'all markers must be neutralized');
    });

    // Nested object keys reach the same log line through the recursive walk over outputs.
    it('Should neutralize a payload carried by a nested output key', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.myObj.x##vso[task.prependpath]/tmp/evil');
        assert.ok(!sanitized.includes('##vso['), 'nested key payload must be neutralized');
    });

    it('Should keep sanitized text readable', () => {
        const sanitized = sanitizeForLoggingCommand('armOut.x##vso[task.prependpath]/tmp/evil');
        assert.ok(sanitized.includes('#vso[task.prependpath]'), 'text should remain legible in the log');
    });

    it('Should pass through empty and nullish values unchanged', () => {
        assert.strictEqual(sanitizeForLoggingCommand(null), null);
        assert.strictEqual(sanitizeForLoggingCommand(undefined), undefined);
        assert.strictEqual(sanitizeForLoggingCommand(''), '');
    });

    it('Should flag names that the legacy command format truncated', () => {
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a]b'), true, 'a closing bracket ended the legacy command');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a;b'), true, 'a semicolon split the legacy property list');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a\nb'), true, 'a line feed ended the legacy command');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a\rb'), true, 'a carriage return ended the legacy command');
    });

    it('Should flag names containing spellings the legacy agent unescaped', () => {
        for (const token of ['%3B', '%5D', '%0D', '%0A', '%AZP25']) {
            assert.strictEqual(
                wasTruncatedByLegacyCommandFormat(`armOut.a${token}b`),
                true,
                `${token} resolved differently in the legacy command format`);
        }
    });

    it('Should not flag names the legacy command format handled correctly', () => {
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.storageName'), false);
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.storage_Account-1.value'), false);
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a=b'), false, 'an equals sign round-tripped on both paths');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a b'), false, 'a space round-tripped on both paths');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a%5db'), false, 'legacy unescape tokens are case-sensitive');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a%20b'), false, '%20 is not a legacy logging-command escape');
        assert.strictEqual(wasTruncatedByLegacyCommandFormat('armOut.a%25b'), false, '%25 is not decoded by compatible agents');
    });

    it('Should treat empty and nullish names as unaffected', () => {
        assert.strictEqual(wasTruncatedByLegacyCommandFormat(null), false);
        assert.strictEqual(wasTruncatedByLegacyCommandFormat(undefined), false);
        assert.strictEqual(wasTruncatedByLegacyCommandFormat(''), false);
    });

    it('Should sanitize external ARM deployment errors', () => {
        const originalError = (tl as any).error;
        const messages: string[] = [];
        try {
            (tl as any).error = (message: any) => messages.push(String(message));
            Utils.writeDeploymentErrors({} as any, {
                code: 'DeploymentFailed',
                message: 'provider output ##vso[task.setvariable variable=SYNTHETIC_ARM_ERROR]value',
                details: [{
                    code: 'NestedFailure',
                    message: 'nested output ##vso[task.setvariable variable=SYNTHETIC_ARM_DETAIL]value'
                }]
            });
            assert(messages.length > 0);
            assert(messages.every(message => !/##vso\[/i.test(message)));
        }
        finally {
            (tl as any).error = originalError;
        }
    });

    describe('Bicep external command output', () => {
        const originalExecSync = (tl as any).execSync;
        const originalCommand = (tl as any).command;
        const originalWhich = (tl as any).which;
        const originalAgentVersion = process.env["AGENT_VERSION"];

        beforeEach(() => {
            process.env["AGENT_VERSION"] = "3.245.0";
            (tl as any).which = () => 'az';
        });

        afterEach(() => {
            (tl as any).execSync = originalExecSync;
            (tl as any).command = originalCommand;
            (tl as any).which = originalWhich;
            if (originalAgentVersion === undefined) {
                delete process.env["AGENT_VERSION"];
            } else {
                process.env["AGENT_VERSION"] = originalAgentVersion;
            }
        });

        for (const extension of ['bicep', 'bicepparam']) {
            it(`Should use structured, filtered Azure CLI arguments for .${extension}`, async () => {
                const filePath = path.join(
                    __dirname,
                    `##vso[task.setvariable variable=SYNTHETIC_BICEP_MARKER;]payload.${extension}`);
                const marker = `BCP009: ${filePath}`;
                let observed: any = null;
                let telemetry: any = null;
                (tl as any).execSync = (tool: string, args: string[] | string, options: any) => {
                    observed = { tool, args, options };
                    return { code: 1, stdout: marker, stderr: marker };
                };
                (tl as any).command = (area: string, properties: any, data: string) => {
                    if (area === 'telemetry.publish') {
                        telemetry = { properties, data: JSON.parse(data) };
                    }
                };

                await assert.rejects(
                    (Utils as any).execBicepBuild(filePath, 'az'),
                    (error: Error) => !/##vso\[/i.test(error.message) && error.message.includes('BCP009'));
                assert(observed, 'Azure CLI should be invoked');
                assert.strictEqual(observed.tool, 'az');
                assert(Array.isArray(observed.args), 'Azure CLI arguments should be passed structurally');
                assert(observed.options?.externalOutput);
                assert.strictEqual(observed.options.externalOutput.enableVsoCommands, false);
                assert.strictEqual(observed.args[0], 'bicep');
                if (extension === 'bicep') {
                    assert.deepStrictEqual(observed.args.slice(0, 3), ['bicep', 'build', '--file']);
                }
                else {
                    assert.deepStrictEqual(observed.args.slice(0, 3), ['bicep', 'build-params', '--file']);
                    assert.strictEqual(observed.args[4], '--outfile');
                }
                assert(telemetry, 'sanitized Bicep output should publish a bounded decision event');
                assert.strictEqual(telemetry.properties.area, 'TaskDeploymentMethod');
                assert.strictEqual(telemetry.data.decision, 'encoded');
                assert.strictEqual(telemetry.data.inspectionComplete, true);
                assert.deepStrictEqual(telemetry.data.version, require('../task.json').version);
                assert(!JSON.stringify(telemetry.data).includes(filePath));
            });
        }

        it('Should keep sanitization active when an older agent cannot publish telemetry', async () => {
            const filePath = 'main##vso[task.setvariable variable=SYNTHETIC_BICEP_MARKER;]payload.bicep';
            let telemetryPublished = false;
            process.env["AGENT_VERSION"] = "2.119.1";
            (tl as any).execSync = () => ({ code: 1, stdout: filePath, stderr: filePath });
            (tl as any).command = (area: string) => {
                if (area === 'telemetry.publish') {
                    telemetryPublished = true;
                }
            };

            await assert.rejects(
                (Utils as any).execBicepBuild(filePath, 'az'),
                (error: Error) => !/##vso\[/i.test(error.message));
            assert.strictEqual(telemetryPublished, false);
        });

        it('Should not publish a Bicep decision event for ordinary output', async () => {
            let telemetryPublished = false;
            (tl as any).execSync = () => ({ code: 0, stdout: 'Bicep build succeeded.', stderr: '' });
            (tl as any).command = (area: string) => {
                if (area === 'telemetry.publish') {
                    telemetryPublished = true;
                }
            };

            await (Utils as any).execBicepBuild('main.bicep', 'az');
            assert.strictEqual(telemetryPublished, false);
        });

        it('Should preserve rejection when telemetry publication fails', async () => {
            const filePath = 'main##vso[task.setvariable variable=SYNTHETIC_BICEP_MARKER;]payload.bicep';
            (tl as any).execSync = () => ({ code: 1, stdout: filePath, stderr: filePath });
            (tl as any).command = () => {
                throw new Error('synthetic telemetry failure');
            };

            await assert.rejects(
                (Utils as any).execBicepBuild(filePath, 'az'),
                /"az bicep build" failed/);
        });

        it('Should fail closed when the Bicep killer switch is enabled', async () => {
            const originalFeature = (tl as any).getPipelineFeature;
            const originalFindMatch = (tl as any).findMatch;
            let telemetry: any = null;
            try {
                (tl as any).getPipelineFeature = (name: string) => {
                    assert.strictEqual(name, 'DisableBicepForArmTemplateDeployment');
                    assert.strictEqual(
                        (Utils as any).bicepKillSwitchFeature,
                        'DisableBicepForArmTemplateDeployment');
                    return true;
                };
                (tl as any).findMatch = (root: string, pattern: string) => {
                    return pattern.includes('bicepparam')
                        ? ['templates/main.prod.bicepparam']
                        : ['templates/main.prod.bicep'];
                };
                (tl as any).command = (area: string, properties: any, data: string) => {
                    if (area === 'telemetry.publish') {
                        telemetry = { properties, data: JSON.parse(data) };
                    }
                };

                assert.throws(
                    () => Utils.assertBicepBuildAllowed({
                        templateLocation: 'Linked artifact',
                        csmFile: '**/*.bicep',
                        csmParametersFile: '**/*.bicepparam'
                    } as any),
                    /Bicep compilation is disabled/);
                assert(telemetry, 'the safe fallback should be observable');
                assert.strictEqual(telemetry.data.decision, 'blocked');
                assert.strictEqual(telemetry.data.reasonCode, 'BicepKillSwitch');
                assert.deepStrictEqual(
                    telemetry.data.inputFields.sort(),
                    ['csmFile', 'csmParametersFile']);
            }
            finally {
                (tl as any).getPipelineFeature = originalFeature;
                (tl as any).findMatch = originalFindMatch;
            }
        });

        it('Should block cross-field Bicep inputs during kill-switch preflight', () => {
            const originalFeature = (tl as any).getPipelineFeature;
            const originalFindMatch = (tl as any).findMatch;
            try {
                (tl as any).getPipelineFeature = () => true;
                (tl as any).findMatch = (_root: string, pattern: string) => [pattern];
                for (const inputs of [
                    { csmFile: 'main.bicepparam', csmParametersFile: '' },
                    { csmFile: 'main.json', csmParametersFile: 'main.bicep' }
                ]) {
                    assert.throws(
                        () => Utils.assertBicepBuildAllowed({
                            templateLocation: 'Linked artifact',
                            csmFile: inputs.csmFile,
                            csmParametersFile: inputs.csmParametersFile
                        } as any),
                        /Bicep compilation is disabled/);
                }
            }
            finally {
                (tl as any).getPipelineFeature = originalFeature;
                (tl as any).findMatch = originalFindMatch;
            }
        });

        it('Should keep wildcard preflight inert when the Bicep killer switch is off', () => {
            const originalFeature = (tl as any).getPipelineFeature;
            const originalFindMatch = (tl as any).findMatch;
            let findMatchCalled = false;
            try {
                (tl as any).getPipelineFeature = () => false;
                (tl as any).findMatch = () => {
                    findMatchCalled = true;
                    throw new Error('findMatch must not run while the kill switch is off');
                };

                Utils.assertBicepBuildAllowed({
                    templateLocation: 'Linked artifact',
                    csmFile: '**/*.bicep',
                    csmParametersFile: ''
                } as any);
                assert.strictEqual(findMatchCalled, false);
            }
            finally {
                (tl as any).getPipelineFeature = originalFeature;
                (tl as any).findMatch = originalFindMatch;
            }
        });

        it('Should avoid cmd.exe percent expansion for a Windows Bicep filename', async function () {
            if (process.platform !== 'win32') {
                this.skip();
            }

            const originalExpansion = process.env["MSRC_CMD_EXPANSION"];
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arm-direct-az-test-'));
            const wbin = path.join(root, 'wbin');
            const azCmd = path.join(wbin, 'az.cmd');
            const pythonPath = path.join(root, 'python.exe');
            const marker = path.join(root, 'cmd-expanded.txt');
            fs.mkdirSync(wbin);
            fs.writeFileSync(
                azCmd,
                '@echo off\r\n"%~dp0\\..\\python.exe" -IBm azure.cli %*\r\nexit /b %errorlevel%\r\n');
            fs.copyFileSync(process.execPath, pythonPath);
            process.env["MSRC_CMD_EXPANSION"] =
                `expanded & echo SHELL_MARKER > "${marker}" & rem`;

            try {
                await assert.rejects(
                    (Utils as any).execBicepBuild(
                        path.join(root, '%MSRC_CMD_EXPANSION%.bicep'),
                        azCmd),
                    /"az bicep build" failed/);
                assert.strictEqual(
                    fs.existsSync(marker),
                    false,
                    'the direct launcher must not expand percent metacharacters through cmd.exe');
            }
            finally {
                if (originalExpansion === undefined) {
                    delete process.env["MSRC_CMD_EXPANSION"];
                } else {
                    process.env["MSRC_CMD_EXPANSION"] = originalExpansion;
                }
                fs.rmSync(root, { recursive: true, force: true });
            }
        });

        it('Should derive and clean up one generated file path per Bicep input', async () => {
            const cases = [
                {
                    input: 'C:\\repo\\templates.bicep\\main.prod.bicep',
                    output: 'C:\\repo\\templates.bicep\\main.prod.json',
                    outfile: false
                },
                {
                    input: '/repo/templates.bicepparam/main.prod.bicepparam',
                    output: '/repo/templates.bicepparam/main.parameters.json',
                    outfile: true
                }
            ];
            const originalCleanup = Utils.cleanupFileList;
            try {
                Utils.cleanupFileList = [];
                for (const testCase of cases) {
                    let observedArgs: any = null;
                    (tl as any).execSync = (_tool: string, args: string[]) => {
                        observedArgs = args;
                        return { code: 0, stdout: '', stderr: '' };
                    };
                    const output = await (Utils as any).execBicepBuild(testCase.input, 'az');
                    assert.strictEqual(output, testCase.output);
                    assert(Utils.cleanupFileList.includes(testCase.output));
                    if (testCase.outfile) {
                        assert.deepStrictEqual(observedArgs.slice(-2), ['--outfile', testCase.output]);
                    }
                }
            }
            finally {
                Utils.cleanupFileList = originalCleanup;
            }
        });

        it('Should clear Azure CLI after a failed Bicep build', async () => {
            const originalBuild = (Utils as any).execBicepBuild;
            const originalLogout = (Utils as any).logoutAzure;
            let logoutCalled = false;
            try {
                (Utils as any).execBicepBuild = async () => {
                    throw new Error('synthetic Bicep failure');
                };
                (Utils as any).logoutAzure = async () => {
                    logoutCalled = true;
                };

                await assert.rejects(
                    (Utils as any).execBicepBuildAndLogout('main.bicep', 'az'),
                    /synthetic Bicep failure/);
                assert.strictEqual(logoutCalled, true);
            }
            finally {
                (Utils as any).execBicepBuild = originalBuild;
                (Utils as any).logoutAzure = originalLogout;
            }
        });
    });

    describe('File encoding diagnostics', () => {
        function captureDiagnostics(action: () => void): string[] {
            const messages: string[] = [];
            const originalLog = console.log;
            try {
                console.log = (message: string) => { messages.push(message); };
                action();
            } finally {
                console.log = originalLog;
            }
            return messages;
        }

        it('Should preserve ordinary file diagnostics', () => {
            const fileName = 'C:\\templates\\deployment file[1];%25.json';
            const messages = captureDiagnostics(() => {
                assert.strictEqual(detectFileEncoding(fileName, Buffer.from('{}  ')).type, 'utf-8');
            });
            assert.deepStrictEqual(messages, [tl.loc('DetectedFileEncoding', fileName, 'utf-8')]);
        });

        it('Should sanitize failed file diagnostics', () => {
            const fileName = 'file##vso[task.setvariable variable=SYNTHETIC_FILE_MARKER]payload.json';
            const originalDebug = (tl as any).debug;
            const messages: string[] = [];
            try {
                (tl as any).debug = (message: string) => messages.push(message);
                assert.throws(
                    () => detectFileEncoding(fileName, Buffer.from([0])),
                    (error: Error) => !/##vso\[/i.test(error.message));
                assert(messages.length > 0);
                assert(messages.every(message => !/##vso\[/i.test(message)));
            }
            finally {
                (tl as any).debug = originalDebug;
            }
        });

        const fileNames = [
            'file##vso[diagnostic.example]sample.json',
            'file####vso[diagnostic.example]sample.json',
            'file##VSO[diagnostic.example]sample.json',
            'file##[section]sample.json',
            'file\r\n##vso[diagnostic.example]sample.json',
            'file##\nvso[diagnostic.example]sample.json',
            'file##vso[diagnostic.first]a##vso[diagnostic.second]b.json'
        ];
        fileNames.forEach((fileName, index) => {
            it(`Should keep special file diagnostic ${index + 1} as single-line text`, () => {
                const messages = captureDiagnostics(() => {
                    assert.strictEqual(detectFileEncoding(fileName, Buffer.from('{}  ')).type, 'utf-8');
                });
                assert.strictEqual(messages.length, 1);
                assert.strictEqual(parseAgentCommands(messages[0]).length, 0);
                assert.ok(!/##vso\[|##\[|[\r\n]/i.test(messages[0]));
                assert.ok(messages[0].includes('sample.json') || messages[0].includes('b.json'));
            });
        });

        for (const encoding of ['utf-8', 'utf-16le']) {
            it(`Should read the original filename and preserve ${encoding} contents`, () => {
                const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'arm-file-diagnostics-'));
                const fileName = path.join(directory, 'file##vso[diagnostic.example]sample.json');
                const contents = '{"parameters":{"sample":{"value":"unchanged"}}}';
                try {
                    const buffer = encoding === 'utf-8'
                        ? Buffer.from(contents, 'utf8')
                        : Buffer.from('\ufeff' + contents, 'utf16le');
                    fs.writeFileSync(fileName, buffer);
                    const messages = captureDiagnostics(() => {
                        assert.strictEqual(readFileContentsAsText(fileName), contents);
                    });
                    assert.strictEqual(messages.length, 1);
                    assert.strictEqual(parseAgentCommands(messages[0]).length, 0);
                } finally {
                    if (fs.existsSync(fileName)) {
                        fs.unlinkSync(fileName);
                    }
                    fs.rmdirSync(directory);
                }
            });
        }
    });
}
