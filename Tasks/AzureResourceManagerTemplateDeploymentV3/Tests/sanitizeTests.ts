import assert = require("assert");
import fs = require("fs");
import os = require("os");
import path = require("path");
import tl = require("azure-pipelines-task-lib");
import ttm = require("azure-pipelines-task-lib/mock-test");

import { sanitizeForLoggingCommand, sanitizeForLoggingCommandIfEnabled, wasTruncatedByLegacyCommandFormat } from "../operations/sanitize";
import { detectFileEncoding, readFileContentsAsText } from "../operations/FileEncoding";
import { parseAgentCommands } from "./agentCommandParser";
import Utils = require("../operations/Utils");
import eom = require("azure-pipelines-task-lib/externaloutput");

// Unit tests for sanitizeForLoggingCommand - prevents ##vso[ logging-command injection
// through ARM deployment output names and values that reach the build log.
export function runSanitizeTests() {

    it('Should leave ordinary output names unchanged', () => {
        assert.strictEqual(sanitizeForLoggingCommand('armOut.storageName'), 'armOut.storageName');
        assert.strictEqual(sanitizeForLoggingCommand('armOut.storage_Account-1'), 'armOut.storage_Account-1');
    });

    describe('Resource name diagnostics', () => {
        async function runDiagnostics(feature: string | undefined, resourceGroupName: string, deploymentName: string, extraSettings: { [name: string]: string | undefined } = {}): Promise<ttm.MockTestRunner> {
            const settings: { [name: string]: string | undefined } = {
                csmFile: 'CSM.json',
                csmParametersFile: 'CSM.json',
                deploymentOutputs: undefined,
                ARM_LOG_TEST_RESOURCE_GROUP_NAME: resourceGroupName,
                ARM_LOG_TEST_DEPLOYMENT_NAME: deploymentName,
                DISTRIBUTEDTASK_TASKS_AZURERESOURCEGROUPDISABLESANITIZELOGOUTPUT: feature,
                ARM_LOG_TEST_DEPLOYMENT_ERROR_STATUS: undefined,
                ARM_LOG_TEST_AUTH_SCHEME: undefined,
                ...extraSettings
            };
            const originalValues = Object.keys(settings).map(name => [name, process.env[name]]);
            try {
                for (const name of Object.keys(settings)) {
                    if (settings[name] === undefined) {
                        delete process.env[name];
                    } else {
                        process.env[name] = settings[name];
                    }
                }
                const runner = new ttm.MockTestRunner(path.join(__dirname, 'createOrUpdate.js'));
                runner.nodePath = process.execPath;
                await runner.runAsync();
                return runner;
            } finally {
                for (const [name, value] of originalValues) {
                    if (value === undefined) {
                        delete process.env[name];
                    } else {
                        process.env[name] = value;
                    }
                }
            }
        }

        for (const feature of [undefined, 'false', 'true']) {
            it(`Should gate resource-group and deployment-name diagnostics with flag=${feature}`, async () => {
                const group = 'rg\n##vso[example.resource]value';
                const deployment = 'deploy####vso[example.deployment]value';
                const runner = await runDiagnostics(feature, group, deployment);
                assert(runner.succeeded, 'deployment should succeed');
                assert(runner.stdout.includes('loc_mock_CreateTemplateDeploymentSucceeded'), 'deployment should reach the mock Azure client');
                const sanitized = feature !== 'true';
                const expectedGroup = sanitized ? 'rg #vso[example.resource]value' : group;
                const expectedDeployment = sanitized ? 'deploy#vso[example.deployment]value' : deployment;
                assert(runner.stdout.includes(`loc_mock_CheckResourceGroupExistence ${expectedGroup}`));
                assert.strictEqual(runner.stdout.split(`loc_mock_LogDeploymentName ${expectedDeployment}`).length - 1, 2);
                const injected = parseAgentCommands(runner.stdout).filter(command => command.area === 'example');
                assert.strictEqual(injected.length, sanitized ? 0 : 3);
            });
        }

        const failureCases = [
            { name: 'portal link', status: '500', scheme: undefined, message: 'loc_mock_FindMoreDeploymentDetailsAzurePortal' },
            { name: 'managed identity role assignment', status: '403', scheme: 'ManagedServiceIdentity', message: 'loc_mock_ManagedServiceIdentityDetails' }
        ];
        for (const failure of failureCases) {
            for (const feature of [undefined, 'true']) {
                it(`Should gate the ${failure.name} error with flag=${feature}`, async () => {
                    const group = 'rg\n##vso[example.resource]value';
                    const deployment = 'deploy####vso[example.deployment]value';
                    const runner = await runDiagnostics(feature, group, deployment, {
                        ARM_LOG_TEST_DEPLOYMENT_ERROR_STATUS: failure.status,
                        ARM_LOG_TEST_AUTH_SCHEME: failure.scheme
                    });
                    assert(runner.failed, 'deployment should fail');
                    const issue = runner.errorIssues.find(message => message.includes(failure.message));
                    assert(issue, `expected ${failure.message} error. STDOUT: ${runner.stdout}`);
                    if (feature === 'true') {
                        assert(issue.includes(group), 'the flag should restore the previous output');
                    } else {
                        assert(!/##vso\[|[\r\n]/i.test(issue), 'the error must not carry a live logging command');
                        assert(issue.includes('rg #vso[example.resource]value'));
                    }
                });
            }
        }

        it('Should preserve ordinary resource and deployment names by default', async () => {
            const runner = await runDiagnostics(undefined, 'my-rg.01_test(prod)', 'deployment-01');
            assert(runner.succeeded, 'deployment should succeed');
            assert(runner.stdout.includes('loc_mock_CheckResourceGroupExistence my-rg.01_test(prod)'));
            assert(runner.stdout.includes('loc_mock_LogDeploymentName deployment-01'));
        });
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

    describe('Diagnostic sanitization kill switch', () => {
        const flag = 'DISTRIBUTEDTASK_TASKS_DISABLEARMTEMPLATELOGSANITIZATION';
        let originalFlag: string | undefined;

        beforeEach(() => { originalFlag = process.env[flag]; });
        afterEach(() => {
            if (originalFlag === undefined) { delete process.env[flag]; }
            else { process.env[flag] = originalFlag; }
        });

        for (const disabled of [undefined, 'false', 'true']) {
            it(`Should mask glob-escaped secret filenames in logs with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const secret = 'prefix##vso[task.setvariable variable=MASKED_COMMAND_SENTINEL]value';
                const escapedSecret = 'prefix##vso[[]task.setvariable variable=MASKED_COMMAND_SENTINEL]value';
                const pattern = `D:\\a\\1\\s\\${secret}.bicep`;
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const registered: string[] = [];
                try {
                    (tl as any).getVariables = () => [{ name: 'maskedCliPath', value: secret, secret: true }];
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    const escapedPattern = (Utils as any).escapeBlockCharacters(pattern);
                    const rawLog = `##[debug]pattern: '${escapedPattern}'`;
                    const visibleLog = [secret, ...registered].reduce(
                        (log, masked) => log.split(masked).join('***'),
                        rawLog);
                    if (disabled === 'true') {
                        assert.deepStrictEqual(registered, []);
                        assert.ok(visibleLog.includes(escapedSecret), 'The rollback baseline should not add a glob alias');
                    } else {
                        assert.ok(registered.includes(escapedSecret), 'The agent needs the exact glob-escaped secret alias');
                        assert.ok(!visibleLog.includes(escapedSecret), 'The escaped secret must be masked in the log');
                    }
                } finally {
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                }
            });

            it(`Should redact secrets at sanitizer replacement boundaries with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const secret = 'credential##';
                const diagnostic = `Error: ${secret}vso[task.setvariable variable=MASKED_COMMAND_SENTINEL]value`;
                const originalVariables = tl.getVariables;
                const originalDebug = tl.debug;
                const logged: string[] = [];
                try {
                    (tl as any).getVariables = () => [
                        { name: 'maskedCliPath', value: secret, secret: true },
                        { name: 'publicText', value: secret, secret: false }
                    ];
                    (tl as any).debug = (message: string) => { logged.push(message); };
                    tl.debug(sanitizeForLoggingCommandIfEnabled(diagnostic) as string);
                    const rendered = logged[logged.length - 1];
                    if (disabled === 'true') {
                        assert.strictEqual(rendered, diagnostic);
                    } else {
                        assert.strictEqual(
                            rendered,
                            'Error: ***vso[task.setvariable variable=MASKED_COMMAND_SENTINEL]value');
                        assert.ok(!rendered.includes(secret), 'The final diagnostic must not expose the secret');
                        assert.ok(!rendered.includes('credential#'), 'A boundary-transformed secret prefix must not survive');
                    }
                } finally {
                    (tl as any).getVariables = originalVariables;
                    (tl as any).debug = originalDebug;
                }
            });

            it(`Should preserve mixed secret marker spellings with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const secrets = [
                    'only##vso[raw]',
                    'only#vso[alreadySanitized]',
                    'only##_vso[externalOutputSanitized]',
                    'mixed##vso[raw]-#vso[local]-##_vso[external]'
                ];
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const registered: string[] = [];
                try {
                    (tl as any).getVariables = () => secrets.map((value, index) => ({
                        name: `secret${index}`,
                        value,
                        secret: true
                    }));
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    for (const secret of secrets) {
                        const serialized = JSON.stringify({ value: secret });
                        const expected = disabled === 'true'
                            ? serialized
                            : secret.includes('##vso[') ? JSON.stringify({ value: '***' }) : serialized;
                        assert.strictEqual(sanitizeForLoggingCommandIfEnabled(serialized), expected);
                    }
                    if (disabled === 'true') {
                        assert.deepStrictEqual(registered, []);
                    } else {
                        assert.deepStrictEqual(registered, [
                            'only#vso[raw]',
                            'mixed#vso[raw]-#vso[local]-##_vso[external]'
                        ]);
                    }
                } finally {
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                }
            });

            it(`Should retain endpoint-secret aliases after successful override conversion with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const endpointSecret = 'endpoint##vso[later-diagnostic]';
                const originalEndpoint = tl.getEndpointAuthorizationParameter;
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const registered: string[] = [];
                try {
                    (tl as any).getEndpointAuthorizationParameter = () => endpointSecret;
                    (tl as any).getVariables = () => [];
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    (Utils as any).updateOverrideParameters({
                        overrideParameters: '-credential $servicePrincipalKey',
                        addSpnToEnvironment: true
                    }, {
                        parameters: { credential: { type: 'string' } }
                    }, {});
                    const laterDiagnostic = 'ARM response: ' + endpointSecret;
                    sanitizeForLoggingCommandIfEnabled(laterDiagnostic);
                    assert.strictEqual(
                        registered.includes(endpointSecret.replace('##vso[', '#vso[')),
                        disabled !== 'true',
                        'A successfully parsed endpoint secret must remain maskable in later diagnostics');
                } finally {
                    (tl as any).getEndpointAuthorizationParameter = originalEndpoint;
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                }
            });

            it(`Should mask serialized secret representations with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const secret = 'quoted"\\path\r\n##vso[serialized]';
                const serialized = JSON.stringify({ value: secret });
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const registered: string[] = [];
                try {
                    (tl as any).getVariables = () => [
                        { name: 'password', value: secret, secret: true },
                        { name: 'public', value: secret, secret: false }
                    ];
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    assert.strictEqual(
                        sanitizeForLoggingCommandIfEnabled(serialized),
                        disabled === 'true' ? serialized : JSON.stringify({ value: '***' }));
                    const encodedSecret = JSON.stringify(secret).slice(1, -1);
                    assert.strictEqual(
                        registered.includes(encodedSecret.replace(/##vso\[/g, '#vso[')),
                        disabled !== 'true',
                        'Serialized secrets need the exact transformed masking alias');
                } finally {
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                }
            });

            it(`Should preserve secret masks with the CLI external-output filter when kill switch is ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const secret = 'quoted"\\path\r\n##vso[cli]';
                const representations = [secret, JSON.stringify(secret).slice(1, -1)];
                const outputs = [
                    `[command]az bicep build --file "${secret}"`,
                    JSON.stringify({ compilerOutput: secret }),
                    `compiler error: ${secret}`
                ];
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const registered: string[] = [];
                try {
                    (tl as any).getVariables = () => [{ name: 'password', value: secret, secret: true }];
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    const options = (Utils as any).getAzureCliLogOptions();
                    assert.strictEqual(
                        options === undefined,
                        disabled === 'true',
                        'CLI filtering must follow the kill switch');
                    if (options) {
                        for (const representation of representations) {
                            assert.ok(
                                registered.includes(representation.replace(/##vso\[/g, '##_vso[')),
                                'Register the exact alias used by task-lib external output');
                        }
                        for (const output of outputs) {
                            assert.strictEqual(
                                eom.filterExternalOutput(output, options.externalOutput).toString('utf8'),
                                output.replace(/##vso\[/g, '##_vso['));
                        }
                    } else {
                        assert.deepStrictEqual(registered, []);
                    }
                } finally {
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                }
            });

            it(`Should render full override diagnostics with secret-safe masking and kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const syntheticKey = '##vso[example]';
                const directKey = '##vso[direct]';
                const values = {
                    credential: syntheticKey, direct: directKey, untyped: directKey,
                    ordinary: 'ordinary-invalid', public: '##vso[public]'
                };
                const originalEndpoint = tl.getEndpointAuthorizationParameter;
                const originalVariables = tl.getVariables;
                const originalCommand = tl.command;
                const originalDebug = tl.debug;
                const originalLog = console.log;
                const messages: string[] = [];
                const registered: string[] = [];
                let lookups = 0;
                try {
                    (tl as any).getEndpointAuthorizationParameter = () => syntheticKey;
                    (tl as any).getVariables = () => {
                        lookups++;
                        return [
                            { name: 'password', value: directKey, secret: true },
                            { name: 'ordinary', value: values.ordinary, secret: true },
                            { name: 'public', value: values.public, secret: false },
                            { name: 'unused', value: '##vso[unused]', secret: true }
                        ];
                    };
                    (tl as any).command = (name, properties, value) => {
                        if (name === 'task.setsecret') { registered.push(value); }
                        else { originalCommand(name, properties, value); }
                    };
                    (tl as any).debug = (message: string) => { messages.push(message); };
                    console.log = (message: string) => {
                        if (disabled !== 'true') {
                            for (const value of [syntheticKey, directKey]) {
                                const alias = value.replace('##vso[', '#vso[');
                                if (message.includes(alias)) {
                                    assert.ok(registered.includes(alias), 'Changed secret text must be masked before logging');
                                }
                            }
                        }
                        messages.push(message);
                    };
                    const parameters = (Utils as any).updateOverrideParameters({
                        overrideParameters: `-credential $servicePrincipalKey -direct ${directKey} -untyped ${directKey} -ordinary ordinary-invalid -public ${values.public}`,
                        addSpnToEnvironment: true
                    }, {
                        parameters: {
                            credential: { type: 'secureobject' }, direct: { type: 'secureobject' },
                            untyped: { type: 'object' }, ordinary: { type: 'object' }, public: { type: 'object' }
                        }
                    }, {});
                    for (const name of Object.keys(values)) {
                        assert.deepStrictEqual(parameters[name], { value: values[name] });
                        let detail: string;
                        try { JSON.parse(values[name]); } catch (error) { detail = error.toString(); }
                        let expected = detail;
                        if (disabled !== 'true') {
                            const secretValues = [directKey];
                            if (name === 'credential') { secretValues.push(syntheticKey); }
                            for (const secret of secretValues) {
                                expected = expected.split(secret).join('***');
                            }
                            expected = expected.replace(/##vso\[/g, '#vso[');
                        }
                        assert.ok(messages.includes(tl.loc('ErrorWhileParsingParameter', name, expected)),
                            'Full parsing diagnostics must retain ordinary detail and mask secrets');
                    }
                    const multiline = 'line1\r\n##vso[example]';
                    assert.strictEqual(sanitizeForLoggingCommandIfEnabled(multiline, multiline),
                        disabled === 'true' ? multiline : '***');
                    assert.ok(disabled === 'true' || registered.includes('line1\r\n#vso[example]'),
                        'Existing multiline secrets must retain masking without a new failure');
                    assert.ok(registered.every(value => [
                        '#vso[example]',
                        '#vso[direct]',
                        'line1\r\n#vso[example]',
                        'line1\\r\\n#vso[example]'
                    ].includes(value)),
                        'Do not register ordinary, public or unused values');
                    assert.ok(disabled === 'true' ? lookups === 0 && registered.length === 0 : registered.length > 0,
                        'The kill switch must preserve the baseline without secret lookup or registration');
                } finally {
                    (tl as any).getEndpointAuthorizationParameter = originalEndpoint;
                    (tl as any).getVariables = originalVariables;
                    (tl as any).command = originalCommand;
                    (tl as any).debug = originalDebug;
                    console.log = originalLog;
                }
            });

            it(`Should preserve ordinary diagnostics and gate unsafe text with kill switch ${disabled}`, () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const text = 'file\r\n##vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]value.bicep';
                const expected = disabled === 'true'
                    ? text : 'file\r\n#vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]value.bicep';
                assert.ok(sanitizeForLoggingCommandIfEnabled(text) === expected, 'Unexpected diagnostic sanitization');
                for (const message of [
                    "Loading CSM Template File.. C:\\templates\\O'Brien [west];25%.bicep",
                    'Loading Parameters File.. /templates/main.prod.bicepparam',
                    'Overriding key: storageAccountName',
                    'Deployment name is release-2026.12',
                    'Deployment diagnostics:\r\n  status: Failed\n  reason: Expected a literal value.',
                    '##[section]Diagnostics\r\n##[warning]Ordinary warning'
                ]) {
                    assert.strictEqual(sanitizeForLoggingCommandIfEnabled(message), message);
                }
                const error = new Error('BCP009: Expected a literal value.');
                assert.ok(sanitizeForLoggingCommandIfEnabled(error) ===
                    (disabled === 'true' ? error : String(error)), 'Ordinary error formatting must be preserved');
                assert.strictEqual(sanitizeForLoggingCommandIfEnabled(null), null);
                assert.strictEqual(sanitizeForLoggingCommandIfEnabled(undefined), undefined);
            });

            it(`Should retain Bicep filenames and command arguments with kill switch ${disabled}`, async () => {
                if (disabled === undefined) { delete process.env[flag]; }
                else { process.env[flag] = disabled; }
                const directory = path.join(os.tmpdir(), "O'Brien templates [west];25%");
                const bicep = path.join(directory, 'deployment file.bicep');
                const params = path.join(directory, 'deployment.prod.bicepparam');
                const calls: any[] = [];
                const originalExec = tl.execSync;
                const originalTool = tl.tool;
                const originalCleanup = Utils.cleanupFileList;
                try {
                    (tl as any).execSync = (tool, args, options) => {
                        calls.push({ tool, args, options });
                        return { code: 0, stdout: 'Build succeeded.\n', stderr: '' };
                    };
                    (tl as any).tool = (tool) => {
                        const runner: any = {
                            args: [],
                            arg(values) {
                                this.args = this.args.concat(values);
                                return this;
                            },
                            _windowsQuoteCmdArg(value) {
                                return value;
                            },
                            execSync(options) {
                                calls.push({ tool, args: this.args, options });
                                return { code: 0, stdout: 'Build succeeded.\n', stderr: '' };
                            }
                        };
                        return runner;
                    };
                    Utils.cleanupFileList = [];
                    await (Utils as any).execBicepBuild(bicep, 'az');
                    await (Utils as any).execBicepBuild(params, 'az');
                    assert.deepStrictEqual(calls.map(({ tool, args }) => ({ tool, args })), [
                        disabled === 'true'
                            ? { tool: 'az', args: `bicep build --file "${bicep}"` }
                            : { tool: 'az', args: ['bicep', 'build', '--file', bicep] },
                        disabled === 'true'
                            ? { tool: 'az', args: `bicep build-params --file "${params}" --outfile "${path.join(directory, 'deployment.parameters.json')}"` }
                            : { tool: 'az', args: ['bicep', 'build-params', '--file', params, '--outfile', path.join(directory, 'deployment.parameters.json')] }
                    ]);
                    assert.ok(calls.every(call => disabled === 'true'
                        ? call.options === undefined : !!call.options), 'The log options must follow the kill switch');
                } finally {
                    (tl as any).execSync = originalExec;
                    (tl as any).tool = originalTool;
                    Utils.cleanupFileList = originalCleanup;
                }
            });
        }
    });

    describe('File encoding diagnostics', () => {
        before(() => tl.setResourcePath(path.join(__dirname, '../task.json')));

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
