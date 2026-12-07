import Q = require('q');
import assert = require('assert');
import path = require('path');
import cp = require('child_process');
const ff = require(path.join(__dirname, '..', 'find-files-legacy.js'));
import { MockTestRunner } from 'azure-pipelines-task-lib/mock-test';
import { TaskCommand } from 'azure-pipelines-task-lib/taskcommand';

describe('PublishTestResultsV1 Find files legacy suite', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);

    let data = path.join(__dirname, 'data');

    before((done) => {
        Q.longStackSupport = true;
        done();
    });

    after(function () {
    });

    it('Search simple pattern', (done) => {
        let test = ff.findFiles(path.join(data, '*.log'));
        assert(test.length === 2);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        done();
    });

    it('Search multiple patterns', (done) => {
        let test = ff.findFiles([path.join(data, '*.log'), path.join(data, '*.txt')]);
        assert(test.length === 4);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        assert(test[2] === posixFormat(path.join(data, 'a.txt')));
        assert(test[3] === posixFormat(path.join(data, 'b.txt')));
        done();
    });

    it('Search simple pattern with (+:) filter', (done) => {
        let test = ff.findFiles('+:' + path.join(data, '*.log'));
        assert(test.length === 2);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        done();
    });

    it('Search multiple patterns with (+:) filter', (done) => {
        let test = ff.findFiles(['+:' + path.join(data, '*.log'), '+:' + path.join(data, '*.txt')]);
        assert(test.length === 4);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        assert(test[2] === posixFormat(path.join(data, 'a.txt')));
        assert(test[3] === posixFormat(path.join(data, 'b.txt')));
        done();
    });

    it('Search simple pattern with (+:) filter and (-:) filter', (done) => {
        let test = ff.findFiles(['+:' + path.join(data, '*.log'), '-:' + path.join(data, 'a*')]);
        assert(test.length === 1);
        assert(test[0] === posixFormat(path.join(data, 'b.log')));
        done();
    });

    it('Search simple pattern with exclude files', (done) => {
        let test = ff.findFiles(['+:' + path.join(data, '*'), '-:' + path.join(data, 'a*')]);
        assert(test.length === 3);
        done();
    });

    it('Search recursively with include files', (done) => {
        let test = ff.findFiles(['+:' + path.join(data, '**', '*.log')]);
        assert(test.length === 4);
        done();
    });

    it('Search recursively with exclude files', (done) => {
        let test = ff.findFiles([path.join(data, '**', '*'), '-:' + path.join(data, '**', '*.log')]);
        assert(test.length === 6);
        done();
    });

    it('Search recursively with include files and exclude files', (done) => {
        let test = ff.findFiles(['+:' + path.join(data, '**', '*.log'), '-:' + path.join(data, '**', 'a*')]);
        assert(test.length === 2);
        done();
    });

    it('Search recursively with exclude files with ignore dir', (done) => {
        let test = ff.findFiles([path.join(data, '**', '*'), '-:' + path.join(data, '**', '*.log')], true);
        assert(test.length === 7);
        done();
    });

    it('Search simple pattern (relative path) starting with ..', (done) => {
        let relativePath = path.relative(process.cwd(), path.join(__dirname, 'data', '*.log'));
        let test = ff.findFiles(relativePath);
        assert(test.length === 2);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        done();
    });

    it('Search simple pattern (relative path)', (done) => {
        let relativePath = path.relative(process.cwd(), path.join(__dirname, 'data', '*.log'));
        let test = ff.findFiles(path.join('L0', '..', relativePath));
        assert(test.length === 2);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        done();
    });

    it('Search pattern seperated by semi-colon(delimiter)', (done) => {
        let test = ff.findFiles(path.join(data, '*.log') + ";" + path.join(data, '*.txt'));
        assert(test.length === 4);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        assert(test[1] === posixFormat(path.join(data, 'b.log')));
        assert(test[2] === posixFormat(path.join(data, 'a.txt')));
        assert(test[3] === posixFormat(path.join(data, 'b.txt')));
        done();
    });

    it('Search pattern seperated by semi-colon(delimiter)', (done) => {
        let test = ff.findFiles(path.join(data, 'a*') + ";-:" + path.join(data, 'a.txt'));
        assert(test.length === 1);
        assert(test[0] === posixFormat(path.join(data, 'a.log')));
        done();
    });

    it('Publish test results with resultFiles filter that does not match with any files', function (done: Mocha.Done) {
        const testPath = path.join(__dirname, 'L0FilterDoesNotMatchAnyFile.js')
        const tr: MockTestRunner = new MockTestRunner(testPath);
        tr.run();

        assert(tr.stderr.length == 0, 'should not have written to stderr. error: ' + tr.stderr);
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.invokedToolCount == 0, 'should exit before running PublishTestResults');
        done();
    });

    it('Publish test results with resultFiles filter that matches with some files', function (done: Mocha.Done) {
        const testPath = path.join(__dirname, 'L0FilterMatchesSomeFile.js')
        const tr: MockTestRunner = new MockTestRunner(testPath);
        tr.run();

        assert(tr.stderr.length == 0, 'should not have written to stderr. error: ' + tr.stderr);
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.search(/##vso\[results.publish type=JUnit;mergeResults=true;resultFiles=/) >= 0, 'should publish test results.');
        done();
    });

    it('Publish test results with resultFiles as file path', function (done: Mocha.Done) {
        const testPath = path.join(__dirname, 'L0ResultFilesAsFilePath.js')
        const tr: MockTestRunner = new MockTestRunner(testPath);
        tr.run();

        assert(tr.stderr.length == 0, 'should not have written to stderr. error: ' + tr.stderr);
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.search(/##vso\[results.publish type=JUnit;resultFiles=/) >= 0, 'should publish test results.');
        done();
    });

    it('Publish test results when test result files input is not provided', function (done: Mocha.Done) {
        const testPath = path.join(__dirname, 'L0InputIsNotProvided.js')
        const tr: MockTestRunner = new MockTestRunner(testPath);
        tr.run();

        assert(tr.stdout.length > 0, 'should have written to stderr');
        assert(tr.stdout.indexOf('Input required: testResultsFiles') >= 0, 'wrong error message: "' + tr.stdout + '"');
        assert(tr.failed, 'task should have failed');
        assert(tr.invokedToolCount == 0, 'should exit before running PublishTestResults');

        done();
    });

    it('Publish test results when test runner type input is not provided', function (done: Mocha.Done) {
        const testPath = path.join(__dirname, 'L0TestRunnerTypeIsNotProvided.js')
        const tr: MockTestRunner = new MockTestRunner(testPath);
        tr.run();

        assert(tr.stdout.length > 0, 'should have written to stdout');
        assert(tr.stdout.indexOf('Input required: testRunner') >= 0, 'wrong error message: "' + tr.stdout + '"');
        assert(tr.failed, 'task should have failed');
        assert(tr.invokedToolCount == 0, 'should exit before running PublishTestResults');

        done();
    });

});

