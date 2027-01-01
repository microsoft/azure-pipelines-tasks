/// <reference path="../../../definitions/mocha.d.ts"/>
/// <reference path="../../../definitions/node.d.ts"/>

import fs = require('fs');
import assert = require('assert');
import path = require('path');

const psm = require('../../../Tests/lib/psRunner');
let psr = null;

describe('PowerShellOnTargetMachineV3 Suite', function () {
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

    if (psm.testSupported()) {
        it('Sanitizes ScriptArguments when feature flag is enabled', (done) => {
            psr.run(path.join(__dirname, 'L0SanitizerEnabled.ps1'), done);
        });
        it('Skips sanitization when feature flag is disabled', (done) => {
            psr.run(path.join(__dirname, 'L0SanitizerDisabled.ps1'), done);
        });
        it('Skips sanitization for inline scripts', (done) => {
            psr.run(path.join(__dirname, 'L0SanitizerSkippedForInline.ps1'), done);
        });
        it('Wires Invoke-ScriptArgumentSanitization onto NewPsSessionOptionArguments (MSRC 115118 Bug 1)', (done) => {
            psr.run(path.join(__dirname, 'L0NewPsSessionOptionArgumentsSanitizerWiring.ps1'), done);
        });
        it('Throws on a line break in ScriptArguments when newline validation is enforced', (done) => {
            psr.run(path.join(__dirname, 'L0ThrowsOnScriptArgumentsLineBreak.ps1'), done);
        });
        it('Throws on a line break in ScriptPath when newline validation is enforced', (done) => {
            psr.run(path.join(__dirname, 'L0ThrowsOnScriptPathLineBreak.ps1'), done);
        });
        it('Skips newline validation when not rung in (activation or pipeline feature off)', (done) => {
            psr.run(path.join(__dirname, 'L0SkipsNewlineValidationWhenNotRungIn.ps1'), done);
        });
        it('Throws on a line break introduced by Protect-ScriptArguments env-expansion', (done) => {
            psr.run(path.join(__dirname, 'L0ThrowsOnPostExpansionLineBreak.ps1'), done);
        });
    }
});
