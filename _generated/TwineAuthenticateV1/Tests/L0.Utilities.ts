import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getPypircPath } from '../utilities';

describe('TwineAuthenticate L0 Suite - Utilities', function () {
    it('ignores a preexisting PYPIRC_PATH', () => {
        const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'twineauthenticate-'));
        const originalAgentTempDirectory = process.env['AGENT_TEMPDIRECTORY'];
        const originalPypircPath = process.env['PYPIRC_PATH'];
        const existingPypircPath = path.join(tempDirectory, 'attacker-controlled', '.pypirc');

        try {
            process.env['AGENT_TEMPDIRECTORY'] = tempDirectory;
            process.env['PYPIRC_PATH'] = existingPypircPath;

            const pypircPath = getPypircPath();

            assert.notStrictEqual(pypircPath, existingPypircPath);
            assert.strictEqual(path.basename(pypircPath), '.pypirc');
            assert.strictEqual(path.dirname(path.dirname(pypircPath)), path.join(tempDirectory, 'twineAuthenticate'));
            assert(fs.statSync(path.dirname(pypircPath)).isDirectory());
        } finally {
            if (originalAgentTempDirectory === undefined) {
                delete process.env['AGENT_TEMPDIRECTORY'];
            } else {
                process.env['AGENT_TEMPDIRECTORY'] = originalAgentTempDirectory;
            }
            if (originalPypircPath === undefined) {
                delete process.env['PYPIRC_PATH'];
            } else {
                process.env['PYPIRC_PATH'] = originalPypircPath;
            }
            fs.rmSync(tempDirectory, { recursive: true, force: true });
        }
    });
});
