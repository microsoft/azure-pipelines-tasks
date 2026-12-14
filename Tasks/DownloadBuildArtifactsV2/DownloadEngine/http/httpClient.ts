import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import { Duplex } from 'stream';
import * as tls from 'tls';
import * as zlib from 'zlib';
import { URL } from 'url';
import { AbortedError, HttpError } from '../errors';
import { Logger, nullLogger } from '../util/logger';
import { withRetry } from '../util/concurrency';
import { telemetry } from '../util/telemetry';

export interface ProxyConfig {
    url: string;
    username?: string;
    password?: string;
    bypass?: string[];
}

/** The certificate (and its private key) that the client shows to servers that ask for one, in PEM form. */
export interface ClientCertificate {
    cert: string | Buffer;
    key: string | Buffer;
    /** The password of an encrypted private key. */
    passphrase?: string;
}

export interface HttpClientOptions {
    authorization?: () => string | undefined | Promise<string | undefined>;
    /**
     * Host names that may receive the Authorization header; a leading dot also matches sub domains. When omitted, every host the
     * caller marks as authenticated receives it.
     */
    trustedHosts?: string[];
    userAgent?: string;
    proxy?: ProxyConfig;
    ca?: Array<string | Buffer>;
    clientCertificate?: ClientCertificate;
    rejectUnauthorized?: boolean;
    allowInsecureLoopback?: boolean;
    maxSockets?: number;
    timeoutMs?: number;
    /** How often a call to Azure DevOps is repeated after a transient failure, like VSTS_HTTP_RETRY of the agent. 3 when omitted. */
    serviceRetries?: number;
    /** The wait before each repeat of a call to Azure DevOps; serviceRetryDelayMs when omitted. */
    serviceRetryDelayMs?: (attempt: number) => number;
    logger?: Logger;
}

/** The settings that decide how a client reaches the network, without credentials and logger, so that they can be sent to a worker thread. */
export type HttpClientWorkerOptions = Omit<HttpClientOptions, 'authorization' | 'logger' | 'serviceRetryDelayMs'>;

export interface RequestOptions {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    authenticated?: boolean;
    query?: Record<string, string | number | boolean | undefined>;
    timeoutMs?: number;
    deadlineMs?: number;
    retries?: number;
    /** A call to Azure DevOps: unless `retries` says otherwise, it is repeated like the agent repeats its calls (serviceRetries, isRepeatedByAgentClient). */
    service?: boolean;
    maxResponseBytes?: number;
    maxRedirects?: number;
    signal?: AbortSignal;
}

export interface HttpResponse {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
    url: string;
}

export interface HttpStream {
    status: number;
    headers: http.IncomingHttpHeaders;
    stream: http.IncomingMessage;
    url: string;
}

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNABORTED', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_SOCKET']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_DEADLINE_MS = 30 * 60 * 1000;
const DEFAULT_SERVICE_RETRIES = 3;

/**
 * The wait before repeating a call to Azure DevOps, like the agent (VssHttpRetryOptions): 10 seconds plus a part that doubles with every
 * attempt and varies by a fifth, so about 11, 13 and 17 seconds; never more than 10 minutes.
 */
export function serviceRetryDelayMs(attempt: number): number {
    const growth = (2 ** (attempt + 1) - 1) * 1000 * (0.8 + Math.random() * 0.4);
    return Math.min(10 * 60 * 1000, 10000 + growth);
}

export class RequestTimeoutError extends Error {
    readonly code = 'ETIMEDOUT';
    constructor(message: string) {
        super(message);
        this.name = 'RequestTimeoutError';
    }
}

export function isTransientError(error: unknown): boolean {
    if (error instanceof AbortedError) {
        return false;
    }
    if (error instanceof HttpError) {
        return TRANSIENT_STATUSES.has(error.status);
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && TRANSIENT_CODES.has(code);
}

const AGENT_CLIENT_CODES = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'ENETRESET']);
const NETWORK_CODES = new Set([...TRANSIENT_CODES, ...AGENT_CLIENT_CODES, 'ENOTFOUND']);

/**
 * The failures after which the HTTP client of the agent (VssHttpRetryMessageHandler) repeats a call to Azure DevOps: the answers 502, 503
 * and 504, and a connection that is reset, aborted or timed out, or a network or host that cannot be reached for now. A refused connection
 * (a proxy that is down, say), an unknown host, other answers and the time limit of the request end the call at once.
 */
