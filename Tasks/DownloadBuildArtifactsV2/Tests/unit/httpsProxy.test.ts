import * as assert from 'assert';
import * as http from 'http';
import * as https from 'https';
import { AddressInfo } from 'net';
import * as net from 'net';
import { AbortedError } from '../../DownloadEngine/errors';
import { HttpClient } from '../../DownloadEngine/http/httpClient';
import { Identity, createTestCertificates } from './testCertificates';

describe('a proxy that is given as https://', function () {
    this.timeout(30000);

    // The proxy is known by its address only, the origin by the name localhost only: the certificate of each is valid for its own name and for
    // no other. The proxy is asked for the origin by name, which is the case in practice: a proxy does not carry the name of the sites it serves.
    // The proxy options have an empty bypass list: NO_PROXY of the machine, which often names localhost, must not send a request around the proxy.
    const certificates = createTestCertificates();
    const credentials = { username: 'proxyuser', password: 'p@ss w0rd' };
    const basic = `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`;
    const servers: net.Server[] = [];
    let originPort: number;
    let proxyPort: number;
    let nameProxyPort: number;
    let wireTapPort: number;
    let connects: Array<{ target: string; authorization: string | undefined }> = [];
    let sentToProxy: Buffer[] = [];

    const listen = async (server: net.Server): Promise<number> => {
        servers.push(server);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        return (server.address() as AddressInfo).port;
    };

    // A proxy that speaks TLS and tunnels what it is asked for to the origin.
    const startProxy = (identity: Identity) => {
        const proxy = https.createServer({ cert: identity.certificate, key: identity.privateKey });
        proxy.on('tlsClientError', () => undefined);
        proxy.on('connect', (request, clientSocket) => {
            connects.push({ target: String(request.url), authorization: request.headers['proxy-authorization'] });
            const upstream = net.connect(originPort, '127.0.0.1', () => {
                clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                upstream.pipe(clientSocket);
                clientSocket.pipe(upstream);
            });
            upstream.on('error', () => clientSocket.destroy());
            clientSocket.on('error', () => upstream.destroy());
        });
        return proxy;
    };

    before(async () => {
        originPort = await listen(https.createServer({ cert: certificates.nameServer.certificate, key: certificates.nameServer.privateKey }, (_request, response) => response.end('hello from the origin')));
        proxyPort = await listen(startProxy(certificates.addressServer));
        nameProxyPort = await listen(startProxy(certificates.nameServer));

        // The bytes that cross the network between the client and the proxy.
        wireTapPort = await listen(net.createServer(client => {
            const upstream = net.connect(proxyPort, '127.0.0.1');
            client.on('data', chunk => {
                sentToProxy.push(chunk);
                upstream.write(chunk);
            });
            upstream.on('data', chunk => client.write(chunk));
            client.on('close', () => upstream.destroy());
            upstream.on('close', () => client.destroy());
            client.on('error', () => upstream.destroy());
            upstream.on('error', () => client.destroy());
        }));
    });

    beforeEach(() => {
        connects = [];
        sentToProxy = [];
    });

    after(async () => {
        await Promise.all(servers.map(server => {
            (server as https.Server).closeAllConnections?.();
            return new Promise<void>(resolve => server.close(() => resolve()));
        }));
    });

    const url = () => `https://localhost:${originPort}/`;
    const trusting = { ca: [certificates.authority.certificate] };

    it('is reached over TLS, and its user and password cross the network only inside it', async () => {
        const client = new HttpClient({ ...trusting, proxy: { url: `https://127.0.0.1:${wireTapPort}`, bypass: [], ...credentials } });
        try {
            assert.strictEqual((await client.request(url(), { retries: 0 })).body.toString(), 'hello from the origin');
        } finally {
            client.close();
        }
        assert.deepStrictEqual(connects, [{ target: `localhost:${originPort}`, authorization: basic }]);

        const wire = Buffer.concat(sentToProxy);
        assert.strictEqual(wire[0], 0x16, 'the client starts with a TLS handshake');
        const text = wire.toString('latin1');
        for (const secret of ['CONNECT', 'Proxy-Authorization', credentials.username, basic.substring('Basic '.length)]) {
            assert.ok(!text.includes(secret), `"${secret}" is not in the bytes that the client sent`);
        }
    });

    it('is not trusted when its certificate cannot be verified, and then it is told nothing', async () => {
        const client = new HttpClient({ proxy: { url: `https://127.0.0.1:${proxyPort}`, bypass: [], ...credentials } });
        try {
            await assert.rejects(() => client.request(url(), { retries: 0 }), /certificate|self[- ]signed/i);
        } finally {
            client.close();
        }
        assert.deepStrictEqual(connects, []);
    });

    it('is checked for its own address, not for the name of the site that is asked for', async () => {
        // The certificate of this proxy is valid for the name localhost, the address of the proxy is 127.0.0.1.
        const client = new HttpClient({ ...trusting, proxy: { url: `https://127.0.0.1:${nameProxyPort}`, bypass: [], ...credentials } });
        try {
            await assert.rejects(() => client.request(url(), { retries: 0 }), /altnames|does not match/i);
        } finally {
            client.close();
        }
        assert.deepStrictEqual(connects, []);
    });
});

