import assert = require('assert');
import path = require('path');
import os = require('os');
import process = require('process');
import fs = require('fs');

import * as ttm from 'azure-pipelines-task-lib/mock-test';

import { BuildOutput, BuildEngine } from 'azure-pipelines-tasks-codeanalysis-common/Common/BuildOutput';
import { PmdTool } from 'azure-pipelines-tasks-codeanalysis-common/Common/PmdTool';
import { CheckstyleTool } from 'azure-pipelines-tasks-codeanalysis-common/Common/CheckstyleTool';
import { FindbugsTool } from 'azure-pipelines-tasks-codeanalysis-common/Common/FindbugsTool';
import { AnalysisResult } from 'azure-pipelines-tasks-codeanalysis-common/Common/AnalysisResult';
import { extractGradleVersion } from '../Modules/environment';

//  need to detect current dir (e.g. for Node20 it will be GradleV3_Node20\Tests)
// __dirname - Current Dir(GradleV3\Tests)
const gradleFolder = path.basename(path.join(__dirname, '..'))

let isWindows: RegExpMatchArray = os.type().match(/^Win/);
let gradleWrapper: string = isWindows ? 'gradlew.bat' : 'gradlew';

let gradleFile: string = `/${gradleFolder}/node_modules/azure-pipelines-tasks-codeanalysis-common/sonar.gradle`;
let ccCoverageXmlFile: string = 'CCReport43F6D5EF/coverage.xml';
let checkstyleFile: string = `/${gradleFolder}/node_modules/azure-pipelines-tasks-codeanalysis-common/checkstyle.gradle`;
let findbugsFile: string = `/${gradleFolder}/node_modules/azure-pipelines-tasks-codeanalysis-common/findbugs.gradle`;
let pmdFile: string = `/${gradleFolder}/node_modules/azure-pipelines-tasks-codeanalysis-common/pmd.gradle`;
// Fix up argument paths for Windows
if (isWindows) {
    gradleFile = `\\${gradleFolder}\\node_modules\\azure-pipelines-tasks-codeanalysis-common\\sonar.gradle`;
    ccCoverageXmlFile = 'CCReport43F6D5EF\\coverage.xml';
    checkstyleFile = `\\${gradleFolder}\\node_modules\\azure-pipelines-tasks-codeanalysis-common\\checkstyle.gradle`;
    findbugsFile = `\\${gradleFolder}\\node_modules\\azure-pipelines-tasks-codeanalysis-common\\findbugs.gradle`;
    pmdFile = `\\${gradleFolder}\\node_modules\\azure-pipelines-tasks-codeanalysis-common\\pmd.gradle`;
}

 function assertFileDoesNotExistInDir(stagingDir:string, filePath:string): void {
    let directoryName: string = path.dirname(path.join(stagingDir, filePath));
    let fileName: string = path.basename(filePath);
    assert(fs.statSync(directoryName).isDirectory(), 'Expected directory did not exist: ' + directoryName);
    let directoryContents: string[] = fs.readdirSync(directoryName);
    assert(directoryContents.indexOf(fileName) === -1, `Expected file to not exist, but it does: ${filePath} Actual contents of ${directoryName}: ${directoryContents}`);
}

function assertBuildSummaryDoesNotContain(buildSummaryString: string, str: string): void {
    assert(buildSummaryString.indexOf(str) === -1, `Expected build summary to not contain: ${str} Actual: ${buildSummaryString}`);
}

function assertCodeAnalysisBuildSummaryDoesNotContain(stagingDir: string, unexpectedString: string): void {
    assertBuildSummaryDoesNotContain(fs.readFileSync(path.join(stagingDir, '.codeAnalysis', 'CodeAnalysisBuildSummary.md'), 'utf-8'), unexpectedString);
}

function assertFileExistsInDir(stagingDir:string, filePath:string) {
    let directoryName: string = path.dirname(path.join(stagingDir, filePath));
    let fileName: string = path.basename(filePath);
    assert(fs.statSync(directoryName).isDirectory(), 'Expected directory did not exist: ' + directoryName);
    let directoryContents: string[] = fs.readdirSync(directoryName);
    assert(directoryContents.indexOf(fileName) > -1, `Expected file did not exist: ${filePath} Actual contents of ${directoryName}: ${directoryContents}`);
}

