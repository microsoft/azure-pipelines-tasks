import assert = require('assert');
import { executeWithRetries, readReleaseBody, isRetryable } from '../retry';

describe('GitHub release retries', () => {
    for (const status of [400, 401, 404, 422]) {
        it('fails HTTP ' + status + ' without retrying', async () => {
            let calls = 0;
            await assert.rejects(() => executeWithRetries('release', async () => {
                calls++;
                return readReleaseBody({
                    message: { statusCode: status },
                    readBody: async () => '{}'
                } as any);
            }, 4));
            assert.strictEqual(calls, 1);
        });
    }
    it('preserves retryable rate limits, timeouts, server and transport errors', () => {
        for (const statusCode of [403, 408, 429, 500, 503]) {
            assert.strictEqual(isRetryable({ statusCode }), true);
        }
        assert.strictEqual(isRetryable(new Error('connection reset')), true);
        assert.strictEqual(isRetryable({ nonRetryable: true }), false);
    });
    it('retries a transient failure and returns the successful body', async () => {
        const timeout = global.setTimeout;
        (global as any).setTimeout = (callback: () => void) => { callback(); };
        let calls = 0;
        try {
            const result = await executeWithRetries('release', async () => {
                const statusCode = ++calls === 1 ? 503 : 200;
                return readReleaseBody({ message: { statusCode }, readBody: async () => '{"id":1}' } as any);
            }, 1);
            assert.strictEqual(result, '{"id":1}');
            assert.strictEqual(calls, 2);
        } finally {
            global.setTimeout = timeout;
        }
    });
});
