import * as path from 'path';
import * as assert from 'assert';
import * as tl from 'azure-pipelines-task-lib';
import * as fs from 'fs';
import * as libMocker from 'azure-pipelines-task-lib/lib-mocker';
import { neutralizeLoggingCommandMarker, sanitizeForLoggingCommand } from '../sanitize';

describe('VsTest Suite', function() {
    this.timeout(90000);

    if (!tl.osType().match(/^Win/)) {
        return;
    }

    before((done) => {
        done();
    });

    it('InputDataContract parity between task and dtaExecutionhost', (done: Mocha.Done) => {
        console.log('TestCaseName: InputDataContract parity between task and dtaExecutionhost');

        console.log('\n');

        // Read the output of the parity tool and get the json representation of the C# data contract class
        const inputDataContractParityTool = tl.tool(path.join(__dirname, './InputDataContractParityTool.exe'));
        inputDataContractParityTool.arg('../_build/Tasks/VsTestV2/Modules/MS.VS.TestService.Common.dll');
        const inputDataContractParityToolOutput = JSON.parse(inputDataContractParityTool.execSync().stdout);

        // Read the typescript representation of the data contract interface
        const inputDataContractInterfaceFileContents = fs.readFileSync('../Tasks/VsTestV2/inputdatacontract.ts', 'utf8').toString();
        const listOfInterfaces = inputDataContractInterfaceFileContents.replace(/export interface (.*) \{([\s][^{}]*)+\}(\s)*/g, '$1 ').trim().split(' ');

        const interfacesDictionary : { [key: string] : any } = <{ [key: string] : any} >{};

        listOfInterfaces.forEach(interfaceName => {
            const regex = new RegExp(interfaceName + ' \\{\\s([\\s][^\\{\\}]*)+\\}');
            const interfaceContents = inputDataContractInterfaceFileContents.match(regex)[1];

            const interfaceProperties = interfaceContents.replace(/(\w+) \: (\w+([\[\]])*)\;/g, '$1 $2').split('\n');
            const interfacePropertiesDictionary : { [key: string] : string } = <{ [key: string] : string }>{};
            interfaceProperties.forEach(property => {
                property = property.trim();
                interfacePropertiesDictionary[property.split(' ')[0]] = property.split(' ')[1];
            });

            interfacesDictionary[interfaceName] = interfacePropertiesDictionary;
        });

        console.log('#######################################################################################################################');
        console.log('Ensure that the interfaces file is well formatted without extra newlines or whitespaces as the parser this test uses depends on the correct formatting of the inputdatacontract.ts file');
        console.log('#######################################################################################################################');
        
        checkParity(inputDataContractParityToolOutput, interfacesDictionary, interfacesDictionary.InputDataContract);

        function checkParity(dataContractObject: any, interfacesDictionary: any, subInterface: any) {

            if (dataContractObject === null || dataContractObject === undefined ) {
                return;
            }

            const keys = Object.keys(dataContractObject);

            for (const index in Object.keys(dataContractObject)) {

                if (typeof dataContractObject[keys[index]] !== 'object') {

                    //console.log(`${keys[index]}:${dataContractObject[keys[index]]} ===> ${subInterface.hasOwnProperty(keys[index])}, ${subInterface[keys[index]] === dataContractObject[keys[index]]}`);
                    assert(subInterface.hasOwnProperty(keys[index]), `${keys[index]} not present in the typescript version of the data contract.`);
                    assert(subInterface[keys[index]] === dataContractObject[keys[index]], `Data type of ${keys[index]} in typescript is ${subInterface[keys[index]]} and in C# is ${dataContractObject[keys[index]]}`);
                    delete subInterface[keys[index]];

                } else {
                    //console.log(`${keys[index]}:${JSON.stringify(dataContractObject[keys[index]])} ===> ${subInterface.hasOwnProperty(keys[index])}`);
                    assert(subInterface.hasOwnProperty(keys[index]), `${keys[index]} not present in the typescript version of the data contract.`);
                    checkParity(dataContractObject[keys[index]], interfacesDictionary, interfacesDictionary[keys[index]]);
                    delete subInterface[keys[index]];
                }
            }

            //console.log(JSON.stringify(subInterface));
            assert(Object.keys(subInterface).length === 1, `${JSON.stringify(subInterface)} properties are not present in the C# data contract.`);
        }

        done();
    });
});

