// npm install mocha --save-dev
// typings install dt~mocha --save --global

import assert = require('assert');
import path = require('path');
import process = require('process');
import stream = require('stream');
import tl = require('azure-pipelines-task-lib/task');
import { createJenkinsConsoleOutputStream, validateJenkinsResultsDestination } from '../job';
import { JobState, checkStateTransitions } from '../states';
import { StringWritable } from '../util';

import * as ttm from 'azure-pipelines-task-lib/mock-test';

describe('JenkinsQueueJob L0 Suite', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);

    before(() => {
        process.env['ENDPOINT_AUTH_ID1'] = '{\"scheme\":\"UsernamePassword\", \"parameters\": {\"username\": \"uname\", \"password\": \"pword\"}}';
        process.env['ENDPOINT_URL_ID1'] = 'bogusURL';
        //Environment variables must have _ in place of .
        process.env['Build_StagingDirectory'] = 'someBuild_StagingDirectory';

    });

    /* tslint:disable:no-empty */
    after(function () { });
    /* tslint:enable:no-empty */

    it('run JenkinsQueueJob with no server endpoint', async () => {
        const tp: string = path.join(__dirname, 'L0NoServerEndpoint.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Input required: serverEndpoint') !== -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with no job name', async () => {
        const tp: string = path.join(__dirname, 'L0NoJobName.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Input required: jobName') !== -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with no capture console', async () => {
        const tp: string = path.join(__dirname, 'L0NoCaptureConsole.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Input required: captureConsole') != -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with no capture pipeline', async () => {
        const tp: string = path.join(__dirname, 'L0NoCapturePipeline.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Input required: capturePipeline') != -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with no parameterized job', async () => {
        const tp: string = path.join(__dirname, 'L0NoParameterizedJob.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Input required: parameterizedJob') != -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with bogus url no parameters', async () => {
        const tp: string = path.join(__dirname, 'L0BogusUrlNoParameters.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Error: Invalid URI "bogusURL/crumbIssuer/api/xml?xpath=concat(//crumbRequestField,%22:%22,//crumb)"') != -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('run JenkinsQueueJob with bogus url with parameters', async () => {
        const tp: string = path.join(__dirname, 'L0BogusUrlParameters.js');
        const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);

        await tr.runAsync();

        runValidations(() => {
            assert(tr.stderr.indexOf('Error: Invalid URI "bogusURL/crumbIssuer/api/xml?xpath=concat(//crumbRequestField,%22:%22,//crumb)"') != -1, 'should have written to stderr');
            assert(tr.failed, 'task should have failed');
        }, tr);
    });

    it('accepts nested job result directories', () => {
        const resultsRoot = path.resolve('jenkinsResults');
        assert.doesNotThrow(() => validateJenkinsResultsDestination(resultsRoot, path.join(resultsRoot, 'folder', 'job')));
    });

    it('requires a job result directory below the configured root', () => {
        const resultsRoot = path.resolve('jenkinsResults');
        const sibling = path.resolve('jenkinsResults-other');
        const message = /Jenkins results destination must be inside the results directory/;
        assert.throws(() => validateJenkinsResultsDestination(resultsRoot, resultsRoot), message);
        assert.throws(() => validateJenkinsResultsDestination(resultsRoot, sibling), message);
    });

    if (process.platform === 'win32') {
        it('rejects ambiguous Windows result directory names', () => {
            const resultsRoot = path.resolve('jenkinsResults');
            assert.throws(() => validateJenkinsResultsDestination(resultsRoot, path.join(resultsRoot, 'job ')),
                /Jenkins results destination must be inside the results directory/);
        });
    }

    it('[Job state] Run the longest test scenario of the state transitions', () => {
        let currentState: JobState = JobState.New;

        // the longest scenario from possible
        const expectedScenario: Array<JobState> = [
            JobState.Locating,
            JobState.Streaming,
            JobState.Finishing,
            JobState.Downloading,
            JobState.Done
        ];

        const executedScenario: Array<JobState> = [];

        for (const newState of expectedScenario) {
            const isValidTransition: boolean = checkStateTransitions(currentState, newState);
            if (isValidTransition) {
                executedScenario.push(newState);
                currentState = newState;
            } else {
                console.log(`Invalid state transition from: ${JobState[currentState]} to: ${JobState[newState]}`);
                break;
            }
        }

        assert.deepEqual(expectedScenario, executedScenario);
    });

    it('[Job state] Check that transition rules are defined for all states', () => {
        const stateList = Object.keys(JobState).filter((element) => isNaN(Number(element)));

        for (const testedState of stateList) {
            for (const state of stateList) {
                checkStateTransitions(JobState[testedState], JobState[state]);
            }
        }
    });

    it('filters VSO commands from chunked Jenkins console output', async () => {
        const chunks: Buffer[] = [];
        const destination = new stream.Writable({
            write: (chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void => {
                chunks.push(Buffer.from(chunk));
                callback();
            }
        });
        const output = createJenkinsConsoleOutputStream(destination);
        const ended = new Promise<void>((resolve, reject) => {
            output.on('end', resolve);
            output.on('error', reject);
            destination.on('error', reject);
        });

        output.write('ordinary Jenkins output\n##vs');
        output.end('o[task.setvariable variable=unsafe]value\n');
        await ended;

        assert.strictEqual(
            Buffer.concat(chunks).toString('utf8'),
            'ordinary Jenkins output\n##_vso[task.setvariable variable=unsafe]value\n'
        );
    });

    it('marks Jenkins error response chunks as remote output', () => {
        const data = 'Jenkins response ##vso[task.setvariable variable=unsafe]value';
        let debugMessage: string;
        let debugSource: string;
        const originalDebugExternalOutput = tl.debugExternalOutput;
        tl.debugExternalOutput = (message: string, options): void => {
            debugMessage = message;
            debugSource = options.source;
        };

        try {
            const output = new StringWritable({ decodeStrings: false });
            output._write(data, 'utf8', () => undefined);

            assert.strictEqual(debugMessage, data);
            assert.strictEqual(debugSource, 'remote');
            assert.strictEqual(output.toString(), data);
        } finally {
            tl.debugExternalOutput = originalDebugExternalOutput;
        }
    });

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
});