describe('PublishTestResultsV1 logging-command property encoding', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);

    const powershellExe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

    before(function () {
        const probe = cp.spawnSync(powershellExe, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']);
        if (probe.error) {
            this.skip();
        }
    });

    it('Escape-LoggingCommandProperty matches task-lib command properties', function () {
        const cases = [
            'PTR_CONTROL',
            '100%Complete',
            '%',
            '%0A',
            'a\nb',
            'a\rb',
            'a]b',
            'a;b',
            '%\r\n];'
        ];
        const actual = escapeWithTaskPs1(cases);
        assert.deepEqual(
            actual.map(value => `##vso[test value=${value};]`),
            cases.map(value => new TaskCommand('test', { value }, '').toString())
        );
        assert.strictEqual(actual[1], '100%AZP25Complete');
        assert.strictEqual(escapeWithTaskPs1([''])[0], '');
    });

    it('results.publish Write-Host stays one line when title contains LF', function () {
        const title = 'PTR_CONTROL\ntrailing';
        const escaped = escapeWithTaskPs1([title])[0];
        const command = '##vso[results.publish type=JUnit;mergeResults=False;publishRunAttachments=True;resultFiles=results.xml;platform=;config=;testRunSystem=VSTS - PTR;runTitle=' + escaped + ';]';
        assert.strictEqual(command.indexOf('\n'), -1, 'logging command must not contain LF');
        assert.strictEqual(command.indexOf('\r'), -1, 'logging command must not contain CR');
        assert(command.indexOf('%0A') >= 0, 'newline in runTitle should be encoded as %0A');
    });
});

function escapeWithTaskPs1(values: string[]): string[] {
    const taskPs1 = path.join(__dirname, '..', 'PublishTestResults.ps1');
    const harness = [
        "$ErrorActionPreference = 'Stop'",
        '$raw = Get-Content -LiteralPath $env:PTR_V1_PS1 -Raw -Encoding UTF8',
        "$start = $raw.IndexOf('Function Escape-LoggingCommandProperty')",
        "if ($start -lt 0) { throw 'Escape-LoggingCommandProperty not found' }",
        "$end = $raw.IndexOf('Write-Verbose', $start)",
        "if ($end -le $start) { throw 'Escape-LoggingCommandProperty terminator not found' }",
        'Invoke-Expression $raw.Substring($start, $end - $start)',
        '$inputs = $env:PTR_V1_CASES | ConvertFrom-Json',
        '$outputs = New-Object System.Collections.Generic.List[string]',
        'foreach ($item in @($inputs)) { [void]$outputs.Add([string](Escape-LoggingCommandProperty $item)) }',
        'ConvertTo-Json -Compress -InputObject @($outputs.ToArray())'
    ].join('\n');

    const result = cp.spawnSync(powershellExeName(), ['-NoProfile', '-NonInteractive', '-Command', harness], {
        env: Object.assign({}, process.env, {
            PTR_V1_PS1: taskPs1,
            PTR_V1_CASES: JSON.stringify(values)
        }),
        encoding: 'utf8'
    });

    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error('PowerShell escape harness failed: ' + (result.stderr || result.stdout || ('exit ' + result.status)));
    }

    const parsed = JSON.parse((result.stdout || '').trim());
    return Array.isArray(parsed) ? parsed : [parsed];
}

function powershellExeName(): string {
    return process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
}

function posixFormat(p: string): string {
    let path_regex = /\/\//;
    p = p.replace(/\\/g, '/');
    while (p.match(path_regex)) {
        p = p.replace(path_regex, '/');
    }
    return p;
}
