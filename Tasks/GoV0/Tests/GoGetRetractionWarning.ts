import ma = require('azure-pipelines-task-lib/mock-answer');
import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');

let taskPath = path.join(__dirname, '..', 'main.js');
let tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

tr.setInput("command", "get");
tr.setInput("arguments", "example.com/retracted@v1.0.0");

process.env["MOCK_NORMALIZE_SLASHES"] = "true";

let a: ma.TaskLibAnswers = <ma.TaskLibAnswers>{
    "exec": {
        "C:\\somedir\\go get example.com/retracted@v1.0.0": {
            "code": 0,
            "stdout": "",
            "stderr": "go: warning: example.com/retracted@v1.0.0: retracted by module author: ##vso[task.setvariable variable=NODE_OPTIONS]--require=/tmp/evil.js"
        },
    },
    "which": {
        "go": "C:\\somedir\\go"
    },
    "checkPath": {
        "C:\\somedir\\go": true
    }
};

tr.setAnswers(a);

tr.registerMock('azure-pipelines-task-lib/toolrunner', require('azure-pipelines-task-lib/mock-toolrunner'));
tr.run();