describe('the proxy of the agent, like the agent plugin', function () {
    this.timeout(30000);

    const certificates = createTestCertificates();
    const trusting = { ca: [certificates.authority.certificate] };
    const servers: net.Server[] = [];
    const sockets = new Set<net.Socket>();
    let originPort: number;
    let proxyPort: number;
    let busyProxyPort: number;
    let stuckProxyPort: number;
    let silentProxyPort: number;
    let connects: string[] = [];

    const track = (socket: net.Socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    };

    const listen = async (server: net.Server): Promise<number> => {
        servers.push(server);
        server.on('connection', track);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        return (server.address() as AddressInfo).port;
    };

    // A proxy (http://) that answers every CONNECT request in its own way.
    const startProxy = (answer: (clientSocket: net.Socket) => void) => {
        const proxy = http.createServer();
        proxy.on('connect', (request: http.IncomingMessage, clientSocket: net.Socket) => {
            connects.push(String(request.url));
            clientSocket.on('error', () => undefined);
            answer(clientSocket);
        });
        return proxy;
    };

    before(async () => {
        originPort = await listen(https.createServer({ cert: certificates.nameServer.certificate, key: certificates.nameServer.privateKey }, (_request, response) => response.end('hello from the origin')));
        proxyPort = await listen(startProxy(clientSocket => {
            const upstream = net.connect(originPort, '127.0.0.1', () => {
                clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                upstream.pipe(clientSocket);
                clientSocket.pipe(upstream);
            });
            track(upstream);
            upstream.on('error', () => clientSocket.destroy());
        }));
        // A proxy that is too busy, which it says for every request.
        busyProxyPort = await listen(startProxy(clientSocket => clientSocket.end('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n')));
        // A proxy that takes the connection and never answers.
        stuckProxyPort = await listen(net.createServer(socket => socket.on('error', () => undefined)));
        // A proxy that opens the tunnel and then passes nothing on, so that the TLS handshake through it never ends.
        silentProxyPort = await listen(startProxy(clientSocket => clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')));
    });

    beforeEach(() => {
        connects = [];
    });

    after(async () => {
        for (const socket of sockets) {
            socket.destroy();
        }
        await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    });

    const url = () => `https://localhost:${originPort}/`;

    it('decides for every request whether it goes around the proxy: the entries are matched against the scheme, the host and the port, and an entry that is not a valid regular expression is left out', async () => {
        const cases: Array<[string[], number]> = [
            [['*\\.corp\\.local', 'localhost'], 0],
            [['^localhost$'], 1],
            [['^https://localhost:\\d+$'], 0],
            [['dev\\.azure\\.com'], 1]
        ];
        for (const [bypass, expectedConnects] of cases) {
            connects = [];
            const client = new HttpClient({ ...trusting, proxy: { url: `http://127.0.0.1:${proxyPort}`, bypass } });
            try {
                assert.strictEqual((await client.request(url(), { retries: 0 })).body.toString(), 'hello from the origin', JSON.stringify(bypass));
            } finally {
                client.close();
            }
            assert.strictEqual(connects.length, expectedConnects, `CONNECT requests for the bypass list ${JSON.stringify(bypass)}`);
        }
    });

    it('gives up on a proxy that does not answer the CONNECT request within the time limit of the request', async () => {
        const client = new HttpClient({ ...trusting, timeoutMs: 500, proxy: { url: `http://127.0.0.1:${stuckProxyPort}`, bypass: [] } });
        const started = Date.now();
        try {
            await assert.rejects(() => client.request(url(), { retries: 0 }), (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT');
        } finally {
            client.close();
        }
        assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
    });

    it('gives up on a TLS handshake through the proxy that does not end within the time limit of the request', async () => {
        const client = new HttpClient({ ...trusting, timeoutMs: 500, proxy: { url: `http://127.0.0.1:${silentProxyPort}`, bypass: [] } });
        try {
            await assert.rejects(() => client.request(url(), { retries: 0 }), (error: NodeJS.ErrnoException) => error.code === 'ETIMEDOUT');
        } finally {
            client.close();
        }
        assert.strictEqual(connects.length, 1);
    });

    it('ends a request at its deadline, and when it is canceled, also while it waits for the proxy', async () => {
        const client = new HttpClient({ ...trusting, timeoutMs: 60000, proxy: { url: `http://127.0.0.1:${stuckProxyPort}`, bypass: [] } });
        try {
            await assert.rejects(() => client.request(url(), { retries: 0, deadlineMs: 300 }), /time limit/);
            const controller = new AbortController();
            setTimeout(() => controller.abort(), 300);
            await assert.rejects(() => client.request(url(), { retries: 0, signal: controller.signal }), AbortedError);
        } finally {
            client.close();
        }
    });

    it('does not repeat a request whose CONNECT request the proxy refuses, like the agent', async () => {
        const client = new HttpClient({ ...trusting, proxy: { url: `http://127.0.0.1:${busyProxyPort}`, bypass: [] } });
        try {
            await assert.rejects(() => client.request(url(), { retries: 4 }), /refused the CONNECT request.*HTTP 503/);
        } finally {
            client.close();
        }
        assert.strictEqual(connects.length, 1);
    });

    it('checks the certificate of a server that is given by its address against that address, not against the name of the proxy', async () => {
        const origin = (identity: Identity, text: string) => https.createServer({ cert: identity.certificate, key: identity.privateKey }, (_request, response) => response.end(text));
        const addressPort = await listen(origin(certificates.addressServer, 'hello from the address'));
        const namePort = await listen(origin(certificates.nameServer, 'hello from the name'));

        // A proxy that is known by its name, and that tunnels to the port that it is asked for.
        const proxy = http.createServer();
        proxy.on('connect', (request: http.IncomingMessage, clientSocket: net.Socket) => {
            clientSocket.on('error', () => undefined);
            const upstream = net.connect(Number(String(request.url).split(':').pop()), '127.0.0.1', () => {
                clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                upstream.pipe(clientSocket);
                clientSocket.pipe(upstream);
            });
            track(upstream);
            upstream.on('error', () => clientSocket.destroy());
        });
        servers.push(proxy);
        proxy.on('connection', track);
        // On all addresses, so that the name localhost reaches it over IPv4 and IPv6 alike.
        await new Promise<void>(resolve => proxy.listen(0, resolve));
        const namedProxy = `http://localhost:${(proxy.address() as AddressInfo).port}`;

        const client = new HttpClient({ ...trusting, proxy: { url: namedProxy, bypass: [] } });
        try {
            assert.strictEqual((await client.request(`https://127.0.0.1:${addressPort}/`, { retries: 0 })).body.toString(), 'hello from the address');
            await assert.rejects(() => client.request(`https://127.0.0.1:${namePort}/`, { retries: 0 }), /altnames|does not match/i);
        } finally {
            client.close();
        }
    });
});
