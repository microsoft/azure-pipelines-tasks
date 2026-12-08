import * as assert from 'assert';
import * as path from 'path';
import { spawnSync } from 'child_process';

describe('App Service configuration diagnostics', function() {
    this.timeout(30000);

    const cases = [
        ['success', 'omits configuration values and preserves the unwrapped patch payload'],
        ['failure', 'propagates patch failures without reporting success'],
        ['startup', 'preserves the current runtime when updating the startup command'],
        ['no-op', 'does not patch unchanged startup and runtime settings']
    ];

    for (const [mode, description] of cases) {
        it(description, () => {
            const result = spawnSync(process.execPath, [
                path.join(__dirname, 'AzureAppServiceUtilityL0Tests.js'), mode
            ], { encoding: 'utf8', timeout: 20000 });

            assert.ifError(result.error);
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
        });
    }
});
