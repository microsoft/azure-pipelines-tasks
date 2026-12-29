import * as assert from 'assert';
import * as path from 'path';
import { spawnSync } from 'child_process';

describe('DownloadPackageV1 L0 Suite - Universal Download Diagnostics', function () {
    this.timeout(10000);

    function runScenario(overrides: object): void {
        const scenario = {
            version: '1.0.0',
            packageName: 'test-package',
            feedId: 'test-feed',
            projectId: 'test-project',
            downloadPath: path.join('custom directory', 'downloads'),
            filterPattern: '**',
            verbosity: '',
            exitCode: 0,
            ...overrides
        };
        const result = spawnSync(process.execPath,
            [path.join(__dirname, 'UniversalDownloadTestSetup.js'), JSON.stringify(scenario)],
            { encoding: 'utf8' });
        assert.ifError(result.error);
        assert.strictEqual(result.status, 0, result.stdout + result.stderr);
    }

    const marker = '##vso[task.setvariable variable=diagnosticSentinel;]unexpected';
    const versions = [
        `1.0.0\n${marker}\ntail`,
        `1.0.0\r\n${marker}\r\ntail`,
        `1.0.0\r${marker}\rtail`,
        `1.0.0${marker}`
    ];

    for (const [index, version] of versions.entries()) {
        for (const exitCode of [0, 1]) {
            it(`filters version diagnostic ${index} with tool exit ${exitCode}`, () => {
                runScenario({ version, exitCode });
            });
        }
    }

    for (const version of ['1.0.0', '*', '1.*', '1.2.*']) {
        it(`preserves download version ${version}`, () => runScenario({ version }));
    }

    it('preserves organization-scoped feeds', () => runScenario({ projectId: '' }));

    it('preserves custom filters and verbosity', () => {
        runScenario({ filterPattern: 'sub directory/**/*.txt', verbosity: 'Information' });
    });

    it('filters package and feed metadata without changing tool arguments', () => {
        runScenario({
            packageName: `package\n${marker}`,
            feedId: `feed\r\n${marker}`,
            projectId: `project\r${marker}`
        });
    });
});