// ---------------------------------------------------------------------------
// versionfinder.ts unit tests (PowerShell Get-ItemProperty change)
// ---------------------------------------------------------------------------

function createMockToolRunner(stdout: string) {
    return {
        arg: function() { return this; },
        line: function() { return this; },
        execSync: function() {
            return { stdout, stderr: '', code: 0 };
        }
    };
}

function createSequentialMockToolRunners(outputs: string[]) {
    let callIndex = 0;
    return function() {
        const stdout = callIndex < outputs.length ? outputs[callIndex] : '';
        callIndex++;
        return createMockToolRunner(stdout);
    };
}

const mockCi = { publishEvent: function(_data: object) {} };
const mockRegedit = {};

function makeTlMock(powershellStdout: string) {
    return {
        tool: function(_toolName: string) {
            return createMockToolRunner(powershellStdout);
        },
        error: function(_msg: string) {},
        warning: function(_msg: string) {},
        debug: function(_msg: string) {},
        loc: function(key: string, ...args: any[]) {
            return args.length ? `${key}:${args.join(',')}` : key;
        },
        getVariable: function(_name: string) { return ''; },
        assertAgent: function(_version: string) {}
    };
}

function makeTlMockWithSequentialOutputs(outputs: string[]) {
    const toolFactory = createSequentialMockToolRunners(outputs);
    return {
        tool: toolFactory,
        error: function(_msg: string) {},
        warning: function(_msg: string) {},
        debug: function(_msg: string) {},
        loc: function(key: string, ...args: any[]) {
            return args.length ? `${key}:${args.join(',')}` : key;
        },
        getVariable: function(_name: string) { return ''; },
        assertAgent: function(_version: string) {}
    };
}

function makeHelpersMock(fileExists: boolean = true) {
    return {
        Helper: {
            pathExistsAsFile: function(_p: string) { return fileExists; },
            pathExistsAsDirectory: function(_p: string) { return false; },
            isNullOrWhitespace: function(s: string) {
                return s === null || s === undefined || s.replace(/\s/g, '').length < 1;
            },
            trimString: function(s: string) { return s ? s.trim() : s; },
            getVSVersion: function(v: number) { return v.toString(); },
            isToolsInstallerFlow: function(_config: any) { return false; }
        },
        Constants: {
            vsTestLocationString: 'location',
            vsTestVersionString: 'version'
        }
    };
}

const fakeVsTestLocation = 'C:\\VS\\IDE\\Extensions\\TestPlatform\\vstest.console.exe';

function makeTestConfig(vsTestVersion: string = '17.0'): any {
    return {
        vsTestVersion,
        vsTestLocationMethod: 'location',
        vsTestLocation: fakeVsTestLocation,
        vsTestVersionDetails: null
    };
}

function loadVersionfinder() {
    return require('../versionfinder') as typeof import('../versionfinder');
}

describe('VsTestV2 sanitizeForLoggingCommand', function() {
    it('neutralizes logging commands without changing ordinary selector text', function() {
        const sourceFilter = '**\\*Tests.dll,##vso[task.setvariable variable=marker;]value,##VSO[task.debug]message,##[warning]message';

        assert.strictEqual(
            sanitizeForLoggingCommand(sourceFilter),
            '**\\*Tests.dll,##_vso[task.setvariable variable=marker;]value,##_vso[task.debug]message,##_[warning]message'
        );
    });

    it('preserves multiline selectors that do not contain logging commands', function() {
        const sourceFilter = '**\\*Tests.dll\n!**\\obj\\**';

        assert.strictEqual(sanitizeForLoggingCommand(sourceFilter), sourceFilter);
    });
});

describe('VsTestV2 neutralizeLoggingCommandMarker', function() {
    it('rewrites only the logging command marker, in any case and position', function() {
        assert.strictEqual(
            neutralizeLoggingCommandMarker('Name=X ##vso[a]1\n##VSO[b]2 ##[warning]w ## text'),
            'Name=X ##_vso[a]1\n##_vso[b]2 ##[warning]w ## text'
        );
    });

    it('leaves ordinary values, near misses and unset values unchanged', function() {
        assert.strictEqual(neutralizeLoggingCommandMarker('Name~Smoke&Priority=1'), 'Name~Smoke&Priority=1');
        assert.strictEqual(neutralizeLoggingCommandMarker('#vso[x] ## vso[x] ##vso x'), '#vso[x] ## vso[x] ##vso x');
        assert.strictEqual(neutralizeLoggingCommandMarker(''), '');
        assert.strictEqual(neutralizeLoggingCommandMarker(undefined), undefined);
    });
});