export function isRepeatedByAgentClient(error: unknown): boolean {
    if (error instanceof HttpError) {
        return error.status === 502 || error.status === 503 || error.status === 504;
    }
    if (error instanceof RequestTimeoutError || error instanceof AbortedError) {
        return false;
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && AGENT_CLIENT_CODES.has(code);
}

/**
 * The failures after which the retry helper of the agent (AsyncHttpRetryHelper) repeats a download: the answers 408, 429 and 5xx, and any
 * failure of the network, also a refused connection, an unknown host and the time limit of the request.
 */
export function isRepeatedByAgentRetryHelper(error: unknown): boolean {
    if (error instanceof HttpError) {
        return error.status >= 500 || error.status === 408 || error.status === 429;
    }
    if (error instanceof AbortedError) {
        return false;
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && NETWORK_CODES.has(code);
}

export function contentDecoder(contentEncoding: string | string[] | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | undefined {
    const encoding = String(Array.isArray(contentEncoding) ? contentEncoding[0] : contentEncoding ?? '').trim().toLowerCase();
    if (encoding === 'gzip' || encoding === 'x-gzip') {
        return zlib.createGunzip();
    }
    if (encoding === 'deflate') {
        return zlib.createInflate();
    }
    if (encoding === 'br') {
        return zlib.createBrotliDecompress();
    }
    return undefined;
}

/** Larger responses are received in pieces whatever they advertise, so that a header cannot make the client reserve a large buffer. */
const MAX_PREALLOCATED_BODY_BYTES = 4 * 1024 * 1024;

function advertisedBodyLength(response: http.IncomingMessage): number | undefined {
    const status = response.statusCode ?? 0;
    const request = (response as http.IncomingMessage & { req?: http.ClientRequest }).req;
    if (request?.method === 'HEAD' || status < 200 || status === 204 || status === 304 || response.headers['transfer-encoding']) {
        return undefined;
    }
    const text = response.headers['content-length'];
    if (typeof text !== 'string' || !/^\d{1,12}$/.test(text)) {
        return undefined;
    }
    const length = Number(text);
    return length <= MAX_PREALLOCATED_BODY_BYTES ? length : undefined;
}

function hostMatches(host: string, patterns: string[]): boolean {
    const lower = host.toLowerCase();
    return patterns.some(pattern => {
        const entry = pattern.toLowerCase();
        return entry.startsWith('.') ? lower === entry.substring(1) || lower.endsWith(entry) : lower === entry;
    });
}

type CertificateList = Array<string | Buffer>;
type CertificateSource = 'default' | 'system' | 'bundled' | 'extra';

/** The PEM text of NODE_EXTRA_CA_CERTS, which Node adds to its own list of certificates, but not to a list that is given. */
function extraCertificatesOfNode(): string[] {
    const file = process.env.NODE_EXTRA_CA_CERTS;
    if (!file) {
        return [];
    }
    try {
        return [fs.readFileSync(file, 'utf8')];
    } catch {
        return [];
    }
}

/**
 * The certificates that servers are checked against. The agent plugin trusted the certificates of the operating system, so they are
 * trusted together with the ones that Node trusts (its own list and NODE_EXTRA_CA_CERTS) and Agent.CAInfo. Node 20 cannot read the
 * certificates of the system; there the list stays Node's own, NODE_EXTRA_CA_CERTS and Agent.CAInfo.
 */
function trustedCertificates(given: CertificateList | undefined): CertificateList | undefined {
    const getCACertificates = (tls as { getCACertificates?: (source: CertificateSource) => string[] }).getCACertificates;
    if (getCACertificates) {
        let system: string[] = [];
        try {
            system = getCACertificates('system');
        } catch {
            // Without the certificates of the system the others are still trusted.
        }
        return [...getCACertificates('default'), ...system, ...(given ?? [])];
    }
    return given && given.length ? [...tls.rootCertificates, ...extraCertificatesOfNode(), ...given] : undefined;
}

function createSecureContext(options: HttpClientOptions): tls.SecureContext {
    const settings: tls.SecureContextOptions = {};
    const ca = trustedCertificates(options.ca);
    if (ca) {
        settings.ca = ca;
    }
    if (options.clientCertificate) {
        settings.cert = options.clientCertificate.cert;
        settings.key = options.clientCertificate.key;
        settings.passphrase = options.clientCertificate.passphrase;
    }
    try {
        return tls.createSecureContext(settings);
    } catch (error) {
        if (!options.clientCertificate) {
            throw error;
        }
        throw new Error(`The client certificate of the agent cannot be used: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function asText(value: string | Buffer): string {
    return typeof value === 'string' ? value : value.toString('utf8');
}

class TunnelAgent extends https.Agent {
    constructor(private readonly proxy: URL, private readonly proxyAuthorization: string | undefined, private readonly agentOptions: https.AgentOptions) {
        super(agentOptions);
    }

    createConnection(options: https.RequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex | null | undefined {
        const host = String(options.host ?? options.hostname);
        const port = Number(options.port ?? 443);
        // A proxy that is given as https:// is spoken to over TLS as well, so that the password for it and the host that is asked for do not
        // cross the network in clear text. The proxy has to prove itself with the same certificates as any other server (also Agent.CAInfo).
        const overTls = this.proxy.protocol === 'https:';
        const connectOptions: http.RequestOptions = {
            host: this.proxy.hostname,
            port: Number(this.proxy.port || (overTls ? 443 : 80)),
            method: 'CONNECT',
            path: `${host}:${port}`,
            headers: {
                Host: `${host}:${port}`,
                ...(this.proxyAuthorization ? { 'Proxy-Authorization': this.proxyAuthorization } : {})
            }
        };
        // The Host header names the target, which Node would also take for the name that the certificate of the proxy is checked against.
        const connect = overTls
            ? https.request({
                ...connectOptions,
                agent: false,
                secureContext: this.agentOptions.secureContext,
                rejectUnauthorized: this.agentOptions.rejectUnauthorized,
                servername: net.isIP(this.proxy.hostname) ? '' : this.proxy.hostname
            } as https.RequestOptions)
            : http.request(connectOptions);

        // The time limit of a request starts only when it has its connection, and the connection is made here. Like the agent, whose time limit
        // covers the proxy too, the tunnel has to be ready within the time limit of the request: a proxy that does not answer the CONNECT
        // request, or a TLS handshake through the tunnel that does not end, would otherwise hold the request for ever.
        const limitMs = typeof options.timeout === 'number' && options.timeout > 0 ? options.timeout : DEFAULT_TIMEOUT_MS;
        let secure: tls.TLSSocket | undefined;
        let settled = false;
        const settle = (error: Error | null, stream?: Duplex) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            callback?.(error, stream as Duplex);
        };
        const timer = setTimeout(() => {
            connect.destroy();
            secure?.destroy();
            settle(new RequestTimeoutError(`The proxy did not open the connection to ${host}:${port} within ${Math.round(limitMs / 1000)}s.`));
        }, limitMs);

        connect.once('connect', (response, socket) => {
            if (settled) {
                socket.destroy();
                return;
            }
            if (response.statusCode !== 200) {
                socket.destroy();
                settle(new Error(`The proxy refused the CONNECT request to ${host}:${port} (HTTP ${response.statusCode}).`));
                return;
            }
            secure = tls.connect({
                socket,
                // The certificate is checked against the server that the tunnel leads to. Node would take the name of the proxy when the
                // server is given by its address, which has no server name.
                host: host.replace(/^\[(.*)\]$/, '$1'),
                servername: (options as tls.ConnectionOptions).servername ?? (net.isIP(host) ? undefined : host),
                secureContext: (options as tls.ConnectionOptions).secureContext,
                rejectUnauthorized: options.rejectUnauthorized
            });
            secure.once('secureConnect', () => settle(null, secure));
            secure.once('error', error => settle(error));
        });
        connect.once('error', error => settle(error));
        connect.end();
        return undefined;
    }
}

export class HttpClient {
    private readonly logger: Logger;
    private readonly direct: https.Agent;
    private readonly plain = new http.Agent({ keepAlive: true, maxSockets: 128 });
    private tunnel: https.Agent | undefined;
    private readonly proxyUrl: URL | undefined;
    private readonly bypassPatterns: RegExp[] = [];
    // Created once and shared by every connection: passing `ca` per connection would parse the certificates each time, which counts when
    // hundreds of connections are opened at once. It also holds the client certificate, which so reaches the connections through a proxy too.
    private readonly secureContext: tls.SecureContext;

    constructor(private readonly options: HttpClientOptions = {}) {
        this.logger = options.logger ?? nullLogger;
        this.secureContext = createSecureContext(options);
        this.direct = new https.Agent({
            keepAlive: true,
            maxSockets: options.maxSockets ?? 256,
            maxFreeSockets: options.maxSockets ?? 256,
            secureContext: this.secureContext,
            rejectUnauthorized: options.rejectUnauthorized
        });

        const proxy = options.proxy?.url
            ?? process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
        if (proxy) {
            this.proxyUrl = new URL(proxy);
            const bypass = options.proxy?.bypass ?? (process.env.NO_PROXY ?? process.env.no_proxy ?? '').split(',');
            for (const entry of bypass) {
                // Like the agent: every entry is a regular expression that ignores case, and an entry that is not a valid one is left out.
                const pattern = entry.trim();
                if (!pattern) {
                    continue;
                }
                try {
                    this.bypassPatterns.push(new RegExp(pattern, 'i'));
                } catch {
                    this.logger.debug(`The proxy bypass entry '${pattern}' is not a valid regular expression; it is ignored.`);
                }
            }
        }
    }

    close(): void {
        this.direct.destroy();
        this.plain.destroy();
        this.tunnel?.destroy();
    }

    /** The network settings of this client, for a worker thread that makes requests of its own. Certificates are sent as text. */
    workerOptions(): HttpClientWorkerOptions {
        const { trustedHosts, userAgent, proxy, ca, clientCertificate, rejectUnauthorized, allowInsecureLoopback, maxSockets, timeoutMs } = this.options;
        return {
            trustedHosts,
            userAgent,
            proxy,
            ca: ca?.map(asText),
            ...(clientCertificate ? { clientCertificate: { cert: asText(clientCertificate.cert), key: asText(clientCertificate.key), passphrase: clientCertificate.passphrase } } : {}),
            rejectUnauthorized,
            allowInsecureLoopback,
            maxSockets,
            timeoutMs
        };
    }

    private agentFor(url: URL): https.Agent {
        // Like the agent, an entry of the bypass list is matched against the scheme and the host, with the port when it is not the default one.
        const target = `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`;
        if (!this.proxyUrl || this.bypassPatterns.some(pattern => pattern.test(target))) {
            return this.direct;
        }
        let tunnel = this.tunnel;
        if (!tunnel) {
            const username = this.options.proxy?.username ?? decodeURIComponent(this.proxyUrl.username);
            const password = this.options.proxy?.password ?? decodeURIComponent(this.proxyUrl.password);
            const authorization = username ? `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` : undefined;
            tunnel = this.tunnel = new TunnelAgent(this.proxyUrl, authorization, {
                keepAlive: true,
                maxSockets: this.options.maxSockets ?? 256,
                maxFreeSockets: this.options.maxSockets ?? 256,
                secureContext: this.secureContext,
                rejectUnauthorized: this.options.rejectUnauthorized
            });
        }
        return tunnel;
    }

    private isAllowed(url: URL): boolean {
        if (url.protocol === 'https:') {
            return true;
        }
        return url.protocol === 'http:' && this.options.allowInsecureLoopback === true
            && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
    }

    private buildUrl(input: string, query?: RequestOptions['query']): URL {
        const url = new URL(input);
        if (!this.isAllowed(url)) {
            throw new Error(`Only HTTPS service URLs are supported: ${url.protocol}//${url.host}`);
        }
        if (query) {
            for (const [key, value] of Object.entries(query)) {
                if (value !== undefined) {
                    url.searchParams.set(key, String(value));
                }
            }
        }
        return url;
    }

    private async buildHeaders(url: URL, options: RequestOptions, authenticated: boolean): Promise<Record<string, string>> {
        const headers: Record<string, string> = {
            'User-Agent': this.options.userAgent ?? 'DownloadBuildArtifacts',
            ...options.headers
        };
        const hasHeader = (name: string) => Object.keys(headers).some(key => key.toLowerCase() === name);
        if (!hasHeader('accept-encoding')) {
            headers['Accept-Encoding'] = 'gzip, deflate';
        }
        if (authenticated && this.options.authorization && !hasHeader('authorization')
            && (!this.options.trustedHosts || hostMatches(url.hostname, this.options.trustedHosts))) {
            const authorization = await this.options.authorization();
            if (authorization) {
                headers['Authorization'] = authorization;
            }
        }
        return headers;
    }

    private open(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, timeoutMs: number, signal?: AbortSignal, deadlineAt?: number): Promise<http.IncomingMessage> {
        return new Promise<http.IncomingMessage>((resolve, reject) => {
            if (signal?.aborted) {
                reject(new AbortedError());
                return;
            }

            const requestHeaders = { ...headers };
            if (body) {
                requestHeaders['Content-Length'] = String(body.length);
            } else if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
                requestHeaders['Content-Length'] = '0';
            }

            const secure = url.protocol === 'https:';
            const request = (secure ? https : http).request({
                protocol: url.protocol,
                hostname: url.hostname,
                port: url.port || (secure ? 443 : 80),
                path: url.pathname + url.search,
                method,
                headers: requestHeaders,
                agent: secure ? this.agentFor(url) : this.plain,
                timeout: timeoutMs,
                servername: secure && !net.isIP(url.hostname) ? url.hostname : undefined
            } as https.RequestOptions);

            let received: http.IncomingMessage | undefined;
            let deadline: NodeJS.Timeout | undefined;
            // A request that is still waiting for its connection (a proxy that has not answered) reports nothing when it is destroyed, so the
            // deadline and the cancellation also fail it here.
            const onAbort = () => {
                const error = new AbortedError();
                request.destroy(error);
                if (!received) {
                    fail(error);
                }
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            const cleanup = () => {
                signal?.removeEventListener('abort', onAbort);
                clearTimeout(deadline);
            };
            const fail = (error: Error) => {
                cleanup();
                reject(error);
            };
            if (deadlineAt !== undefined) {
                deadline = setTimeout(() => {
                    const error = new RequestTimeoutError(`The request to ${url.host} did not finish within its time limit.`);
                    if (received) {
                        received.destroy(error);
                        return;
                    }
                    request.destroy(error);
                    fail(error);
                }, Math.max(0, deadlineAt - Date.now()));
                deadline.unref();
            }

            request.once('timeout', () => request.destroy(new RequestTimeoutError(`The request to ${url.host} timed out after ${Math.round(timeoutMs / 1000)}s of inactivity.`)));
            request.on('error', fail);
            request.once('response', response => {
                received = response;
                response.once('end', cleanup);
                response.once('error', cleanup);
                response.once('close', cleanup);
                resolve(response);
            });
            request.end(body);
        });
    }

    private async readBody(response: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
        const decoder = contentDecoder(response.headers['content-encoding']);
        const source: NodeJS.ReadableStream = decoder ? response.pipe(decoder) : response;

        // A body of known size goes into one buffer, which saves the list of small buffers and the final copy, and lets the buffer be
        // handed to a worker thread without copying.
        const advertised = decoder ? undefined : advertisedBodyLength(response);
        if (advertised !== undefined && advertised > maxBytes) {
            response.destroy();
            throw new Error(`The response exceeds the supported size of ${maxBytes} bytes.`);
        }
        const body = advertised === undefined ? undefined : Buffer.allocUnsafeSlow(advertised);

        const chunks: Buffer[] = [];
        let total = 0;
        await new Promise<void>((resolve, reject) => {
            source.on('data', (chunk: Buffer) => {
                if (total + chunk.length > maxBytes || (body && total + chunk.length > body.length)) {
                    reject(new Error(`The response exceeds the supported size of ${maxBytes} bytes.`));
                    response.destroy();
                    return;
                }
                if (body) {
                    chunk.copy(body, total);
                } else {
                    chunks.push(chunk);
                }
                total += chunk.length;
            });
            source.once('end', resolve);
            source.once('error', reject);
            response.once('error', reject);
            response.once('aborted', () => reject(response.errored ?? Object.assign(new Error('The response was aborted.'), { code: 'ECONNRESET' })));
        });
        if (body) {
            if (total !== body.length) {
                throw Object.assign(new Error('The response ended before its advertised length.'), { code: 'ECONNRESET' });
            }
            return body;
        }
        return Buffer.concat(chunks);
    }

    private async errorFor(url: URL, method: string, response: http.IncomingMessage): Promise<HttpError> {
        let text = '';
        try {
            text = (await this.readBody(response, 64 * 1024)).toString('utf8').substring(0, 2048);
        } catch {
            // The status code is what matters.
        }
        const requestId = (response.headers['x-vss-e2eid'] ?? response.headers['x-ms-request-id'] ?? response.headers['activityid']) as string | undefined;
        let detail = text;
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed.message === 'string') {
                detail = parsed.message;
            }
        } catch {
            // Not JSON.
        }
        const status = response.statusCode ?? 0;
        return new HttpError(
            `${method} ${url.origin}${url.pathname} failed with HTTP ${status}${detail ? `: ${detail}` : ''}${requestId ? ` (request ${requestId})` : ''}`,
            status,
            requestId,
            text,
            parseRetryAfter(response.headers['retry-after'])
        );
    }

    async requestStream(input: string, options: RequestOptions = {}): Promise<HttpStream> {
        const method = (options.method ?? 'GET').toUpperCase();
        const authenticated = options.authenticated !== false;
        const body = typeof options.body === 'string' ? Buffer.from(options.body, 'utf8') : options.body;
        let url = this.buildUrl(input, options.query);
        let headers = await this.buildHeaders(url, options, authenticated);
        let currentMethod = method;
        let currentBody = body;
        const deadlineAt = options.deadlineMs && options.deadlineMs > 0 ? Date.now() + options.deadlineMs : undefined;

        for (let redirects = 0; ; redirects++) {
            const started = Date.now();
            const response = await this.open(url, currentMethod, headers, currentBody, options.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal, deadlineAt);
            const status = response.statusCode ?? 0;
            this.logger.debug(`${currentMethod} ${url.origin}${url.pathname} -> ${status} (${Date.now() - started}ms)`);
            if (status === 429 || status === 503) {
                telemetry.add('throttled');
            }

            if (REDIRECT_STATUSES.has(status) && response.headers.location) {
                response.resume();
                if (redirects >= (options.maxRedirects ?? 5)) {
                    throw new HttpError(`Too many redirects while requesting ${url.origin}${url.pathname}.`, status);
                }
                const next = new URL(response.headers.location, url);
                if (!this.isAllowed(next)) {
                    throw new HttpError(`Refusing to follow a redirect to a non HTTPS location (${next.protocol}).`, status);
                }
                const nextHeaders = { ...headers };
                if (next.host !== url.host) {
                    delete nextHeaders['Authorization'];
                    delete nextHeaders['authorization'];
                }
                if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
                    currentMethod = 'GET';
                    currentBody = undefined;
                    delete nextHeaders['Content-Type'];
                    delete nextHeaders['content-type'];
                }
                url = next;
                headers = nextHeaders;
                continue;
            }

            if (status >= 200 && status < 300) {
                return { status, headers: response.headers, stream: response, url: url.toString() };
            }
            throw await this.errorFor(url, currentMethod, response);
        }
    }

    async request(input: string, options: RequestOptions = {}): Promise<HttpResponse> {
        const deadlineMs = options.deadlineMs ?? Math.max(DEFAULT_DEADLINE_MS, options.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        const attemptOnce = async (): Promise<HttpResponse> => {
            const result = await this.requestStream(input, { ...options, deadlineMs });
            const body = await this.readBody(result.stream, options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES);
            return { status: result.status, headers: result.headers, body, url: result.url };
        };

        if (!options.retries && !options.service) {
            return attemptOnce();
        }

        return withRetry(() => attemptOnce(), {
            retries: options.retries ?? this.options.serviceRetries ?? DEFAULT_SERVICE_RETRIES,
            signal: options.signal,
            shouldRetry: options.service ? isRepeatedByAgentClient : isTransientError,
            delayMs: options.service ? this.options.serviceRetryDelayMs ?? serviceRetryDelayMs : undefined,
            delayHint: error => error instanceof HttpError ? error.retryAfterMs : undefined,
            onRetry: (error, attempt, wait) => {
                telemetry.add('httpRetries');
                this.logger.debug(`Retrying ${options.method ?? 'GET'} ${input.split('?')[0]} (attempt ${attempt + 1}) in ${wait}ms: ${(error as Error).message}`);
            }
        });
    }

    async json<T = unknown>(input: string, options: RequestOptions = {}): Promise<T> {
        const response = await this.request(input, {
            ...options,
            headers: { Accept: 'application/json', ...options.headers }
        });
        try {
            return JSON.parse(response.body.toString('utf8')) as T;
        } catch {
            throw new HttpError(`The response of ${input.split('?')[0]} is not valid JSON.`, response.status);
        }
    }
}

function parseRetryAfter(value: string | string[] | undefined): number | undefined {
    const text = Array.isArray(value) ? value[0] : value;
    if (!text) {
        return undefined;
    }
    if (/^\d+$/.test(text)) {
        return Number(text) * 1000;
    }
    const date = Date.parse(text);
    return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
