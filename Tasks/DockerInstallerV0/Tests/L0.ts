import fs = require('fs');
import assert = require('assert');
import path = require('path');
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import { selectLatestStableVersion } from '../src/version';

describe('DockerInstallerV0 Suite', function () {
    this.timeout(60000);

    const task: { inputs: { name: string; options?: { [value: string]: string } }[] } =
        JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'task.json'), 'utf8'));
    const allowedReleaseTypes = Object.keys(task.inputs.find(input => input.name === 'releaseType').options);

    it('Runs successfully with default inputs', async () => {
        const tp = path.join(__dirname, 'L0InstallDockerDefault.js');
        if (fs.existsSync(tp)) {
            const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
            await tr.runAsync();

            assert(tr.succeeded, 'task should have succeeded');
        }
    });

    it('Fails when docker download fails', async () => {
        const tp = path.join(__dirname, 'L0InstallDockerFail.js');
        if (fs.existsSync(tp)) {
            const tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
            await tr.runAsync();

            assert(tr.failed, 'task should have failed');
        }
    });

    async function runReleaseType(
        releaseType: string,
        cached: boolean,
        platform: string = 'Linux',
        featureValue?: string,
        failure?: 'download' | 'verify' | 'telemetry' | 'index',
        latest?: { listing: string; architecture?: string }
    ): Promise<ttm.MockTestRunner> {
        const previousTestCase = process.env['DOCKER_INSTALLER_TEST_CASE'];
        process.env['DOCKER_INSTALLER_TEST_CASE'] = JSON.stringify({ releaseType, cached, platform, featureValue, failure, latest });
        try {
            const tr = new ttm.MockTestRunner(path.join(__dirname, 'L0ReleaseType.js'));
            await tr.runAsync();
            return tr;
        } finally {
            if (previousTestCase === undefined) {
                delete process.env['DOCKER_INSTALLER_TEST_CASE'];
            } else {
                process.env['DOCKER_INSTALLER_TEST_CASE'] = previousTestCase;
            }
        }
    }

    function assertTelemetry(
        tr: ttm.MockTestRunner,
        platform: string,
        decision: 'accepted' | 'rejected',
        reason: 'none' | 'invalidReleaseType' | 'nightlyUnsupported'
    ): void {
        const events = tr.stdout.split(/\r?\n/)
            .filter(line => line.startsWith('##vso[telemetry.publish '))
            .map(line => {
                assert(line.includes('area=TaskHub;feature=DockerInstallerV0ReleaseTypeValidation;'), line);
                return JSON.parse(line.substring(line.indexOf(']') + 1));
            });
        assert.deepStrictEqual(events, [
            { schemaVersion: 1, validationEnabled: true, platform, event: 'validation', decision, reason }
        ]);
    }

    function assertNoTelemetry(tr: ttm.MockTestRunner): void {
        assert(!tr.stdOutContained('##vso[telemetry.publish '), tr.stdout);
    }

    function assertNoInstallOperations(tr: ttm.MockTestRunner): void {
        for (const operation of ['findLocalTool:', 'downloadTool:', 'cacheFile:', 'chmodSync:', 'prependPath:']) {
            assert(!tr.stdOutContained(operation), tr.stdout);
        }
        assert.strictEqual(tr.invokedToolCount, 0, tr.stdout);
    }

    function assertInstallOperations(tr: ttm.MockTestRunner, releaseType: string, cached: boolean): void {
        assert(tr.succeeded, tr.stdout + tr.stderr);
        assert(tr.stdOutContained(`findLocalTool: docker-${releaseType}, 28.5.2`), tr.stdout);
        assert.strictEqual(tr.stdOutContained('downloadTool:'), !cached, tr.stdout);
        assert.strictEqual(tr.stdOutContained('cacheFile:'), !cached, tr.stdout);
        if (!cached) {
            assert(tr.stdOutContained(`/static/${releaseType}/`), tr.stdout);
            assert(tr.stdOutContained(`cacheFile: docker-${releaseType}, 28.5.2`), tr.stdout);
        }
        assert(tr.stdOutContained('chmodSync:'), tr.stdout);
        assert(tr.stdOutContained('prependPath:'), tr.stdout);
        assert.strictEqual(tr.invokedToolCount, 1, tr.stdout);
    }

    for (const platform of ['Linux', 'Darwin', 'Windows_NT']) {
        for (const releaseType of allowedReleaseTypes) {
            for (const cached of [true, false]) {
                const shouldReject = platform === 'Windows_NT' && releaseType === 'nightly';
                it(`${shouldReject ? 'Rejects' : 'Installs'} ${releaseType} on ${platform} with a cache ${cached ? 'hit' : 'miss'}`, async () => {
                    const tr = await runReleaseType(releaseType, cached, platform, 'true');

                    if (shouldReject) {
                        assert(tr.failed, tr.stdout + tr.stderr);
                        assert(tr.stdOutContained('NightlyNotSupportedOnWindows'), tr.stdout);
                        assertNoInstallOperations(tr);
                        assertTelemetry(tr, platform, 'rejected', 'nightlyUnsupported');
                    } else {
                        assertInstallOperations(tr, releaseType, cached);
                        assertTelemetry(tr, platform, 'accepted', 'none');
                    }
                });
            }
        }
    }

    for (const releaseType of [
        '../../../repo-tools',
        '..\\..\\..\\repo-tools',
        '../..\\../repo-tools',
        'stable/../../repo-tools',
        'stable\\..\\..\\repo-tools',
        'stable/extra',
        '/repo-tools',
        'C:\\repo-tools',
        'unknown',
        'Stable',
        'stable ',
        '$(releaseType)'
    ]) {
        it(`Rejects invalid release type ${JSON.stringify(releaseType)} before using the cache`, async () => {
            const tr = await runReleaseType(releaseType, true, 'Linux', 'true');

            assert(tr.failed, tr.stdout + tr.stderr);
            assert(tr.stdOutContained('InvalidReleaseType'), tr.stdout);
            assert(tr.stdOutContained(allowedReleaseTypes.join(', ')), tr.stdout);
            assertNoInstallOperations(tr);
            assertTelemetry(tr, 'Linux', 'rejected', 'invalidReleaseType');
        });
    }

    for (const featureValue of ['true', 'True', 'TRUE', 'tRuE']) {
        for (const testCase of [
            { releaseType: '../../../repo-tools', platform: 'Linux', error: 'InvalidReleaseType' },
            { releaseType: 'nightly', platform: 'Windows_NT', error: 'NightlyNotSupportedOnWindows' }
        ]) {
            for (const cached of [true, false]) {
                it(`Enables validation for ${testCase.releaseType} with flag ${JSON.stringify(featureValue)} and a cache ${cached ? 'hit' : 'miss'}`, async () => {
                    const tr = await runReleaseType(testCase.releaseType, cached, testCase.platform, featureValue);

                    assert(tr.failed, tr.stdout + tr.stderr);
                    assert(tr.stdOutContained(testCase.error), tr.stdout);
                    assertNoInstallOperations(tr);
                    assertTelemetry(tr, testCase.platform, 'rejected',
                        testCase.error === 'InvalidReleaseType' ? 'invalidReleaseType' : 'nightlyUnsupported');
                });
            }
        }
    }

    for (const featureValue of [undefined, '', 'false', 'False', 'FALSE', 'fAlSe', '0', ' false ', ' true ']) {
        for (const testCase of [
            { releaseType: 'stable', platform: 'Linux' },
            { releaseType: '../../../repo-tools', platform: 'Linux' },
            { releaseType: 'Stable', platform: 'Linux' },
            { releaseType: 'nightly', platform: 'Windows_NT' }
        ]) {
            for (const cached of [true, false]) {
                it(`Keeps legacy ${testCase.releaseType} on ${testCase.platform} with flag ${JSON.stringify(featureValue)} and a cache ${cached ? 'hit' : 'miss'}`, async () => {
                    const tr = await runReleaseType(testCase.releaseType, cached, testCase.platform, featureValue);

                    assertInstallOperations(tr, testCase.releaseType, cached);
                    assertNoTelemetry(tr);
                });
            }
        }
    }

    for (const featureValue of ['true', 'false']) {
        for (const failure of ['download', 'verify'] as const) {
            it(`Preserves ${failure} failure with validation ${featureValue}`, async () => {
                const tr = await runReleaseType('stable', false, 'Linux', featureValue, failure);
                assert(tr.failed, tr.stdout + tr.stderr);
                assert(tr.stdOutContained(failure === 'download' ? 'DockerDownloadFailed' : 'return code: 1'), tr.stdout);
                if (featureValue === 'true') {
                    assertTelemetry(tr, 'Linux', 'accepted', 'none');
                } else {
                    assertNoTelemetry(tr);
                }
            });
        }
    }

    it('Does not attempt telemetry publishing when validation is disabled', async () => {
        const tr = await runReleaseType('stable', true, 'Linux', 'false', 'telemetry');
        assertInstallOperations(tr, 'stable', true);
        assertNoTelemetry(tr);
        assert(!tr.stdOutContained('Unable to publish DockerInstallerV0 release-type validation telemetry.'), tr.stdout);
    });

    it('Does not fail a successful installation when telemetry publishing throws', async () => {
        const tr = await runReleaseType('stable', true, 'Linux', 'true', 'telemetry');
        assertInstallOperations(tr, 'stable', true);
        assert(tr.stdOutContained('Unable to publish DockerInstallerV0 release-type validation telemetry.'), tr.stdout);
        assert(!tr.stdOutContained('##vso[telemetry.publish '), tr.stdout);
    });

    it('Preserves a validation failure when telemetry publishing throws', async () => {
        const tr = await runReleaseType('private-input-not-for-telemetry', true, 'Linux', 'true', 'telemetry');
        assert(tr.failed, tr.stdout + tr.stderr);
        assert(tr.stdOutContained('InvalidReleaseType'), tr.stdout);
        assertNoInstallOperations(tr);
        assert(tr.stdOutContained('Unable to publish DockerInstallerV0 release-type validation telemetry.'), tr.stdout);
        assert(!tr.stdOutContained('##vso[telemetry.publish '), tr.stdout);
    });
    const listing = [
        '<a href="docker-29.9.99.tgz">docker-29.9.99.tgz</a>',
        "<a href='docker-29.10.1.tgz'>docker-29.10.1.tgz</a>",
        '<a href="docker-29.10.0.tgz">docker-29.10.0.tgz</a>',
        '<a href="docker-29.10.1.tgz">duplicate</a>',
        '<a href="docker-100.0.0-rc.1.tgz">prerelease</a>',
        '<a href="docker-100.0.0.tgz.sha256">checksum</a>',
        '<a href="../docker-100.0.0.tgz">parent link</a>',
        '<a href="https://example.invalid/docker-100.0.0.tgz">external link</a>',
        '<a href="docker-100.0.0.zip">other platform</a>',
        '<a href="docker-9007199254740992.0.0.tgz">invalid version</a>',
        '<a href="docker-099.0.0.tgz">noncanonical version</a>',
        '<a href="other">docker-200.0.0.tgz</a>'
    ].join('\n');

    it('Selects the latest stable archive numerically, independent of order', () => {
        assert.strictEqual(selectLatestStableVersion(listing, '.tgz'), '29.10.1');
        assert.strictEqual(selectLatestStableVersion(listing.split('\n').reverse().join('\n'), '.tgz'), '29.10.1');
        assert.strictEqual(selectLatestStableVersion(listing, '.zip'), '100.0.0');
        assert.strictEqual(selectLatestStableVersion('<a href="docker-30.0.0.tgz">30</a>\n' + listing, '.tgz'), '30.0.0');
        assert.strictEqual(selectLatestStableVersion('<a href="docker-29.10.100.tgz">patch</a>\n' + listing, '.tgz'), '29.10.100');
    });

    for (const invalid of ['', '<html>Service unavailable</html>', '<a href="docker-99.0.0-rc.1.tgz">rc</a>', '<a href="docker-99.0.0.tgz.sha256">sha</a>']) {
        it('Returns no stable version for an invalid or empty listing: ' + JSON.stringify(invalid), () => {
            assert.strictEqual(selectLatestStableVersion(invalid, '.tgz'), undefined);
        });
    }

    for (const {platform, architecture, directory, extension} of [
        {platform:'Linux', architecture:'x64', directory:'linux/static/stable/x86_64/', extension:'.tgz'},
        {platform:'Linux', architecture:'arm', directory:'linux/static/stable/armhf/', extension:'.tgz'},
        {platform:'Linux', architecture:'arm64', directory:'linux/static/stable/aarch64/', extension:'.tgz'},
        {platform:'Darwin', architecture:'x64', directory:'mac/static/stable/x86_64/', extension:'.tgz'},
        {platform:'Windows_NT', architecture:'x64', directory:'win/static/stable/x86_64/', extension:'.zip'}
    ]) {
        for (const cached of [true, false]) {
            it('Resolves latest before a cache ' + (cached ? 'hit' : 'miss') + ' on ' + platform + '/' + architecture, async () => {
                const html = '<a href="docker-29.101.0' + extension + '">archive</a>';
                const tr = await runReleaseType('stable', cached, platform, 'true', undefined, {listing:html, architecture});
                assert(tr.succeeded, tr.stdout + tr.stderr);
                const index = 'downloadIndex: https://download.docker.com/' + directory;
                const cache = 'findLocalTool: docker-stable, 29.101.0';
                assert(tr.stdOutContained(index), tr.stdout);
                assert(tr.stdOutContained(cache), tr.stdout);
                assert(tr.stdout.indexOf(index) < tr.stdout.indexOf(cache), tr.stdout);
                assert(tr.stdOutContained('ResolvedDockerVersion'), tr.stdout);
                assert(tr.stdOutContained('removeIndex:'), tr.stdout);
                assert.strictEqual(tr.stdOutContained('downloadTool:'), !cached, tr.stdout);
                if (!cached) {
                    assert(tr.stdOutContained('downloadTool: https://download.docker.com/' + directory + 'docker-29.101.0' + extension), tr.stdout);
                    assert(tr.stdOutContained('cacheFile: docker-stable, 29.101.0'), tr.stdout);
                }
            });
        }
    }

    for (const releaseType of ['edge', 'test', 'nightly', '../invalid']) {
        it('Rejects latest with ' + releaseType + ' before network or cache even with legacy validation disabled', async () => {
            const tr = await runReleaseType(releaseType, true, 'Linux', 'false', undefined, {listing});
            assert(tr.failed, tr.stdout + tr.stderr);
            assert(tr.stdOutContained('LatestRequiresStable'), tr.stdout);
            assert(!tr.stdOutContained('downloadIndex:'), tr.stdout);
            assertNoInstallOperations(tr);
        });
    }

    it('Fails closed when the stable index cannot be downloaded', async () => {
        const tr = await runReleaseType('stable', true, 'Linux', 'true', 'index', {listing});
        assert(tr.failed, tr.stdout + tr.stderr);
        assert(tr.stdOutContained('ResolveDockerVersionFailed'), tr.stdout);
        assertNoInstallOperations(tr);
    });

    it('Fails closed and removes the index when no stable archive exists', async () => {
        const tr = await runReleaseType('stable', true, 'Linux', 'true', undefined, {listing:''});
        assert(tr.failed, tr.stdout + tr.stderr);
        assert(tr.stdOutContained('NoStableDockerVersion'), tr.stdout);
        assert(tr.stdOutContained('removeIndex:'), tr.stdout);
        assertNoInstallOperations(tr);
    });

    it('Does not query the download index for an explicit version', async () => {
        const tr = await runReleaseType('stable', true, 'Linux', 'true');
        assertInstallOperations(tr, 'stable', true);
        assert(!tr.stdOutContained('downloadIndex:'), tr.stdout);
    });

});
