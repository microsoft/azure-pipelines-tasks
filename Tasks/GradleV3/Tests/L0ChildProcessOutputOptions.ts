import * as ma from 'azure-pipelines-task-lib/mock-answer';
import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as mtr from 'azure-pipelines-task-lib/mock-toolrunner';
import path = require('path');
import * as fs from 'fs';

let taskPath = path.join(__dirname, '..', 'gradletask.js');
let tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

const originalExec = mtr.ToolRunner.prototype.exec;
const originalExecSync = mtr.ToolRunner.prototype.execSync;

function logOptions(args: string[], options: any): void {
    const source: string = options && options.externalOutput ? options.externalOutput.source : 'none';
    console.log(`Gradle run "${args.join(' ')}" output source: ${source}`);
}

mtr.ToolRunner.prototype.exec = function (options?: any) {
    logOptions(this.args, options);
    return originalExec.call(this, options);
};

mtr.ToolRunner.prototype.execSync = function (options?: any) {
    logOptions(this.args, options);
    return originalExecSync.call(this, options);
};

tr.setInput('wrapperScript', 'gradlew');
tr.setInput('cwd', '/home/repo/src');
tr.setInput('javaHomeSelection', 'JDKVersion');
tr.setInput('jdkVersion', 'default');
tr.setInput('testResultsFiles', '**/build/test-results/TEST-*.xml');
tr.setInput('tasks', 'build');
tr.setInput('codeCoverageTool', 'jacoco');
tr.setInput('failIfCoverageEmpty', 'false');
tr.setInput('gradle5xOrHigher', 'true');

let a: ma.TaskLibAnswers = <ma.TaskLibAnswers>{
    'checkPath': {
        'gradlew': true,
        'gradlew.bat': true,
        '/home/repo/src': true
    },
    'exec': {
        'gradlew.bat --version': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew --version': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew.bat properties': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew properties': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew.bat clean build jacocoTestReport': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew clean build jacocoTestReport': {
            'code': 0,
            'stdout': 'Sample gradle output'
        }
    },
    'rmRF': {
        [path.join('/home/repo/src', 'CCReport43F6D5EF')]: {
            success: true
        }
    },
    'stats': {
        [path.join('/home/repo/src', 'build.gradle')]: {
            isFile() {
                return true;
            }
        }
    }
};
tr.setAnswers(a);

const fsClone = Object.assign({}, fs);
Object.assign(fsClone, {
    appendFileSync(filePath: string, data: string) {
    }
});
tr.registerMock('fs', fsClone);

tr.run();