import * as assert from 'assert';
import * as path from 'path';
import { spawnSync } from 'child_process';

describe('Kudu app offline removal', function () {
    this.timeout(30000);

    function deploy(succeedsOnAttempt: number): { deleteCount: number, retryWaits: number, failure: string } {
        const child = spawnSync(process.execPath,
            [path.join(__dirname, 'KuduServiceUtilityAppOfflineL0Tests.js'), String(succeedsOnAttempt)],
            { encoding: 'utf8' });
        assert.strictEqual(child.status, 0, child.stderr);
        return JSON.parse(child.stdout.trim().split('\n').pop());
    }

    it('deletes app_offline.htm once when the first delete works', () => {
        assert.deepStrictEqual(deploy(1), { deleteCount: 1, retryWaits: 0, failure: '' });
    });

    it('retries while app_offline.htm is still there', () => {
        assert.deepStrictEqual(deploy(3), { deleteCount: 3, retryWaits: 2, failure: '' });
    });

    it('fails the deployment when app_offline.htm cannot be removed', () => {
        const result = deploy(Number.MAX_SAFE_INTEGER);
        assert.strictEqual(result.deleteCount, 5);
        assert.strictEqual(result.retryWaits, 4);
        assert.ok(result.failure.includes('FailedToRemoveAppOfflineFile'), result.failure);
    });
});
