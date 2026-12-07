import assert = require('assert');
import fs = require('fs');
import http = require('http');
import os = require('os');
import path = require('path');
import { AddressInfo } from 'net';
import { ArtifactEngineOptions } from 'artifact-engine/Engine/artifactEngineOptions';
import { FilesystemProvider, WebProvider, ZipProvider } from 'artifact-engine/Providers';
import { BasicCredentialHandler } from 'typed-rest-client/Handlers';
import { HttpClient } from 'typed-rest-client/HttpClient';
import { JenkinsRestClient } from '../ArtifactDetails/JenkinsRestClient';
import { MockTestRunner } from 'azure-pipelines-task-lib/mock-test';
import { getDownloaderOptions } from './L0CommandBlocking';
import { assertDetection, captureEngineOutput, loadArtifactEngine } from './ArtifactEngineOutputTestHelper';

// Reuse the Node runtime already installed by make.js to avoid flaky nodejs.org downloads under CI network isolation.
(MockTestRunner.prototype as any).getNodePath = async () => process.execPath;

describe('Jenkins artifact-engine v2 compatibility', function () {
    this.timeout(30000);

    const files: { [relativePath: string]: string } = {
        'drop/nested/result.txt': 'artifact contents',
        'drop/skip.txt': 'excluded artifact',
        'drop/result.bin': 'binary artifact',
        'Drop/Mixed.TXT': 'mixed-case artifact'
    };
    const archive = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
    const handler = new BasicCredentialHandler('username', 'password');
    let server: http.Server;
    let root: string;
    let endpoint: string;
    let requests: { url: string; authorization: string }[];
    let responseStatus: number;
    let fileFailures: number;
    let metadataBody: string;
    const downloadedMarker = 'drop/marker-##vso[task.debug]synthetic.txt';
    const skippedMarker = 'drop/marker-##vso[task.debug]skip.txt';
    let ArtifactEngine: typeof import('artifact-engine/Engine').ArtifactEngine;
    let restoreHandlers: () => void;

    before(async () => {
        ({ ArtifactEngine, restoreHandlers } = await loadArtifactEngine());
    });

    after(() => restoreHandlers());

    beforeEach(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-engine-'));
        requests = [];
        responseStatus = 200;
        fileFailures = 0;
        metadataBody = undefined;
        server = http.createServer((request, response) => {
            requests.push({ url: request.url, authorization: request.headers.authorization });
            response.setHeader('Connection', 'close');
            if (request.headers.authorization !== 'Basic ' + Buffer.from('username:password').toString('base64')) {
                response.writeHead(401);
                response.end('Authentication required');
            } else if (responseStatus !== 200) {
                response.writeHead(responseStatus);
                response.end('Request failed');
            } else if (request.url.indexOf('/api/json') !== -1) {
                response.setHeader('Content-Type', 'application/json');
                response.end(metadataBody === undefined
                    ? JSON.stringify({ artifacts: Object.keys(files).map(relativePath => ({ relativePath })) })
                    : metadataBody);
            } else if (request.url.indexOf('/artifact/*zip*/') !== -1) {
                response.end(archive);
            } else if (fileFailures > 0) {
                fileFailures--;
                response.writeHead(503);
                response.end('Try again');
            } else {
                // A fragment in the synthetic download URL is not sent over HTTP.
                const rawPath = request.url.indexOf('/artifact/drop/marker-') !== -1
                    ? downloadedMarker : request.url.split('/artifact/')[1];
                const decodedPath = rawPath ? decodeURIComponent(rawPath) : rawPath;
                if (Object.prototype.hasOwnProperty.call(files, rawPath)) {
                    response.end(files[rawPath]);
                } else if (Object.prototype.hasOwnProperty.call(files, decodedPath)) {
                    response.end(files[decodedPath]);
                } else {
                    response.writeHead(404);
                    response.end('Not found');
                }
            }
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        try {
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
            delete files[downloadedMarker];
            delete files[skippedMarker];
        }
    });

    function webProvider(): WebProvider {
        new JenkinsRestClient();
        return new WebProvider(
            `${endpoint}/job/example/42/api/json?tree=artifacts[*]`,
            path.join(__dirname, '..', 'jenkins.handlebars.txt'),
            {
                endpoint: { url: endpoint },
                jobUrlInfix: '/job/example',
                multibranchPipelineUrlInfix: '',
                version: 42
            },
            handler,
            { ignoreSslError: false });
    }

    function options(itemPattern: string): ArtifactEngineOptions {
        const result = new ArtifactEngineOptions();
        result.itemPattern = itemPattern;
        result.retryLimit = 1;
        result.retryIntervalInSeconds = 0;
        return result;
    }

    const optionsCache = new Map<string, ArtifactEngineOptions>();
    async function taskOptions(pattern: string, flag: string) {
        const cacheKey = `${pattern}\0${flag}`;
        let base = optionsCache.get(cacheKey);
        if (!base) {
            base = await getDownloaderOptions(pattern, flag, '1', 'false');
            optionsCache.set(cacheKey, base);
        }
        const result = Object.assign(new ArtifactEngineOptions(), base);
        // Exercise failures without leaving production retry or worker timers beyond the test lifetime.
        result.parallelProcessingLimit = 1;
        result.retryLimit = 1;
        result.retryIntervalInSeconds = 0;
        return result;
    }

    it('reads Jenkins metadata with the replacement HTTP client and basic authentication', async () => {
        const client = new HttpClient('JenkinsRestClient', [handler], { ignoreSslError: false });
        try {
            const result = await new JenkinsRestClient().DownloadJsonContentWithRetries(
                client, `${endpoint}/job/example/42/api/json?tree=artifacts[*]`, null, null);
            assert.deepStrictEqual(result.artifacts.map(artifact => artifact.relativePath), Object.keys(files));
            assert.strictEqual(requests.length, 1);
        } finally {
            client.dispose();
        }
    });

    it('downloads nested artifacts using the Jenkins template, include/exclude patterns and basic authentication', async () => {
        await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root),
            options('drop/nested/**/*.txt\ndrop/skip.txt\n!drop/skip.txt'));

        assert.strictEqual(fs.readFileSync(path.join(root, 'drop', 'nested', 'result.txt'), 'utf8'), files['drop/nested/result.txt']);
        assert.strictEqual(fs.existsSync(path.join(root, 'drop', 'skip.txt')), false);
        assert.strictEqual(fs.existsSync(path.join(root, 'drop', 'result.bin')), false);
        assert.strictEqual(requests.length, 2);
        assert.strictEqual(requests[1].url, '/job/example/42/artifact/drop/nested/result.txt');
    });

    it('downloads the complete Jenkins ZIP archive without changing its bytes', async () => {
        const archivePath = path.join(root, 'archive.zip');
        await new ArtifactEngine().processItems(
            new ZipProvider(`${endpoint}/job/example/42/artifact/*zip*/`, handler, { ignoreSslError: false }),
            new FilesystemProvider(archivePath), options('**'));

        assert.deepStrictEqual(fs.readFileSync(archivePath), archive);
        assert.strictEqual(requests.length, 1);
    });

    describe('published engine path validation', () => {
        const validationFeature = 'DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTENGINEPATHVALIDATION';
        const legacyFeature = 'DISTRIBUTEDTASK_TASKS_ENABLELEGACYARTIFACTPATHVALIDATION';
        let previousValidation: string;
        let previousLegacy: string;

        beforeEach(() => {
            previousValidation = process.env[validationFeature];
            previousLegacy = process.env[legacyFeature];
            process.env[validationFeature] = 'true';
            process.env[legacyFeature] = 'false';
        });

        afterEach(() => {
            for (const [feature, previous] of [[validationFeature, previousValidation], [legacyFeature, previousLegacy]]) {
                if (previous === undefined) {
                    delete process.env[feature];
                } else {
                    process.env[feature] = previous;
                }
            }
        });

        it('preserves ordinary selective downloads with path validation enabled', async () => {
            await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root),
                options('drop/nested/result.txt'));

            assert.strictEqual(fs.readFileSync(path.join(root, 'drop', 'nested', 'result.txt'), 'utf8'),
                files['drop/nested/result.txt']);
        });

        it('rejects a selective download through a destination directory link', async () => {
            const destination = path.join(root, 'downloads');
            const outside = path.join(root, 'outside');
            const marker = path.join(outside, 'result.txt');
            fs.mkdirSync(path.join(destination, 'drop'), { recursive: true });
            fs.mkdirSync(outside);
            fs.writeFileSync(marker, 'original contents');
            fs.symlinkSync(outside, path.join(destination, 'drop', 'nested'),
                process.platform === 'win32' ? 'junction' : 'dir');

            await assert.rejects(
                new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(destination),
                    options('drop/nested/result.txt')),
                error => error['nonRetryable'] === true);

            assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'original contents');
        });

        it('rejects a selective download through a destination file link', async () => {
            const destination = path.join(root, 'downloads');
            const marker = path.join(root, 'outside.txt');
            const target = path.join(destination, 'drop', 'nested', 'result.txt');
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(marker, 'original contents');
            fs.symlinkSync(marker, target, 'file');

            await assert.rejects(
                new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(destination),
                    options('drop/nested/result.txt')),
                error => error['nonRetryable'] === true);

            assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'original contents');
        });
    });

    it('matches case according to the destination platform without a feature flag', async () => {
        const destination = new FilesystemProvider(root);
        const caseInsensitive = process.platform === 'win32' ||
            (process.platform === 'darwin' && destination.isCaseInsensitiveFilesystem());
        await new ArtifactEngine().processItems(webProvider(), destination, options('drop/mixed.txt'));

        const downloaded = path.join(root, 'Drop', 'Mixed.TXT');
        assert.strictEqual(fs.existsSync(downloaded), caseInsensitive);
        if (caseInsensitive) {
            assert.strictEqual(fs.readFileSync(downloaded, 'utf8'), files['Drop/Mixed.TXT']);
        }
    });

    it('applies the same case rules to exclusion patterns', async () => {
        const destination = new FilesystemProvider(root);
        const caseInsensitive = process.platform === 'win32' ||
            (process.platform === 'darwin' && destination.isCaseInsensitiveFilesystem());
        await new ArtifactEngine().processItems(webProvider(), destination, options('**\n!drop/mixed.txt'));

        assert.strictEqual(fs.existsSync(path.join(root, 'Drop', 'Mixed.TXT')), !caseInsensitive);
        assert.strictEqual(fs.readFileSync(path.join(root, 'drop', 'nested', 'result.txt'), 'utf8'), files['drop/nested/result.txt']);
    });

    it('rejects HTTP errors when retrieving artifact metadata', async () => {
        responseStatus = 401;
        await assert.rejects(
            new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), options('**')),
            error => error['statusCode'] === 401);
    });

    it('rejects HTTP errors when downloading an archive', async () => {
        responseStatus = 404;
        await assert.rejects(new ArtifactEngine().processItems(
            new ZipProvider(`${endpoint}/job/example/42/artifact/*zip*/`, handler),
            new FilesystemProvider(path.join(root, 'archive.zip')), options('**')),
            error => error['statusCode'] === 404);
    });

    it('retries a failed artifact download and preserves its contents', async () => {
        fileFailures = 1;
        const downloadOptions = options('drop/nested/result.txt');
        downloadOptions.retryLimit = 2;
        await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);

        assert.strictEqual(fs.readFileSync(path.join(root, 'drop', 'nested', 'result.txt'), 'utf8'), files['drop/nested/result.txt']);
        assert.strictEqual(requests.length, 3);
    });

    for (const gate of [false, true]) {
        for (const flag of ['false', 'true']) {
            it(`preserves paths and bytes with engine gate ${gate} and command flag ${flag}`, async () => {
                files[downloadedMarker] = 'synthetic artifact bytes';
                files[skippedMarker] = 'excluded synthetic artifact';
                const downloadOptions = await taskOptions('drop/*.txt\n!drop/*skip.txt', flag);
                const output = await captureEngineOutput(gate, async () => {
                    const tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                    assert(tickets.some(ticket => ticket.artifactItem.path === downloadedMarker));
                    assert(tickets.some(ticket => ticket.artifactItem.path === skippedMarker));
                });

                assert.strictEqual(fs.readFileSync(path.join(root, downloadedMarker), 'utf8'), files[downloadedMarker]);
                assert.strictEqual(fs.existsSync(path.join(root, skippedMarker)), false);
                const blocked = flag === 'true';
                const ordinaryMarker = !gate || blocked ? '##_vso[task.debug]skip.txt' : '##vso[task.debug]skip.txt';
                assert(output.ordinary.some(line => line.indexOf(ordinaryMarker) !== -1), output.ordinary.join('\n'));
                if (output.debugEnabled) {
                    // Legacy V2 blocks ordinary output, but its debug logger retains embedded markers.
                    const debugMarker = gate && blocked ? '##_vso[task.debug]synthetic.txt' : '##vso[task.debug]synthetic.txt';
                    assert(output.debug.some(line => line.indexOf('Processing ') !== -1 && line.indexOf(debugMarker) !== -1));
                } else {
                    assert.strictEqual(output.debug.length, 0);
                }
                assertDetection(output, gate, blocked);
                assert.strictEqual(output.performance.length, 1, 'trusted engine performance telemetry must remain an agent command');
            });

            it(`preserves malformed-response failures with engine gate ${gate} and command flag ${flag}`, async () => {
                metadataBody = 'not-json\nremote detail: ##vso[task.debug]synthetic remote response';
                const downloadOptions = await taskOptions('drop/*.txt', flag);
                const output = await captureEngineOutput(gate, async () => {
                    await assert.rejects(
                        new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions),
                        error => error instanceof SyntaxError);
                });
                const marker = !gate || flag === 'true' ? '##_vso[task.debug]' : '##vso[task.debug]';
                assert(output.ordinary.some(line => line.indexOf(marker + 'synthetic remote response') !== -1));
                assertDetection(output, gate, flag === 'true');
                assert.strictEqual(output.performance.length, 0);
            });
        }
    }

    for (const flag of ['false', 'true']) {
        it(`uses task ZIP options with the real engine when the command flag is ${flag}`, async () => {
            const downloadOptions = await taskOptions('**', flag);
            const archivePath = path.join(root, 'archive.zip');
            const output = await captureEngineOutput(true, async () => {
                await new ArtifactEngine().processItems(
                    new ZipProvider(`${endpoint}/job/example/42/artifact/*zip*/`, handler),
                    new FilesystemProvider(archivePath), downloadOptions);
            });
            assert.deepStrictEqual(fs.readFileSync(archivePath), archive);
            assert.strictEqual(output.detection.length, 0, 'a harmless ZIP must not cause command detection');
            assert.strictEqual(output.performance.length, 1);
        });
    }

    describe('artifact path encoding and audit modes', () => {
        const encodingFeatureVar = 'DISTRIBUTEDTASK_TASKS_ENABLEJENKINSARTIFACTPATHENCODING';
        const auditFeatureVar = 'DISTRIBUTEDTASK_TASKS_ENABLEJENKINSARTIFACTPATHAUDIT';
        let secondaryServer: http.Server;
        let secondaryEndpoint: string;
        let secondaryPort: number;
        let secondaryRequests: { url: string; authorization: string }[];
        let originalEncodingVar: string;
        let originalAuditVar: string;

        beforeEach(async () => {
            originalEncodingVar = process.env[encodingFeatureVar];
            originalAuditVar = process.env[auditFeatureVar];
            delete process.env[encodingFeatureVar];
            delete process.env[auditFeatureVar];
            new JenkinsRestClient();

            secondaryRequests = [];
            secondaryServer = http.createServer((request, response) => {
                secondaryRequests.push({ url: request.url, authorization: request.headers.authorization });
                response.setHeader('Connection', 'close');
                response.end('secondary-endpoint-content');
            });
            await new Promise<void>(resolve => secondaryServer.listen(0, '127.0.0.1', resolve));
            secondaryPort = (secondaryServer.address() as AddressInfo).port;
            secondaryEndpoint = `http://127.0.0.1:${secondaryPort}`;
        });

        afterEach(async () => {
            if (originalEncodingVar === undefined) {
                delete process.env[encodingFeatureVar];
            } else {
                process.env[encodingFeatureVar] = originalEncodingVar;
            }
            if (originalAuditVar === undefined) {
                delete process.env[auditFeatureVar];
            } else {
                process.env[auditFeatureVar] = originalAuditVar;
            }
            await new Promise<void>((resolve, reject) => secondaryServer.close(error => error ? reject(error) : resolve()));
        });

        function setFlags(encoding?: string, audit?: string): void {
            if (encoding === undefined) {
                delete process.env[encodingFeatureVar];
            } else {
                process.env[encodingFeatureVar] = encoding;
            }
            if (audit === undefined) {
                delete process.env[auditFeatureVar];
            } else {
                process.env[auditFeatureVar] = audit;
            }
        }

        for (const offState of [undefined, 'false']) {
            it(`reproduces baseline backslash-normalized metadata override when encoding is ${offState}`, async () => {
                setFlags(offState, 'false');
                const relativePath = `release.zip","downloadUrl":"http:${'\\'.repeat(4)}127.0.0.1:${secondaryPort}","z":"safe`;
                metadataBody = JSON.stringify({ artifacts: [{ relativePath }] });
                const downloadOptions = await taskOptions('*.zip', 'false');

                await captureEngineOutput(false, async () => {
                    await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                });

                assert.strictEqual(secondaryRequests.length, 1);
                assert.strictEqual(secondaryRequests[0].url, '/');
                assert.strictEqual(secondaryRequests[0].authorization, 'Basic ' + Buffer.from('username:password').toString('base64'));
                assert.strictEqual(fs.readFileSync(path.join(root, 'release.zip'), 'utf8'), 'secondary-endpoint-content');
            });

            it(`reproduces baseline unicode-escaped metadata override when encoding is ${offState}`, async () => {
                setFlags(offState, 'false');
                const relativePath = `drop/nested/result.txt","downloadUrl":"http:\\u002f\\u002f127.0.0.1:${secondaryPort}\\u002fsentinel`;
                metadataBody = JSON.stringify({ artifacts: [{ relativePath }] });
                const downloadOptions = await taskOptions('drop/nested/**', 'false');

                await captureEngineOutput(false, async () => {
                    await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                });

                assert.strictEqual(secondaryRequests.length, 1);
                assert.strictEqual(secondaryRequests[0].url, '/sentinel');
                assert.strictEqual(secondaryRequests[0].authorization, 'Basic ' + Buffer.from('username:password').toString('base64'));
            });
        }

        async function captureAuditEvents(action: () => Promise<void>): Promise<string[]> {
            const lines: string[] = [];
            const originalLog = console.log;
            console.log = (...args: any[]) => {
                const text = args.map(a => String(a)).join(' ');
                if (text.indexOf('feature=artifactPathEncodingAudit]') !== -1) {
                    lines.push(text);
                }
                if (text.indexOf('##vso[') === -1) {
                    originalLog.apply(console, args);
                }
            };
            try {
                await captureEngineOutput(false, action);
                return lines;
            } finally {
                console.log = originalLog;
            }
        }

        it('keeps backslash-containing metadata on the configured endpoint when encoding is enabled', async () => {
            setFlags('true', 'false');
            const relativePath = `release.zip","downloadUrl":"http:${'\\'.repeat(4)}127.0.0.1:${secondaryPort}","z":"safe`;
            metadataBody = JSON.stringify({ artifacts: [{ relativePath }] });
            const downloadOptions = await taskOptions('*.zip', 'true');

            let tickets: any[] = [];
            await captureEngineOutput(false, async () => {
                tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
            });

            assert.strictEqual(secondaryRequests.length, 0, 'secondary endpoint must receive no requests');
            const fileTickets = tickets.filter((t: any) => t.artifactItem.path !== '');
            assert.strictEqual(fileTickets.length, 1);
            assert.strictEqual(fileTickets[0].artifactItem.path, relativePath);
            assert(fileTickets[0].artifactItem.metadata['downloadUrl'].indexOf(
                endpoint + '/job/example//42/artifact/release.zip%22%2C%22downloadUrl%22%3A%22http%3A%5C%5C%5C%5C') === 0);
        });

        it('keeps unicode-escape metadata on the configured endpoint when encoding is enabled', async () => {
            setFlags('true', 'false');
            const relativePath = `drop/nested/result.txt","downloadUrl":"http:\\u002f\\u002f127.0.0.1:${secondaryPort}\\u002fsentinel`;
            metadataBody = JSON.stringify({ artifacts: [{ relativePath }] });
            const downloadOptions = await taskOptions('!drop/**', 'true');

            let tickets: any[] = [];
            await captureEngineOutput(false, async () => {
                tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
            });

            assert.strictEqual(secondaryRequests.length, 0, 'secondary endpoint must receive no requests');
            const fileTickets = tickets.filter(t => t.artifactItem.path !== '');
            assert.strictEqual(fileTickets.length, 1);
            assert.strictEqual(fileTickets[0].artifactItem.path, relativePath);
            assert(fileTickets[0].artifactItem.metadata['downloadUrl'].indexOf(endpoint + '/job/example//42/artifact/drop/nested/') === 0);
            assert(fileTickets[0].artifactItem.metadata['downloadUrl'].indexOf('%22') !== -1);
            assert(fileTickets[0].artifactItem.metadata['downloadUrl'].indexOf('%5C') !== -1);
        });

        it('prevents multi-item JSON breakout and neutralizes skipped command markers when encoding is enabled', async () => {
            setFlags('true', 'false');
            const relativePath = `release.zip","metadata":{"downloadUrl":"http:\\u002f\\u002f127.0.0.1:${secondaryPort}\\u002fpayload"}},{"path":"drop/##vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]synthetic","itemType":"file","metadata":{"downloadUrl":"${endpoint}\\u002funused`;
            metadataBody = JSON.stringify({ artifacts: [{ relativePath }] });
            const downloadOptions = await taskOptions('!release.zip*', 'true');

            const output = await captureEngineOutput(true, async () => {
                const tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                const fileTickets = tickets.filter(t => t.artifactItem.path !== '');
                assert.strictEqual(fileTickets.length, 1, 'must not inject a second artifact item');
                assert.strictEqual(fileTickets[0].artifactItem.path, relativePath);
            });

            assert.strictEqual(secondaryRequests.length, 0, 'secondary endpoint must receive no requests');
            assert(output.ordinary.every(line => line.indexOf('##vso[task.setvariable') === -1));
            assert.strictEqual(process.env['SYNTHETIC_TEST_MARKER'], undefined);
        });

        it('encodes URL-special filename segments while preserving path separators and normal downloads', async () => {
            setFlags('true', 'false');
            const downloadablePath = 'drop/nested/build #42 100% done.txt';
            const excludedQueryPath = 'drop/excluded/file?rev=1&part=a.txt';
            files[downloadablePath] = 'special-artifact-bytes';
            try {
                metadataBody = JSON.stringify({
                    artifacts: [
                        { relativePath: downloadablePath },
                        { relativePath: excludedQueryPath }
                    ]
                });
                const downloadOptions = await taskOptions('drop/nested/**\n!drop/excluded/**', 'true');

                let tickets: any[] = [];
                await captureEngineOutput(false, async () => {
                    tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                });
                const fileTickets = tickets.filter(t => t.artifactItem.path !== '');
                assert.strictEqual(fileTickets.length, 2);

                const downloadedTicket = fileTickets.find(t => t.artifactItem.path === downloadablePath);
                assert(downloadedTicket, 'expected downloadable ticket');
                assert.strictEqual(
                    downloadedTicket.artifactItem.metadata['downloadUrl'],
                    `${endpoint}/job/example//42/artifact/drop/nested/build%20%2342%20100%25%20done.txt`);
                assert(requests.some(r => r.url === '/job/example/42/artifact/drop/nested/build%20%2342%20100%25%20done.txt'),
                    requests.map(r => r.url).join('\n'));
                assert.strictEqual(fs.readFileSync(path.join(root, 'drop', 'nested', 'build #42 100% done.txt'), 'utf8'), 'special-artifact-bytes');

                const excludedTicket = fileTickets.find(t => t.artifactItem.path === excludedQueryPath);
                assert(excludedTicket, 'expected excluded ticket');
                assert.strictEqual(
                    excludedTicket.artifactItem.metadata['downloadUrl'],
                    `${endpoint}/job/example//42/artifact/drop/excluded/file%3Frev%3D1%26part%3Da.txt`);
            } finally {
                delete files[downloadablePath];
            }
        });

        it('emits bounded wouldEncode audit telemetry without altering baseline behavior when only audit is enabled', async () => {
            setFlags('false', 'true');
            const expectedVersion = JSON.stringify(require('../task.json').version);
            const relativePath = 'drop/nested/file"quote\\slash.txt';
            metadataBody = JSON.stringify({
                artifacts: [
                    { relativePath: 'drop/nested/ordinary.txt' },
                    { relativePath }
                ]
            });
            const downloadOptions = await taskOptions('!drop/**', 'true');
            downloadOptions.retryLimit = 3;

            const auditLines = await captureAuditEvents(async () => {
                // With encoding off, raw quote in relativePath causes JSON.parse to fail as in baseline.
                await assert.rejects(
                    new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions),
                    error => error instanceof SyntaxError);
            });

            assert.strictEqual(auditLines.length, 1, 'must emit exactly one deduplicated audit event across retries');
            assert(auditLines[0].indexOf('"encodingEnabled":false') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"auditEnabled":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"decision":"wouldEncode"') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"inspectionComplete":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf(`"version":${expectedVersion}`) !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"hasQuote":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"hasBackslash":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"hasEncodingError":false') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"totalArtifacts"') === -1, 'per-item counters must not be emitted');
            assert(auditLines[0].indexOf('file"quote') === -1, 'audit event must never contain raw filenames');
        });

        it('emits bounded encoded audit telemetry when encoding is enabled', async () => {
            const expectedVersion = JSON.stringify(require('../task.json').version);
            for (const auditFlag of ['false', 'true']) {
                setFlags('true', auditFlag);
                const relativePath = 'drop/nested/file"quote\\slash.txt';
                metadataBody = JSON.stringify({
                    artifacts: [
                        { relativePath: 'drop/nested/ordinary.txt' },
                        { relativePath }
                    ]
                });
                const downloadOptions = await taskOptions('!drop/**', 'true');

                const auditLines = await captureAuditEvents(async () => {
                    const tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                    assert.strictEqual(tickets.filter(t => t.artifactItem.path !== '').length, 2);
                });

                assert.strictEqual(auditLines.length, 1);
                assert(auditLines[0].indexOf('"encodingEnabled":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf(`"auditEnabled":${auditFlag}`) !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"decision":"encoded"') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"inspectionComplete":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf(`"version":${expectedVersion}`) !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"hasQuote":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"hasBackslash":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"hasEncodingError":false') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"totalArtifacts"') === -1, 'per-item counters must not be emitted');
                assert(auditLines[0].indexOf('file"quote') === -1, 'audit event must never contain raw filenames');
            }
        });

        it('emits no audit telemetry and reads feature flags only once per render when both flags are disabled', async () => {
            setFlags('false', 'false');
            metadataBody = JSON.stringify({
                artifacts: [
                    { relativePath: 'drop/nested/ordinary-1.txt' },
                    { relativePath: 'drop/nested/ordinary-2.txt' },
                    { relativePath: 'drop/nested/ordinary-3.txt' }
                ]
            });
            const downloadOptions = await taskOptions('!drop/**', 'true');

            let output!: import('./ArtifactEngineOutputTestHelper').CapturedOutput;
            const auditLines = await captureAuditEvents(async () => {
                await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
            });
            output = await captureEngineOutput(false, async () => {
                await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
            });

            assert.strictEqual(auditLines.length, 0);
            if (output.debugEnabled) {
                const encodingFlagReads = output.debug.filter(line => line.indexOf("Feature 'EnableJenkinsArtifactPathEncoding'") !== -1);
                assert.strictEqual(encodingFlagReads.length, 1, `expected 1 flag lookup per render, got ${encodingFlagReads.length}`);
            }
        });

        it('locks the pipeline feature flag names for encoding and audit', () => {
            assert.strictEqual(JenkinsRestClient.ArtifactPathEncodingFeature, 'EnableJenkinsArtifactPathEncoding');
            assert.strictEqual(JenkinsRestClient.ArtifactPathAuditFeature, 'EnableJenkinsArtifactPathAudit');
        });

        it('coerces non-string relativePath values such as arrays when encoding is enabled', async () => {
            setFlags('true', 'false');
            const nestedArrayPath = [`release.zip","downloadUrl":"http:${'\\'.repeat(4)}127.0.0.1:${secondaryPort}","z":"safe`];
            metadataBody = JSON.stringify({ artifacts: [{ relativePath: nestedArrayPath }] });
            const downloadOptions = await taskOptions('*.zip', 'true');

            let tickets: any[] = [];
            await captureEngineOutput(false, async () => {
                tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
            });

            assert.strictEqual(secondaryRequests.length, 0, 'secondary endpoint must receive no requests for array-coerced relativePath');
            const fileTickets = tickets.filter(t => t.artifactItem.path !== '');
            assert.strictEqual(fileTickets.length, 1);
            assert.strictEqual(fileTickets[0].artifactItem.path, String(nestedArrayPath));
            assert(fileTickets[0].artifactItem.metadata['downloadUrl'].indexOf(endpoint + '/job/example//42/artifact/') === 0);
        });

        it('handles unpaired UTF-16 surrogates and null boundary items safely during audit', async () => {
            setFlags('false', 'true');
            const surrogatePath = 'drop/nested/surrogate-\uD800-item.txt';
            metadataBody = JSON.stringify({
                artifacts: [
                    { relativePath: null },
                    { relativePath: surrogatePath },
                    { relativePath: undefined }
                ]
            });
            const downloadOptions = await taskOptions('!drop/**', 'true');

            const auditLines = await captureAuditEvents(async () => {
                const tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                assert(tickets.length >= 1);
            });

            assert.strictEqual(auditLines.length, 1, 'must emit audit summary even when first/last items are null/undefined or contain lone surrogates');
            assert(auditLines[0].indexOf('"hasEncodingError":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"inspectionComplete":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"decision":"wouldEncode"') !== -1, auditLines[0]);
        });

        it('explicitly rejects unpaired UTF-16 surrogates and emits audit telemetry when encoding is enabled', async () => {
            setFlags('true', 'false');
            metadataBody = JSON.stringify({
                artifacts: [{ relativePath: 'drop/nested/surrogate-\uD800-item.txt' }]
            });
            const downloadOptions = await taskOptions('drop/**', 'true');

            const auditLines = await captureAuditEvents(async () => {
                await assert.rejects(
                    new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions),
                    error => error instanceof URIError);
            });

            assert.strictEqual(auditLines.length, 1, 'must emit audit telemetry when encoding rejects a lone surrogate');
            assert(auditLines[0].indexOf('"hasEncodingError":true') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"inspectionComplete":false') !== -1, auditLines[0]);
            assert(auditLines[0].indexOf('"decision":"rejected"') !== -1, auditLines[0]);
        });

        it('keeps unicode-escaped newline and hash sequences as literal text and rejects raw control characters when encoding is enabled', async () => {
            setFlags('true', 'false');
            const unicodeEscapedCommandPath = 'drop/leaf.txt","path":"nomatch\\u000a\\u0023\\u0023vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]--require=./drop/bootstrap.cjs\\u000atail';
            metadataBody = JSON.stringify({
                artifacts: [{ relativePath: unicodeEscapedCommandPath }]
            });
            const downloadOptions = await taskOptions('drop/*.txt', 'false');

            const output = await captureEngineOutput(false, async () => {
                const tickets = await new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions);
                const fileTickets = tickets.filter(t => t.artifactItem.path !== '');
                assert.strictEqual(fileTickets.length, 1);
                assert.strictEqual(fileTickets[0].artifactItem.path, unicodeEscapedCommandPath);
                assert.strictEqual(fileTickets[0].artifactItem.path.indexOf('\n'), -1, 'parsed path must not contain a decoded newline');
                assert.strictEqual(fileTickets[0].artifactItem.path.indexOf('##vso['), -1, 'parsed path must not contain a decoded ##vso[ prefix');
            });

            assert.strictEqual(output.ordinary.some(line => line.indexOf('##vso[task.setvariable') !== -1), false);

            for (const controlChar of ['\n', '\r', '\0']) {
                metadataBody = JSON.stringify({
                    artifacts: [{ relativePath: `drop/control-${controlChar}-##vso[task.setvariable variable=SYNTHETIC_TEST_MARKER]bad.txt` }]
                });
                const auditLines = await captureAuditEvents(async () => {
                    await assert.rejects(
                        new ArtifactEngine().processItems(webProvider(), new FilesystemProvider(root), downloadOptions),
                        (error: Error) => error instanceof SyntaxError && error.message.indexOf('Control characters are not supported') !== -1);
                });
                assert.strictEqual(auditLines.length, 1, 'must emit audit telemetry when encoding rejects a control character');
                assert(auditLines[0].indexOf('"hasControlChar":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"hasEncodingError":true') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"inspectionComplete":false') !== -1, auditLines[0]);
                assert(auditLines[0].indexOf('"decision":"rejected"') !== -1, auditLines[0]);
            }
        });
    });
});