function makeLocationDiagnosticTlMock(vsTestLocation: string, extraInputs: { [name: string]: string } = {}, pathInputs: { [name: string]: string } = {}) {
    const inputs: { [name: string]: string } = {
        testSelector: 'testAssemblies',
        searchFolder: 'C:\\Sources',
        resultsFolder: 'TestResults',
        vstestLocationMethod: 'location',
        vsTestLocation,
        ...extraInputs
    };

    return {
        getInput: function(name: string) { return inputs[name]; },
        getBoolInput: function(_name: string) { return false; },
        getPathInput: function(name: string) { return pathInputs[name]; },
        getDelimitedInput: function(_name: string) { return ['**\\*Tests.dll']; },
        filePathSupplied: function(name: string) { return pathInputs[name] !== undefined; },
        getVariable: function(name: string) { return name === 'Agent.TempDirectory' ? 'C:\\AgentTemp' : undefined; },
        setVariable: function(_name: string, _value: string) {},
        getEndpointAuthorization: function(_id: string, _optional: boolean) { return { parameters: {} }; },
        debug: function(_msg: string) {},
        warning: function(_msg: string) {},
        loc: function(key: string, ...args: any[]) {
            return args.length ? `${key}:${args.join(',')}` : key;
        }
    };
}

function makeLocationDiagnosticHelpersMock() {
    return {
        Helper: {
            isNullOrWhitespace: function(s: string) {
                return s === null || s === undefined || s.replace(/\s/g, '').length < 1;
            },
            isNullEmptyOrUndefined: function(s: string) { return s === null || s === undefined || s === ''; },
            pathExistsAsDirectory: function(_p: string) { return true; },
            stringToBool: function(_s: string) { return false; },
            isDebugEnabled: function() { return false; },
            isToolsInstallerFlow: function(_config: any) { return false; },
            GetTempFolder: function() { return 'C:\\AgentTemp'; },
            GenerateTempFile: function(fileName: string) { return `C:\\AgentTemp\\${fileName}`; }
        },
        Constants: {
            vsTestLocationString: 'location',
            vsTestVersionString: 'version'
        }
    };
}

function captureConsoleLog(action: () => void): string[] {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: any[]) => { lines.push(args.join(' ')); };
    try {
        action();
    } finally {
        console.log = originalLog;
    }
    return lines;
}

