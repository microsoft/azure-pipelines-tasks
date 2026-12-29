import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as path from 'path';
import os = require('os');

// Driven by L0.ts through NOTATION_L0_CONFIG, simulating a NOTATION_CONFIG pipeline variable.
const notationConfig = process.env['NOTATION_L0_CONFIG'] || '';

let taskPath = path.join(__dirname, '..', 'src', 'index.js');
let tmr = new tmrm.TaskMockRunner(taskPath);

tmr.setAnswers({
    "which": {
        "notation": "notation"
    },
    "checkPath": {
        "notation": true
    },
    "exec": {
        "notation policy show": {
            "code": 0,
            "stdout": "extracted" 
        },
        "notation policy import --force ./policy.json": {
            "code": 0,
            "stdout": "extracted" 
        },
        "notation cert list": {
            "code": 0,
            "stdout": "extracted" 
        },
        "notation verify localhost:5000/e2e@sha256:xxxxxx --verbose --debug": {
            "code": 0,
            "stdout": "extracted" 
        },
    },
    "exist": {
        "truststore/x509": true,
        "truststore\\x509": true
    },
    // only the trust store Notation will read may be reset; any other rmRF fails the task
    "rmRF": notationConfig ? {
        [path.join(notationConfig, 'truststore')]: {
            "success": true
        }
    } : {
        "/user/config/notation/truststore": {
            "success": true
        },
        "\\user\\config\\notation\\truststore": {
            "success": true
        }
    },
})

process.env['AGENT_TEMPDIRECTORY'] = '.';
process.env['XDG_CONFIG_HOME'] = '/user/config';
if (notationConfig) {
    process.env['NOTATION_CONFIG'] = notationConfig;
}
tmr.setInput('command', 'verify');
tmr.setInput('artifactRefs', 'localhost:5000/e2e@sha256:xxxxxx');
tmr.setInput('trustpolicy', './policy.json')
tmr.setInput('truststore', './truststore')

os.platform = () => {
    return 'linux' as NodeJS.Platform;
}
os.arch = () => {
    return 'x64';
}
tmr.registerMock('os', os);

tmr.run();
