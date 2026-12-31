import ma = require('azure-pipelines-task-lib/mock-answer');
import tmrm = require('azure-pipelines-task-lib/mock-run');
import fs = require('fs');
import os = require('os');
import path = require('path');

const testCase: {
    releaseType: string;
    cached: boolean;
    platform: string;
    featureValue?: string;
    failure?: 'download' | 'verify' | 'telemetry' | 'index';
    latest?: { listing: string; architecture?: string };
} = JSON.parse(process.env['DOCKER_INSTALLER_TEST_CASE']);
const tr = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'src', 'dockertoolinstaller.js'));
tr.setInput('dockerVersion', testCase.latest ? 'latest' : '28.5.2');
const indexPath = path.join(__dirname, 'docker-index.html');
tr.setInput('releaseType', testCase.releaseType);
const featureVariable = 'DISTRIBUTEDTASK_TASKS_DOCKERINSTALLERV0RELEASETYPEVALIDATIONFIXENABLED';
if (testCase.featureValue === undefined) {
    delete process.env[featureVariable];
} else {
    process.env[featureVariable] = testCase.featureValue;
}

const dockerExecutable = testCase.platform === 'Windows_NT' ? 'docker.exe' : 'docker';
const cachedToolPath = path.join(__dirname, 'tool-cache');
const dockerPath = path.join(cachedToolPath, dockerExecutable);
const answers: ma.TaskLibAnswers = {
    which: {
        docker: dockerPath
    },
    checkPath: {
        [dockerPath]: true
    },
    exec: {
        [`${dockerPath} --version`]: {
            code: testCase.failure === 'verify' ? 1 : 0,
            stdout: 'Docker version 28.5.2, build mock'
        }
    },
    find: {
        [cachedToolPath]: [dockerPath]
    }
};
tr.setAnswers(answers);

tr.registerMock('os', {
    ...os,
    type: function() {
        return testCase.platform;
    },
    arch: function() {
        return testCase.latest?.architecture || os.arch();
    }
});

tr.registerMock('azure-pipelines-tool-lib/tool', {
    findLocalTool: function(toolName: string, version: string) {
        console.log(`findLocalTool: ${toolName}, ${version}`);
        return testCase.cached ? cachedToolPath : '';
    },
    downloadTool: async function(url: string) {
        if (url.endsWith('/')) {
            console.log(`downloadIndex: ${url}`);
            if (testCase.failure === 'index') {
                throw new Error('Mock index download failure');
            }
            return indexPath;
        }
        console.log(`downloadTool: ${url}`);
        if (testCase.failure === 'download') {
            throw new Error('Mock download failure');
        }
        return path.join(__dirname, 'docker-archive');
    },
    extractTar: async function() {
        return path.join(__dirname, 'extracted');
    },
    extractZip: async function() {
        return path.join(__dirname, 'extracted');
    },
    cacheFile: async function(sourceFile: string, destFileName: string, tool: string, version: string) {
        console.log(`cacheFile: ${tool}, ${version}`);
        return cachedToolPath;
    },
    prependPath: function(toolPath: string) {
        console.log(`prependPath: ${toolPath}`);
    }
});

tr.registerMock('fs', {
    ...fs,
    readFileSync: function(filePath: any, options?: any) {
        if (filePath === indexPath) {
            return testCase.latest.listing;
        }
        return fs.readFileSync(filePath, options);
    },
    unlinkSync: function(filePath: any) {
        if (filePath === indexPath) {
            console.log('removeIndex: ' + filePath);
            return;
        }
        return fs.unlinkSync(filePath);
    },
    chmodSync: function(filePath: string, mode: string) {
        console.log(`chmodSync: ${filePath}`);
    }
});

if (testCase.failure === 'telemetry') {
    tr.registerMockExport('command', function(command: string) {
        if (command === 'telemetry.publish') {
            throw new Error('Mock telemetry failure');
        }
    });
}

tr.run();