function assertCodeAnalysisBuildSummaryContains(stagingDir: string, expectedString: string): void {
    assertBuildSummaryContains(path.join(stagingDir, '.codeAnalysis', 'CodeAnalysisBuildSummary.md'), expectedString);
}

function assertBuildSummaryContains(buildSummaryFilePath: string, expectedLine: string): void {
    let buildSummaryString: string = fs.readFileSync(buildSummaryFilePath, 'utf-8');

    assert(buildSummaryString.indexOf(expectedLine) > -1, `Expected build summary to contain: ${expectedLine} Actual: ${buildSummaryString}`);
}

function assertSonarQubeBuildSummaryContains(stagingDir: string, expectedString: string): void {
    assertBuildSummaryContains(path.join(stagingDir, '.sqAnalysis', 'SonarQubeBuildSummary.md'), expectedString);
}

function deleteFolderRecursive(path):void {
    if (fs.existsSync(path)) {
        fs.readdirSync(path).forEach(function(file, index) {
            let curPath: string = path + '/' + file;
            if (fs.lstatSync(curPath).isDirectory()) { // recurse
                deleteFolderRecursive(curPath);
            } else { // delete file
                fs.unlinkSync(curPath);
            }
        });
        fs.rmdirSync(path);
    }
}

function cleanTemporaryFolders():void {
    let testTempDir: string = path.join(__dirname, '_temp');
    deleteFolderRecursive(testTempDir);
}

function createTemporaryFolders(): void {
    let testTempDir: string = path.join(__dirname, '_temp');
    let sqTempDir: string = path.join(testTempDir, '.sqAnalysis');

    if (!fs.existsSync(testTempDir)) {
        fs.mkdirSync(testTempDir);
    }

    if (!fs.existsSync(sqTempDir)) {
        fs.mkdirSync(sqTempDir);
    }
}

