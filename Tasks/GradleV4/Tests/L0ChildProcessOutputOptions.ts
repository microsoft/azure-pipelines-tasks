import * as ma from 'azure-pipelines-task-lib/mock-answer';
import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as mtr from 'azure-pipelines-task-lib/mock-toolrunner';
import path = require('path');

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
let a: ma.TaskLibAnswers = <ma.TaskLibAnswers>{
    'checkPath': {
        'gradlew': true,
        'gradlew.bat': true,
        '/home/repo/src': true
    },
    'exec': {
        'gradlew build': {
            'code': 0,
            'stdout': 'Sample gradle output'
        },
        'gradlew.bat build': {
            'code': 0,
            'stdout': 'Sample gradle output'
        }
    }
};
tr.setAnswers(a);

tr.run();