import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as tls from 'tls';
import * as util from 'util';
import * as zlib from 'zlib';
import { execFile } from 'child_process';
import { AbortedError, HttpError } from '../../DownloadEngine/errors';
import { DEFAULT_DEADLINE_MS, HttpClient, RequestTimeoutError, contentDecoder, isRepeatedByAgentClient, isRepeatedByAgentRetryHelper, isTransientError, serviceRetryDelayMs } from '../../DownloadEngine/http/httpClient';
import { createTestCertificates } from './testCertificates';

describe('HttpClient', () => {
    let server: http.Server;
    let port: number;
    let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
    const seen: http.IncomingHttpHeaders[] = [];

    beforeEach(async () => {
        seen.length = 0;
        server = http.createServer((req, res) => {
            seen.push(req.headers);
            handler(req, res);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        port = (server.address() as AddressInfo).port;
    });

    afterEach(async () => {
        server.closeAllConnections?.();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    const client = (options: ConstructorParameters<typeof HttpClient>[0] = {}) =>
        new HttpClient({ allowInsecureLoopback: true, authorization: () => 'Bearer secret', ...options });

    it('refuses plain http unless loopback testing is enabled and decodes compressed bodies', async () => {
        handler = (_req, res) => {
            res.setHeader('Content-Encoding', 'gzip');
            res.end(zlib.gzipSync(Buffer.from('{"hello":"world"}')));
        };
        await assert.rejects(() => new HttpClient().request(`http://127.0.0.1:${port}/`), /Only HTTPS/);
        const json = await client().json<{ hello: string }>(`http://127.0.0.1:${port}/`);
        assert.strictEqual(json.hello, 'world');
        assert.strictEqual(seen[0]['accept-encoding'], 'gzip, deflate');
    });

    it('retries transient failures and reports the final failure with the request id', async () => {
        let calls = 0;
        handler = (_req, res) => {
            calls++;
            if (calls < 3) {
                res.statusCode = 503;
                res.setHeader('Retry-After', '0');
                res.end('busy');
            } else {
                res.end('ok');
            }
        };
        const response = await client().request(`http://127.0.0.1:${port}/x`, { retries: 3 });
        assert.strictEqual(response.body.toString(), 'ok');
        assert.strictEqual(calls, 3);

        calls = 0;
        handler = (_req, res) => {
            calls++;
            res.statusCode = 404;
            res.setHeader('X-VSS-E2EID', 'abc-123');
            res.end('{"message":"nope"}');
        };
        await assert.rejects(() => client().request(`http://127.0.0.1:${port}/missing`, { retries: 3 }), (error: HttpError) => {
            return error instanceof HttpError && error.status === 404 && error.requestId === 'abc-123' && /nope/.test(error.message);
        });
        assert.strictEqual(calls, 1, 'client errors are not retried');
    });

    it('sends the authorization header only to trusted hosts and only when asked to', async () => {
        handler = (_req, res) => res.end('ok');
        await client({ trustedHosts: ['127.0.0.1'] }).request(`http://127.0.0.1:${port}/`);
        await client({ trustedHosts: ['example.org'] }).request(`http://127.0.0.1:${port}/`);
        await client({ trustedHosts: ['127.0.0.1'] }).request(`http://127.0.0.1:${port}/`, { authenticated: false });
        assert.strictEqual(seen[0]['authorization'], 'Bearer secret');
        assert.strictEqual(seen[1]['authorization'], undefined);
        assert.strictEqual(seen[2]['authorization'], undefined);
    });

    it('drops the authorization header when a redirect leaves the host', async () => {
        handler = (req, res) => {
            if (req.url === '/start') {
                res.statusCode = 302;
                res.setHeader('Location', `http://localhost:${port}/final`);
                res.end();
            } else {
                res.end('arrived');
            }
        };
        const response = await client().request(`http://127.0.0.1:${port}/start`);
        assert.strictEqual(response.body.toString(), 'arrived');
        assert.strictEqual(seen[0]['authorization'], 'Bearer secret');
        assert.strictEqual(seen[1]['authorization'], undefined);

        handler = (req, res) => {
            res.statusCode = 302;
            res.setHeader('Location', `http://127.0.0.1:${port}${req.url}`);
            res.end();
        };
        await assert.rejects(() => client().request(`http://127.0.0.1:${port}/loop`, { maxRedirects: 2 }), /Too many redirects/);
    });

    it('stops reading responses that are larger than allowed and honors abort signals and timeouts', async () => {
        handler = (_req, res) => res.end(Buffer.alloc(100000));
        await assert.rejects(() => client().request(`http://127.0.0.1:${port}/`, { maxResponseBytes: 1000 }), /exceeds the supported size/);

        handler = () => { /* never answers */ };
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 50);
        await assert.rejects(() => client().request(`http://127.0.0.1:${port}/`, { signal: controller.signal }), AbortedError);
        await assert.rejects(() => client({ timeoutMs: 100 }).request(`http://127.0.0.1:${port}/`), (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT');
    });

    it('classifies transient errors', () => {
        assert.ok(isTransientError(new HttpError('x', 503)));
        assert.ok(isTransientError(Object.assign(new Error('x'), { code: 'ECONNRESET' })));
        assert.ok(!isTransientError(new HttpError('x', 404)));
        assert.ok(!isTransientError(new AbortedError()));
    });

    it('repeats a call to Azure DevOps like the agent: serviceRetries times (3 by default), with its own waits; other calls only when asked', async () => {
        let calls = 0;
        handler = (_req, res) => {
            calls++;
            res.statusCode = 503;
            res.end('busy');
        };
        const waits: number[] = [];
        const busy = (error: HttpError) => error.status === 503;
        await assert.rejects(() => client({ serviceRetries: 5, serviceRetryDelayMs: attempt => { waits.push(attempt); return 1; } })
            .request(`http://127.0.0.1:${port}/x`, { service: true }), busy);
        assert.strictEqual(calls, 6);
        assert.deepStrictEqual(waits, [0, 1, 2, 3, 4]);

        calls = 0;
        await assert.rejects(() => client({ serviceRetryDelayMs: () => 1 }).request(`http://127.0.0.1:${port}/x`, { service: true }), busy);
        assert.strictEqual(calls, 4);

        calls = 0;
        await assert.rejects(() => client({ serviceRetryDelayMs: () => 1 }).request(`http://127.0.0.1:${port}/x`), busy);
        assert.strictEqual(calls, 1);
    });

    it('waits about 11, 13 and 17 seconds before repeating a call to Azure DevOps, like the agent, and never more than 10 minutes', () => {
        const bounds = [[10800, 11200], [12400, 13600], [15600, 18400]];
        for (let attempt = 0; attempt < bounds.length; attempt++) {
            for (let sample = 0; sample < 50; sample++) {
                const wait = serviceRetryDelayMs(attempt);
                assert.ok(wait >= bounds[attempt][0] && wait <= bounds[attempt][1], `attempt ${attempt}: ${wait} ms`);
            }
        }
        assert.strictEqual(serviceRetryDelayMs(30), 10 * 60 * 1000);
    });

    it('repeats a call to Azure DevOps only after the failures that the agent repeats it for; a refused connection, a proxy that is down say, ends it at once', async () => {
        const statuses: number[] = [];
        handler = (req, res) => {
            const status = Number(String(req.url).slice(1));
            statuses.push(status);
            res.statusCode = status;
            res.end('x');
        };
        const quick = client({ serviceRetryDelayMs: () => 1 });
        for (const [status, calls] of [[500, 1], [408, 1], [429, 1], [404, 1], [502, 4], [504, 4]]) {
            statuses.length = 0;
            await assert.rejects(() => quick.request(`http://127.0.0.1:${port}/${status}`, { service: true }), (error: HttpError) => error.status === status);
            assert.strictEqual(statuses.length, calls, `HTTP ${status}`);
        }

        const closed = http.createServer();
        await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
        const closedPort = (closed.address() as AddressInfo).port;
        await new Promise<void>(resolve => closed.close(() => resolve()));
        const started = Date.now();
        await assert.rejects(() => client({ serviceRetryDelayMs: () => 20000 }).request(`http://127.0.0.1:${closedPort}/`, { service: true }), (error: NodeJS.ErrnoException) => error.code === 'ECONNREFUSED');
        assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
    }).timeout(30000);

    it('repeats like the agent: a call to Azure DevOps after the failures that its HTTP client repeats, the download of a classic file after any failure of the network', () => {
        const failure = (code: string) => Object.assign(new Error(code), { code });
        const cases: Array<[unknown, boolean, boolean]> = [
            [new HttpError('x', 502), true, true],
            [new HttpError('x', 503), true, true],
            [new HttpError('x', 504), true, true],
            [new HttpError('x', 500), false, true],
            [new HttpError('x', 501), false, true],
            [new HttpError('x', 408), false, true],
            [new HttpError('x', 429), false, true],
            [new HttpError('x', 404), false, false],
            [failure('ECONNRESET'), true, true],
            [failure('EAI_AGAIN'), true, true],
            [failure('ETIMEDOUT'), true, true],
            [failure('EHOSTUNREACH'), true, true],
            [failure('ECONNREFUSED'), false, true],
            [failure('ENOTFOUND'), false, true],
            [new RequestTimeoutError('the time limit'), false, true],
            [new AbortedError(), false, false],
            [new Error('plain'), false, false]
        ];
        for (const [error, byClient, byHelper] of cases) {
            assert.strictEqual(isRepeatedByAgentClient(error), byClient, `HTTP client: ${String(error)}`);
            assert.strictEqual(isRepeatedByAgentRetryHelper(error), byHelper, `retry helper: ${String(error)}`);
        }
    });

    it('exports its network settings for a worker thread, without credentials and with certificates as text', async () => {
        const pem = tls.rootCertificates[0];
        const proxy = { url: 'http://proxy.example:8080', username: 'user', password: 'secret', bypass: ['localhost'] };
        const exported = client({ trustedHosts: ['.dev.azure.com'], userAgent: 'agent/1', proxy, ca: [pem, Buffer.from(pem)], rejectUnauthorized: false, maxSockets: 7, timeoutMs: 1234 }).workerOptions();
        assert.deepStrictEqual(exported, {
            trustedHosts: ['.dev.azure.com'],
            userAgent: 'agent/1',
            proxy,
            ca: [pem, pem],
            rejectUnauthorized: false,
            allowInsecureLoopback: true,
            maxSockets: 7,
            timeoutMs: 1234
        });
        assert.ok(!('authorization' in exported) && !('logger' in exported));
        assert.doesNotThrow(() => JSON.stringify(exported));

        // A client that is built from the exported settings reaches the network like the first one.
        handler = (_req, res) => res.end('ok');
        const copy = new HttpClient(exported);
        assert.strictEqual((await copy.request(`http://127.0.0.1:${port}/`, { authenticated: false })).body.toString(), 'ok');
        assert.strictEqual(seen[0]['authorization'], undefined);
        assert.strictEqual(seen[0]['user-agent'], 'agent/1');
    });

    it('ends a request that keeps trickling data after its deadline, although the connection is never idle', async () => {
        handler = (_req, res) => {
            res.write('x');
            const timer = setInterval(() => res.write('x'), 20);
            res.on('close', () => clearInterval(timer));
        };
        const started = Date.now();
        await assert.rejects(
            () => client({ timeoutMs: 60000 }).request(`http://127.0.0.1:${port}/`, { deadlineMs: 300 }),
            (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT' && /time limit/.test(error.message));
        assert.ok(Date.now() - started < 10000);
    });

    it('applies a deadline to a stream until it has ended, and to the wait for the response', async () => {
        handler = (_req, res) => {
            res.write('x');
            const timer = setInterval(() => res.write('x'), 20);
            res.on('close', () => clearInterval(timer));
        };
        await assert.rejects(async () => {
            const response = await client().requestStream(`http://127.0.0.1:${port}/`, { deadlineMs: 300 });
            for await (const chunk of response.stream) {
                void chunk;
            }
        }, (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT' && /time limit/.test(error.message));

        handler = () => { /* never answers */ };
        await assert.rejects(
            () => client({ timeoutMs: 60000 }).requestStream(`http://127.0.0.1:${port}/`, { deadlineMs: 200 }),
            (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT' && /time limit/.test(error.message));
    });

    it('does not end a request that finishes within its deadline, and gives buffered requests half an hour by default', async () => {
        handler = (_req, res) => setTimeout(() => res.end('done'), 50);
        const response = await client().request(`http://127.0.0.1:${port}/`, { deadlineMs: 5000 });
        assert.strictEqual(response.body.toString(), 'done');
        assert.strictEqual(DEFAULT_DEADLINE_MS, 30 * 60 * 1000);
    });

    it('decodes the content encodings that the services use', async () => {
        const text = Buffer.from('hello encoded world'.repeat(50));
        const encoded: Record<string, Buffer> = {
            gzip: zlib.gzipSync(text),
            'x-gzip': zlib.gzipSync(text),
            deflate: zlib.deflateSync(text),
            br: zlib.brotliCompressSync(text),
            ' GZip ': zlib.gzipSync(text)
        };
        for (const [name, body] of Object.entries(encoded)) {
            const decoder = contentDecoder(name);
            assert.ok(decoder, name);
            const parts: Buffer[] = [];
            await new Promise<void>((resolve, reject) => {
                decoder!.on('data', (part: Buffer) => parts.push(part));
                decoder!.once('end', resolve);
                decoder!.once('error', reject);
                decoder!.end(body);
            });
            assert.deepStrictEqual(Buffer.concat(parts), text, name);
        }
        assert.strictEqual(contentDecoder(undefined), undefined);
        assert.strictEqual(contentDecoder('identity'), undefined);
        assert.ok(contentDecoder(['gzip']));
    });

    it('keeps as many idle connections for reuse as it may open', () => {
        const agents = new HttpClient() as unknown as { direct: https.Agent };
        assert.strictEqual(agents.direct.maxSockets, 256);
        assert.strictEqual(agents.direct.maxFreeSockets, 256);
        const limited = new HttpClient({ maxSockets: 50 }) as unknown as { direct: https.Agent };
        assert.strictEqual(limited.direct.maxFreeSockets, 50);
    });

    it('gives all its connections one TLS context, with or without extra certificates', () => {
        const contextOf = (client: HttpClient) => (client as unknown as { direct: { options: { secureContext?: unknown } } }).direct.options.secureContext;
        assert.ok(contextOf(new HttpClient()), 'the context that the connections share');
        assert.ok(contextOf(new HttpClient({ ca: [] })));
    });
});

describe('the certificates that servers are checked against', function () {
    this.timeout(30000);
    const certificates = createTestCertificates();
    let server: https.Server;
    let url: string;

    before(async () => {
        server = https.createServer({ cert: certificates.server.certificate, key: certificates.server.privateKey }, (_req, res) => res.end('trusted'));
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });

    after(async () => {
        server.closeAllConnections?.();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    // An empty bypass list and no proxy: the proxy settings of the machine must not take the request somewhere else.
    const request = async (options: ConstructorParameters<typeof HttpClient>[0] = {}) => {
        const client = new HttpClient({ proxy: { url: '', bypass: [] }, ...options });
        try {
            return (await client.request(url, { retries: 0 })).body.toString();
        } finally {
            client.close();
        }
    };

    it('trusts the certificates of the operating system, like the agent plugin', async function () {
        const tlsModule = tls as unknown as { getCACertificates?: (source: string) => string[] };
        const original = tlsModule.getCACertificates;
        if (!original) {
            this.skip();
            return;
        }
        await assert.rejects(() => request(), /certificate/i);
        tlsModule.getCACertificates = source => source === 'system' ? [certificates.authority.certificate] : original(source);
        try {
            assert.strictEqual(await request(), 'trusted');
        } finally {
            tlsModule.getCACertificates = original;
        }
    });

    it('still trusts the certificates of NODE_EXTRA_CA_CERTS when Agent.CAInfo adds another one', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'extra-ca-'));
        try {
            const extra = path.join(directory, 'extra.pem');
            fs.writeFileSync(extra, certificates.authority.certificate);
            // NODE_EXTRA_CA_CERTS is read when Node starts, so the client runs in a process of its own.
            const script = `
                const { HttpClient } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'DownloadEngine', 'http', 'httpClient'))});
                const client = new HttpClient({ ca: [${JSON.stringify(certificates.otherAuthority.certificate)}], proxy: { url: '', bypass: [] } });
                client.request(${JSON.stringify(url)}, { retries: 0 })
                    .then(response => console.log('RESULT ' + response.body.toString()), error => console.log('RESULT ' + error.message))
                    .finally(() => client.close());`;
            const { stdout } = await util.promisify(execFile)(process.execPath, ['-e', script], { env: { ...process.env, NODE_EXTRA_CA_CERTS: extra } });
            assert.match(stdout, /RESULT trusted/);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});