describe('Gradle L0 Suite', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);

    before(async () => {
        process.env['ENDPOINT_AUTH_SYSTEMVSSCONNECTION'] = "{\"parameters\":{\"AccessToken\":\"token\"},\"scheme\":\"OAuth\"}";
        process.env['ENDPOINT_URL_SYSTEMVSSCONNECTION'] = "https://example.visualstudio.com/defaultcollection";
    });

    it('run gradle with all default inputs', async () => {
        let tp: string = path.join(__dirname, 'L0AllDefaultInputs.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.stdout.indexOf('GRADLE_OPTS is now set to -Xmx2048m') > 0);
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('runs gradle with child process output options', async () => {
        let tp: string = path.join(__dirname, 'L0ChildProcessOutputOptions.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.stdOutContained('Gradle run "properties" output source: childProcess'), 'should have run properties with child process output options');
            assert(tr.stdOutContained('Gradle run "--version" output source: childProcess'), 'should have run --version with child process output options');
            assert(tr.stdOutContained('Gradle run "clean build jacocoTestReport" output source: childProcess'), 'should have run build with child process output options');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with missing wrapperScript', async () => {
        let tp: string = path.join(__dirname, 'L0MissingWrapperScript.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('Input required: wrapperScript') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with INVALID wrapperScript', async () => {
        let tp: string = path.join(__dirname, 'L0InvalidWrapperScript.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            // /home/gradlew is from L0InvalidWrapperScript.ts
            assert(tr.stdout.indexOf('Not found /home/gradlew') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with cwd set to valid path', async () => {
        let tp: string = path.join(__dirname, 'L0ValidCwdPath.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
            // /home/repo/src is from L0ValidCwdPath.ts
            assert(tr.stdout.indexOf('cwd=/home/repo/src') > 0);
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with cwd set to INVALID path', async () => {
        let tp: string = path.join(__dirname, 'L0InvalidPath.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            // /home/repo/src2 is from L0InvalidPath.ts
            assert(tr.stdout.indexOf('Not found /home/repo/src2') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with options set', async () => {
        let tp: string = path.join(__dirname, 'L0OptionsSet.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            // ' /o /p t i /o /n /s build' is from L0OptionsSet.ts
            assert(tr.ran(gradleWrapper + ' /o /p t i /o /n /s build'), 'it should have run gradlew /o /p t i /o /n /s build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with tasks not set', async () => {
        let tp: string = path.join(__dirname, 'L0TasksNotSet.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('Input required: tasks') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with tasks set to multiple', async () => {
        let tp: string = path.join(__dirname, 'L0MultipleTasks.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' /o /p t i /o /n /s build test deploy'), 'it should have run gradlew /o /p t i /o /n /s build test deploy');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with missing publishJUnitResults input', async () => {
        let tp: string = path.join(__dirname, 'L0MissingPublishJUnitResultsInput.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with publishJUnitResults set to "garbage"', async () => {
        let tp: string = path.join(__dirname, 'L0GarbagePublishJUnitResults.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('fails if missing testResultsFiles input', async () => {
        let tp: string = path.join(__dirname, 'L0MissingTestResultsFilesInput.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('Input required: testResultsFiles') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('fails if missing javaHomeSelection input', async () => {
        let tp: string = path.join(__dirname, 'L0MissingJavaHomeSelectionInput.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.invokedToolCount === 0, 'should not have run gradle');
            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('Input required: javaHomeSelection') >= 0, 'wrong error message: "' + tr.stdout + '"');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with jdkVersion set to 1.8', async () => {
        let tp: string = path.join(__dirname, 'L0JDKVersion18.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.stdout.indexOf('Set JAVA_HOME to /user/local/bin/Java8') >= 0, 'JAVA_HOME not set correctly');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with jdkVersion set to 1.5', async () => {
        let tp: string = path.join(__dirname, 'L0JDKVersion15.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            if (isWindows) {
                // should have run reg query toolrunner once
                assert(tr.invokedToolCount === 1, 'should not have run gradle');
            } else {
                assert(tr.invokedToolCount === 0, 'should not have run gradle');
            }
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('loc_mock_FailedToLocateSpecifiedJVM') >= 0, 'JAVA_HOME set?');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('run gradle with Valid inputs but it fails', async () => {
        let tp: string = path.join(__dirname, 'L0ValidInputsFailure.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.ran(gradleWrapper + ' build FAIL'), 'it should have run gradlew build FAIL');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length > 0, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
            assert(tr.stdout.indexOf('FAILED') >= 0, 'It should have failed');
            assert(tr.stdout.search(/##vso\[results.publish type=JUnit;mergeResults=true;publishRunAttachments=true;resultFiles=\/user\/build\/fun\/test-results\/test-123.xml;\]/) >= 0);
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle build with publish test results.', async () => {
        let tp: string = path.join(__dirname, 'L0PublishTestResults.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.stdout.search(/##vso\[results.publish type=JUnit;mergeResults=true;publishRunAttachments=true;resultFiles=\/user\/build\/fun\/test-123.xml;\]/) >= 0);
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle build with publish test results with no matching test result files.', async () => {
        let tp: string = path.join(__dirname, 'L0PublishTestResultsNoMatchingResultFiles.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            await tr.runAsync();

            assert(tr.stdout.search(/##vso\[results.publish\]/) < 0, 'publish test results should not have got called.');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.search(/NoTestResults/) >= 0, 'should have produced a verbose message.');
            assert(tr.succeeded, 'task should have succeeded');
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle with SonarQube - Should run Gradle with all default inputs when SonarQube analysis disabled', async function() {
        let tp: string = path.join(__dirname, 'L0SQGradleDefaultSQDisabled.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.indexOf('task.issue type=warning;') < 0, 'should not have produced any warnings');
            assert(tr.ran(gradleWrapper + ' build'), 'it should have run only the default settings');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle with SonarQube - Should run Gradle with SonarQube', async function() {
        let tp: string = path.join(__dirname, 'L0SQ.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();
            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.indexOf('task.issue type=warning;') < 0, 'should not have produced any warnings');
            assert(tr.ran(gradleWrapper + ` build -I ${gradleFile} sonarqube`), 'should have run the gradle wrapper with the appropriate SonarQube arguments');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Single Module Gradle with Checkstyle and FindBugs and PMD', async function() {
        let tp: string = path.join(__dirname, 'L0SingleModuleCheckstyleFindBugsPMD.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(gradleWrapper + ` build -I ${checkstyleFile} -I ${findbugsFile} -I ${pmdFile}`),
                   'Ran Gradle with Checkstyle and Findbugs and Pmd');
            assert(tr.stdout.indexOf('task.addattachment type=Distributedtask.Core.Summary;name=loc_mock_codeAnalysisBuildSummaryTitle') > -1,
                   'should have uploaded a Code Analysis Report build summary');
            assert(tr.stdout.indexOf('artifact.upload artifactname=loc_mock_codeAnalysisArtifactSummaryTitle;') > -1,
                   'should have uploaded code analysis build artifacts');

            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsSomeFiles');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsSomeFiles');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsOneFile');

            let codeAnalysisStgDir: string = path.join(testStgDir, '.codeAnalysis', 'CA');

            // Test files were copied for module "root", build 14
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_main_Checkstyle.html');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_main_Checkstyle.xml');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_main_PMD.html');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_main_PMD.xml');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_test_Checkstyle.html');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_test_Checkstyle.xml');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_test_PMD.html');
            assertFileExistsInDir(codeAnalysisStgDir, '/root/14_test_PMD.xml');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle with code analysis - Only shows empty results for tools which are enabled', async function() {
        let tp: string = path.join(__dirname, 'L0CAEmptyResultsEnabledTools.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(gradleWrapper + ` build -I ${pmdFile}`), 'Ran Gradle with PMD');
            assert(tr.stdout.indexOf('task.addattachment type=Distributedtask.Core.Summary;name=loc_mock_codeAnalysisBuildSummaryTitle') > -1,
                   'should have uploaded a Code Analysis Report build summary');

            assert(tr.stdout.indexOf('artifact.upload artifactname=loc_mock_codeAnalysisArtifactSummaryTitle;') < 0,
                   'should not have uploaded code analysis build artifacts');

            assertCodeAnalysisBuildSummaryDoesNotContain(testStgDir, 'FindBugs found no violations.');
            assertCodeAnalysisBuildSummaryDoesNotContain(testStgDir, 'Checkstyle found no violations.');

            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_NoViolations');

            // There were no files to be uploaded - the CA folder should not exist
            let codeAnalysisStgDir: string = path.join(testStgDir, '.codeAnalysis');
            assertFileDoesNotExistInDir(codeAnalysisStgDir, 'CA');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle with code analysis - Does not upload artifacts if code analysis reports were empty', async function() {
        let tp: string = path.join(__dirname, 'L0CANoUploadArtifactsIfReportsEmpty.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            //var testSrcDir: string = path.join(__dirname, 'data', 'singlemodule-noviolations');
            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.indexOf('task.issue type=warning;') < 0, 'should not have produced any warnings');
            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.ran(gradleWrapper +
                   ` build -I ${checkstyleFile} -I ${findbugsFile} -I ${pmdFile}`),
                   'should have run Gradle with code analysis tools');

            assert(tr.stdout.indexOf('task.addattachment type=Distributedtask.Core.Summary;name=loc_mock_codeAnalysisBuildSummaryTitle') > -1,
                   'should have uploaded a Code Analysis Report build summary');

            assert(tr.stdout.indexOf('##vso[artifact.upload artifactname=loc_mock_codeAnalysisArtifactSummaryTitle;]') < 0,
                   'should not have uploaded a code analysis build artifact');

            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_NoViolations');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_NoViolations');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_NoViolations');

            // The .codeAnalysis dir should have been created to store the build summary, but not the report dirs
            let codeAnalysisStgDir: string = path.join(testStgDir, '.codeAnalysis');
            assertFileDoesNotExistInDir(codeAnalysisStgDir, 'CA');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Gradle with code analysis - Does nothing if the tools were not enabled', async function() {
        let tp: string = path.join(__dirname, 'L0CANoToolsEnabled.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            //var testSrcDir: string = path.join(__dirname, 'data', 'singlemodule');
            let testStgDir: string = path.join(__dirname, '_temp');

            createTemporaryFolders();

            await tr.runAsync();

            assert(tr.stdout.length > 0, 'should have written to stdout');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.indexOf('task.issue type=warning;') < 0, 'should not have produced any warnings');
            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.ran(gradleWrapper + ' build'), 'it should have run gradlew build');
            assert(tr.stdout.indexOf('task.addattachment type=Distributedtask.Core.Summary;name=loc_mock_codeAnalysisBuildSummaryTitle') < 0,
                   'should not have uploaded a Code Analysis Report build summary');
            assert(tr.stdout.indexOf('##vso[artifact.upload artifactname=loc_mock_codeAnalysisArtifactSummaryTitle;]') < 0,
                   'should not have uploaded a code analysis build artifact');

            // Nothing should have been created
            assertFileDoesNotExistInDir(testStgDir, '.codeAnalysis');

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Multi Module Gradle with Checkstyle and FindBugs and PMD', async function() {
        let tp: string = path.join(__dirname, 'L0MultiModuleCheckstyleFindBugsPMD.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 1, 'should have only run gradle 1 time');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(gradleWrapper +
                   ` build -I ${checkstyleFile} -I ${findbugsFile} -I ${pmdFile}`),
                   'should have run Gradle with code analysis tools');
            assert(tr.stdout.indexOf('task.addattachment type=Distributedtask.Core.Summary;name=loc_mock_codeAnalysisBuildSummaryTitle') > -1,
                   'should have uploaded a Code Analysis Report build summary');
            assert(tr.stdout.indexOf('artifact.upload artifactname=loc_mock_codeAnalysisArtifactSummaryTitle;') > -1,
                   'should have uploaded PMD build artifacts');

            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsOneFile');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsSomeFiles');
            assertCodeAnalysisBuildSummaryContains(testStgDir, 'loc_mock_codeAnalysisBuildSummaryLine_SomeViolationsOneFile');

            let codeAnalysisStgDir: string = path.join(testStgDir, '.codeAnalysis', 'CA');

            // Test files copied for module "module-one", build 211
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_main_Checkstyle.html');
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_main_Checkstyle.xml');
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_main_PMD.html');
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_main_PMD.xml');
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_test_Checkstyle.html');
            assertFileExistsInDir(codeAnalysisStgDir, 'module-one/211_test_Checkstyle.xml');

            // Test files were copied for module "module-two", build 211
            // None - the checkstyle reports have no violations and are not uploaded

            // Test files were copied for module "module-three", build 211
            // None - the pmd reports have no violations and are not uploaded

            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('No Code Coverage results succeed', async function() {
        let tp: string = path.join(__dirname, 'L0NoCodeCoverageSucceed.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 3, 'should have only run gradle 3 times');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(gradleWrapper + ` properties`), 'should have run Gradle with properties');
            assert(tr.ran(gradleWrapper + ` clean build jacocoTestReport`), 'should have run Gradle with code coverage');
            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('No Code Coverage results fail', async function() {
        let tp: string = path.join(__dirname, 'L0NoCodeCoverageFail.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            let testStgDir: string = path.join(__dirname, '_temp');

            await tr.runAsync();

            assert(tr.failed, 'task should have failed');
            assert(tr.invokedToolCount === 3, 'should have only run gradle 3 times');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.stdout.indexOf('loc_mock_NoCodeCoverage') > -1, 'should have given an error message');
            assert(tr.ran(gradleWrapper + ` properties`), 'should have run Gradle with properties');
            assert(tr.ran(gradleWrapper + ` clean build jacocoTestReport`), 'should have run Gradle with code coverage');
            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Appends correct code coverage data when gradle is 5.x or higher', async function() {
        let tp: string = path.join(__dirname, 'L0JacocoGradle5x.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 3, 'should have only run gradle 3 times');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(`${gradleWrapper} properties`), 'should have run Gradle with properties');
            assert(tr.ran(`${gradleWrapper} clean build jacocoTestReport`), 'should have run Gradle with code coverage');
            assert(tr.stdOutContained('Code coverage package is appending correct data (gradle 5.x and higher)'), 'should have appended correct code coverage plugin data');
            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    it('Appends correct code coverage data when gradle is 4.x or lower', async function() {
        let tp: string = path.join(__dirname, 'L0JacocoGradle4x.js');
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        try {
            createTemporaryFolders();

            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
            assert(tr.invokedToolCount === 3, 'should have only run gradle 3 times');
            assert(tr.stderr.length === 0, 'should not have written to stderr');
            assert(tr.ran(`${gradleWrapper} properties`), 'should have run Gradle with properties');
            assert(tr.ran(`${gradleWrapper} clean build jacocoTestReport`), 'should have run Gradle with code coverage');
            assert(tr.stdOutContained('Code coverage package is appending correct data (gradle 4.x and lower)'), 'should have appended correct code coverage plugin data');
            cleanTemporaryFolders();
        } catch (err) {
            console.log(tr.stdout);
            console.log(tr.stderr);
            console.log(err);
            throw err;
        }
    });

    // /* BEGIN Tools tests */
    function verifyModuleResult(results: AnalysisResult[], moduleName: string , expectedViolationCount: number, expectedFileCount: number, expectedReports: string[]) {
        let analysisResults = results.filter(ar => ar.moduleName === moduleName);
        assert(analysisResults !== null && analysisResults.length !== 0 , 'Null or empty array');
        assert(analysisResults.length === 1, 'The array does not have a single element');
        let analysisResult = analysisResults[0];

        assert(analysisResult.affectedFileCount === expectedFileCount, `Expected ${expectedFileCount} files, actual: ${analysisResult.affectedFileCount}`);
        assert(analysisResult.violationCount === expectedViolationCount, `Expected ${expectedViolationCount} violations, actual: ${analysisResult.violationCount}`);
        assert(analysisResult.resultFiles.length === expectedReports.length, `Invalid number of reports`);

        for (let actualReport of analysisResult.resultFiles) {
            let reportFile: string = path.basename(actualReport);
            assert(expectedReports.indexOf(reportFile) > -1, 'Report not found: ' + actualReport);
        }
    }

    it('Checkstyle tool retrieves results', async function() {
        let testSrcDir: string = path.join(__dirname, 'data', 'multimodule');

        let buildOutput: BuildOutput = new BuildOutput(testSrcDir, BuildEngine.Gradle);
        let tool = new CheckstyleTool(buildOutput, 'checkstyleAnalysisEnabled');
        tool.isEnabled = () => true;
        let results: AnalysisResult[] = tool.processResults();

        assert(results.length === 2, 'Unexpected number of results. note that module-three has no tool results ');
        verifyModuleResult(results, 'module-one', 34, 2, ['main.xml', 'main.html', 'test.xml', 'test.html'] );
        verifyModuleResult(results, 'module-two', 0, 0, [] /* empty report files are not copied in */);
    });

    it('Pmd tool retrieves results', async function() {
        let testSrcDir: string = path.join(__dirname, 'data', 'multimodule');

        let buildOutput: BuildOutput = new BuildOutput(testSrcDir, BuildEngine.Gradle);
        let tool = new PmdTool(buildOutput, 'checkstyleAnalysisEnabled');
        tool.isEnabled = () => true;
        let results: AnalysisResult[] = tool.processResults();

        assert(results.length === 2, 'Unexpected number of results. note that module-three has no tool results ');
        verifyModuleResult(results, 'module-one', 2, 1, ['main.xml', 'main.html'] );
        verifyModuleResult(results, 'module-three', 0, 0, [] /* empty report files are not copied in */);
    });

    it('FindBugs tool retrieves results', async function() {
        let testSrcDir: string = path.join(__dirname, 'data', 'multimodule');

        let buildOutput: BuildOutput = new BuildOutput(testSrcDir, BuildEngine.Gradle);
        let tool = new FindbugsTool(buildOutput, 'findbugsAnalysisEnabled');
        tool.isEnabled = () => true;
        let results: AnalysisResult[] = tool.processResults();

        assert(results.length === 1, 'Unexpected number of results. Expected 1 (only module-three has a findbugs XML), actual ' + results.length);
        verifyModuleResult(results, 'module-three', 5, 1, ['main.xml'] /* empty report files are not copied in */);
    });
    // /* END Tools tests */

    it('extractGradleVersion returns correct results', async () => {
        const log1: string = 'Gradle 4.0.1';
        const log2: string = 'Gradle 4.0';
        const log3: string = 'Gradle 3.5-rc-2';
        const log4: string = 'Gradle 8.5-20230916222118+0000';
        const log5: string = 'Gradle 8.5-20230916222118-0000';
        const log6: string = 'Gradle 8.4-branch-ljacomet_kotlin_kotlin_1_9_10-20230901164331+0000'
        const log7: string = '';
        assert(extractGradleVersion(log1) === '4.0.1', 'extractGradleVersion should return 4.0.1');
        assert(extractGradleVersion(log2) === '4.0', 'extractGradleVersion should return 4.0');
        assert(extractGradleVersion(log3) === '3.5-rc-2', 'extractGradleVersion should return 3.5-rc-2');
        assert(extractGradleVersion(log4) === '8.5-20230916222118+0000', 'extractGradleVersion should return 8.5-20230916222118+0000');
        assert(extractGradleVersion(log5) === '8.5-20230916222118-0000', 'extractGradleVersion should return 8.5-20230916222118-0000');
        assert(extractGradleVersion(log6) === '8.4-branch-ljacomet_kotlin_kotlin_1_9_10-20230901164331+0000', 'extractGradleVersion should return 8.4-branch-ljacomet_kotlin_kotlin_1_9_10-20230901164331+0000');
        assert(extractGradleVersion(log7) === 'unknown', 'extractGradleVersion should return unknown');
    });
});
