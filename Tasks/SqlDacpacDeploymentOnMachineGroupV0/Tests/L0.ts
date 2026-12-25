/// <reference path="../../../definitions/mocha.d.ts"/>
/// <reference path="../../../definitions/node.d.ts"/>

import fs = require('fs');
import assert = require('assert');
import path = require('path');

const psm = require('../../../Tests/lib/psRunner');
let psr = null;

describe('SqlServerDacpacDeploymentOnMachineGroupV0 Suite', function () {
    before((done) => {
        if (psm.testSupported()) {
            psr = new psm.PSRunner();
            psr.start();
        }
        done();
    });

    after(function () {
        if (psr) {
            psr.kill();
        }
    });

    it('Does a basic hello world test', function(done: MochaDone) {
        // TODO - add real tests
        done();
    });
});

describe('SqlDacpacDeploymentOnMachineGroupV0 - Security Functions Suite', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);
    console.log("Don't push me, delete this code");
    before((done) => {
        if (psm.testSupported()) {
            psr = new psm.PSRunner();
            psr.start();
        }
        done();
    });

    after(function () {
        if (psr) {
            psr.kill();
        }
    });

    if (psm.testSupported()) {
        it('Validate security functions (helpers, FF logic, CLI splitter, injection prevention)', (done) => {
            psr.run(path.join(__dirname, 'L0SecurityFunctions.ps1'), done);
        });

        it('Displays a single task error for one caught exception', (done) => {
            psr.run(path.join(__dirname, 'L0TaskErrorOutput.ps1'), done);
        });

        it('Writes database output as plain text on every deployment path', function (done) {
            // Starts one task process per deployment path and variant.
            this.timeout(300000);
            psr.run(path.join(__dirname, 'L0DatabaseOutput.ps1'), done);
        });
    }
});