describe('VsTestV2 location diagnostics', function() {
    this.timeout(10000);

    // Inert markers: shaped like logging commands, but they do not name real commands.
    // They begin new output lines (LF and CRLF) and also appear mid-line.
    const vsTestLocation = 'C:\\Tools\\testplatform\n##vso[inert.marker]one\r\n##VSO[inert.marker]two ##[inert]three';
    const sanitizedDiagnostic = 'vstestLocationSpecified:vstest.console.exe,C:\\Tools\\testplatform\n##_vso[inert.marker]one\r\n##_vso[inert.marker]two ##_[inert]three';

    before(function() {
        libMocker.enable({ useCleanCache: true, warnOnUnregistered: false });
    });

    after(function() {
        libMocker.disable();
    });

    beforeEach(function() {
        libMocker.registerMock('azure-pipelines-task-lib/task', makeLocationDiagnosticTlMock(vsTestLocation));
        libMocker.registerMock('azure-pipelines-task-lib/toolrunner', {});
        libMocker.registerMock('./helpers', makeLocationDiagnosticHelpersMock());
        libMocker.registerMock('./cieventlogger', { publishEvent: function() {}, publishTelemetry: function() {} });
        libMocker.registerMock('./versionfinder', {
            getVsTestRunnerDetails: function(config: any) {
                config.vsTestVersionDetails = { isResponseFileSupported: function() { return false; } };
            }
        });
        libMocker.registerMock('regedit', mockRegedit);
    });

    afterEach(function() {
        libMocker.deregisterAll();
        libMocker.resetCache();
    });

    function locationDiagnostics(lines: string[]): string[] {
        return lines.filter(line => line.startsWith('vstestLocationSpecified:'));
    }

    function unneutralizedLoggingCommands(lines: string[]): string[] {
        return lines.filter(line => /##vso\[|##\[/i.test(line));
    }

    it('sanitizes the inputparser diagnostic and keeps the tool path', function() {
        const inputParser = require('../inputparser') as typeof import('../inputparser');
        let inputDataContract: any;

        const output = captureConsoleLog(() => {
            inputDataContract = inputParser.parseInputsForNonDistributedTestRun();
        });

        assert.deepStrictEqual(locationDiagnostics(output), [sanitizedDiagnostic]);
        assert.deepStrictEqual(unneutralizedLoggingCommands(output), []);
        assert.strictEqual(inputDataContract.VsTestConsolePath, vsTestLocation);
    });

    it('sanitizes the taskinputparser diagnostic and keeps the tool path', function() {
        const taskInputParser = require('../taskinputparser') as typeof import('../taskinputparser');
        let vsTestConfiguration: any;

        const output = captureConsoleLog(() => {
            vsTestConfiguration = taskInputParser.getvsTestConfigurations();
        });

        assert.deepStrictEqual(locationDiagnostics(output), [sanitizedDiagnostic]);
        assert.deepStrictEqual(unneutralizedLoggingCommands(output), []);
        assert.strictEqual(vsTestConfiguration.vsTestLocation, vsTestLocation);
    });
});

describe('VsTestV2 untrusted input neutralization', function() {
    this.timeout(10000);

    // Inert markers: shaped like logging commands, but they do not name real commands.
    // They begin new output lines (LF and CRLF) and also appear mid-line.
    const hostileValue = 'Name=CONTROL\n##vso[inert.marker]one\r\n##VSO[inert.marker]two ##[inert]three';
    const neutralizedValue = 'Name=CONTROL\n##_vso[inert.marker]one\r\n##_vso[inert.marker]two ##[inert]three';
    const ordinaryFilter = 'Name~Smoke&Priority=1|FullyQualifiedName!~Slow';

    before(function() {
        libMocker.enable({ useCleanCache: true, warnOnUnregistered: false });
    });

    after(function() {
        libMocker.disable();
    });

    afterEach(function() {
        libMocker.deregisterAll();
        libMocker.resetCache();
    });

    function registerMocks(inputs: { [name: string]: string }, pathInputs: { [name: string]: string } = {}) {
        libMocker.registerMock('azure-pipelines-task-lib/task', makeLocationDiagnosticTlMock('C:\\Tools\\testplatform', inputs, pathInputs));
        libMocker.registerMock('azure-pipelines-task-lib/toolrunner', {});
        libMocker.registerMock('./helpers', makeLocationDiagnosticHelpersMock());
        libMocker.registerMock('./cieventlogger', { publishEvent: function() {}, publishTelemetry: function() {} });
        libMocker.registerMock('./versionfinder', {
            getVsTestRunnerDetails: function(config: any) {
                config.vsTestVersionDetails = { isResponseFileSupported: function() { return false; } };
            }
        });
        libMocker.registerMock('regedit', mockRegedit);
    }

    function unneutralizedLoggingCommands(lines: string[]): string[] {
        return lines.filter(line => /##vso\[/i.test(line));
    }

    const hostileInputs = {
        testFiltercriteria: hostileValue,
        otherConsoleOptions: hostileValue,
        overrideTestrunParameters: hostileValue,
        testRunTitle: hostileValue,
        searchFolder: hostileValue,
        pathtoCustomTestAdapters: hostileValue
    };
    const hostilePathInputs = { runSettingsFile: hostileValue };

    function assertNeutralizedPath(actual: string) {
        // path.resolve prefixes the working directory; the payload must survive only in neutralized form.
        assert.ok(actual.includes('##_vso[inert.marker]one'), 'neutralized marker is kept in the resolved path');
        assert.ok(!/##vso\[/i.test(actual), 'path still contains a logging command marker');
    }

    it('taskinputparser neutralizes the filter and free-text inputs for both logging and the tool', function() {
        registerMocks(hostileInputs, hostilePathInputs);
        const taskInputParser = require('../taskinputparser') as typeof import('../taskinputparser');
        let config: any;

        const output = captureConsoleLog(() => {
            config = taskInputParser.getvsTestConfigurations();
        });

        assert.strictEqual(config.testcaseFilter, neutralizedValue);
        assert.strictEqual(config.otherConsoleOptions, neutralizedValue);
        assert.strictEqual(config.overrideTestrunParameters, neutralizedValue);
        assert.strictEqual(config.testRunTitle, neutralizedValue);
        assertNeutralizedPath(config.testDropLocation);
        assertNeutralizedPath(config.pathtoCustomTestAdapters);
        assertNeutralizedPath(config.settingsFile);
        assert.ok(output.some(line => line.startsWith('testFilterCriteriaInput:')), 'filter diagnostic is still logged');
        assert.deepStrictEqual(unneutralizedLoggingCommands(output), []);
    });

    it('inputparser neutralizes the filter and free-text inputs for both logging and the data contract', function() {
        registerMocks(hostileInputs, hostilePathInputs);
        const inputParser = require('../inputparser') as typeof import('../inputparser');
        let contract: any;

        const output = captureConsoleLog(() => {
            contract = inputParser.parseInputsForNonDistributedTestRun();
        });

        assert.strictEqual(contract.TestSelectionSettings.TestCaseFilter, neutralizedValue);
        assert.strictEqual(contract.ExecutionSettings.AdditionalConsoleParameters, neutralizedValue);
        assert.strictEqual(contract.ExecutionSettings.OverridenParameters, neutralizedValue);
        assert.strictEqual(contract.TestReportingSettings.TestRunTitle, neutralizedValue);
        assertNeutralizedPath(contract.TestSelectionSettings.SearchFolder);
        assertNeutralizedPath(contract.ExecutionSettings.PathToCustomTestAdapters);
        assertNeutralizedPath(contract.ExecutionSettings.SettingsFile);
        assert.ok(output.some(line => line.startsWith('testFilterCriteriaInput:')), 'filter diagnostic is still logged');
        assert.deepStrictEqual(unneutralizedLoggingCommands(output), []);
    });

    it('leaves an ordinary filter unchanged in both parsers', function() {
        registerMocks({ testFiltercriteria: ordinaryFilter });
        const taskInputParser = require('../taskinputparser') as typeof import('../taskinputparser');
        const inputParser = require('../inputparser') as typeof import('../inputparser');
        let config: any;
        let contract: any;

        const output = captureConsoleLog(() => {
            config = taskInputParser.getvsTestConfigurations();
            contract = inputParser.parseInputsForNonDistributedTestRun();
        });

        assert.strictEqual(config.testcaseFilter, ordinaryFilter);
        assert.strictEqual(contract.TestSelectionSettings.TestCaseFilter, ordinaryFilter);
        assert.ok(output.includes('testFilterCriteriaInput:' + ordinaryFilter));
    });

    it('accepts an unset filter and free-text inputs', function() {
        registerMocks({});
        const taskInputParser = require('../taskinputparser') as typeof import('../taskinputparser');
        const inputParser = require('../inputparser') as typeof import('../inputparser');

        assert.doesNotThrow(() => captureConsoleLog(() => {
            taskInputParser.getvsTestConfigurations();
            inputParser.parseInputsForNonDistributedTestRun();
        }));
    });
});

describe('VsTestV2 – versionfinder.ts (PowerShell Get-ItemProperty change)', function() {
    this.timeout(10000);

    before(function() {
        libMocker.enable({ useCleanCache: true, warnOnUnregistered: false });
    });

    after(function() {
        libMocker.disable();
    });

    afterEach(function() {
        libMocker.deregisterAll();
        libMocker.resetCache();
    });

    function setupMocks(powershellOutput: string, fileExists: boolean = true) {
        libMocker.registerMock('azure-pipelines-task-lib/task', makeTlMock(powershellOutput));
        libMocker.registerMock('azure-pipelines-task-lib/toolrunner', {});
        libMocker.registerMock('./helpers', makeHelpersMock(fileExists));
        libMocker.registerMock('./cieventlogger', mockCi);
        libMocker.registerMock('regedit', mockRegedit);
    }

    function setupMocksWithSequentialOutputs(outputs: string[], fileExists: boolean = true) {
        libMocker.registerMock('azure-pipelines-task-lib/task', makeTlMockWithSequentialOutputs(outputs));
        libMocker.registerMock('azure-pipelines-task-lib/toolrunner', {});
        libMocker.registerMock('./helpers', makeHelpersMock(fileExists));
        libMocker.registerMock('./cieventlogger', mockCi);
        libMocker.registerMock('regedit', mockRegedit);
    }

    it('parses VS2022 (v17) version string returned directly by PowerShell', function() {
        setupMocks('17.0.33.0\n');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should be set');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 17);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 0);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 33);
    });

    it('parses v15 version string and sets Dev15VSTestVersion', function() {
        setupMocks('15.9.28307.1500\n');
        const vf = loadVersionfinder();
        const config = makeTestConfig('15.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should be set');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 15);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 9);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 28307);
    });

    it('parses v14 version string and sets Dev14VSTestVersion', function() {
        setupMocks('14.0.25420.0\n');
        const vf = loadVersionfinder();
        const config = makeTestConfig('14.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should be set');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 14);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 0);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 25420);
    });

    it('correctly trims trailing whitespace/newline from PowerShell output', function() {
        setupMocks('17.0.33.0\r\n');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails);
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 17);
    });

    it('uses three-part version (no fourth segment) when output has exactly 3 parts', function() {
        setupMocks('17.0.33');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails);
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 17);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 33);
    });

    it('skips PowerShell and hard-codes version 16.0.0 for the v16.0 temporary hack', function() {
        setupMocks('SHOULD_NOT_PARSE');
        const vf = loadVersionfinder();
        const config = makeTestConfig('16.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should still be set via the 16.0 hack');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 16);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 0);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 0);
    });

    it('throws when PowerShell returns empty output', function() {
        setupMocks('');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message === 'ErrorReadingVstestVersion',
            'should throw ErrorReadingVstestVersion for empty output'
        );
    });

    it('throws when PowerShell returns only whitespace', function() {
        setupMocks('   \n   ');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message === 'ErrorReadingVstestVersion'
        );
    });

    it('throws UnexpectedVersionString when output has fewer than 3 dot-separated parts', function() {
        setupMocks('17.0');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message.startsWith('UnexpectedVersionString'),
            'should throw UnexpectedVersionString for a two-part version'
        );
    });

    it('throws UnexpectedVersionString when version parts are non-numeric', function() {
        setupMocks('abc.def.ghi.jkl');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message.startsWith('UnexpectedVersionString'),
            'should throw UnexpectedVersionString for non-numeric version parts'
        );
    });

    it('extracts version from text with surrounding non-numeric content (regression #21998)', function() {
        setupMocks('VSTest version 18.3.0 (x64)\n');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should be set');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 18);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 3);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 0);
    });

    it('throws UnexpectedVersionString when output has no digits at all', function() {
        setupMocks('hdhdh.djjd.djjd.jdjd');
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message.startsWith('UnexpectedVersionString'),
            'should throw UnexpectedVersionString for output with no digits'
        );
    });

    it('falls back to wmic when primary Get-ItemProperty returns empty', function() {
        setupMocksWithSequentialOutputs(['', 'Version=17.0.33.0\n']);
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        vf.getVsTestRunnerDetails(config);

        assert.ok(config.vsTestVersionDetails, 'vsTestVersionDetails should be set via wmic fallback');
        assert.strictEqual(config.vsTestVersionDetails.majorVersion, 17);
        assert.strictEqual(config.vsTestVersionDetails.minorversion, 0);
        assert.strictEqual(config.vsTestVersionDetails.patchNumber, 33);
    });

    it('throws ErrorReadingVstestVersion when both primary and wmic fallback return empty', function() {
        setupMocksWithSequentialOutputs(['', '']);
        const vf = loadVersionfinder();
        const config = makeTestConfig('17.0');

        assert.throws(
            () => vf.getVsTestRunnerDetails(config),
            (err: Error) => err.message === 'ErrorReadingVstestVersion',
            'should throw ErrorReadingVstestVersion when both methods fail'
        );
    });
});
