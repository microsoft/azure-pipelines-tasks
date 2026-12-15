import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const prefix = '[AppServiceManage.SwapDiagnostic] ';

function loadDiagnostics(log: (line: string) => void): any {
    const exports = {};
    const filename = path.join(__dirname, '..', 'operations', 'SwapDiagnostics.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, console: { log } }, { filename });
    return exports;
}

function runSwap(options: { blockSource?: boolean; swapError?: Error; traceError?: boolean; sourceError?: Error; disableDiagnostics?: boolean } = {}) {
    const calls: string[] = [];
    const records: any[] = [];
    const failures: any[] = [];
    let enterSource: () => void;
    let releaseSource: (value: any) => void;
    const sourceEntered = new Promise<void>(resolve => { enterSource = resolve; });
    const sourcePending = new Promise<any>(resolve => { releaseSource = resolve; });
    const log = (line: string) => {
        if (line.indexOf(prefix) === 0) {
            if (options.traceError) {
                throw new Error('Synthetic diagnostic writer failure');
            }
            records.push(JSON.parse(line.substring(prefix.length)));
        }
    };
    class Site {
        constructor(_endpoint: any, _group: string, _app: string, public slot: string) {}
        public getSlot() { return this.slot; }
        public async get() { return { kind: 'app' }; }
        public async swap() {
            calls.push('swap');
            if (options.swapError) {
                throw options.swapError;
            }
        }
    }
    class Utility {
        constructor(private site: Site) {}
        public async pingApplication() {}
        public getKuduService() {
            const slot = this.site.slot || 'initial';
            calls.push('kudu:' + slot);
            if (slot === 'staging') {
                enterSource();
                if (options.sourceError) {
                    return Promise.reject(options.sourceError);
                }
                if (options.blockSource) {
                    return sourcePending;
                }
            }
            return Promise.resolve({ slot });
        }
    }
    class History {
        constructor(private kudu: any) {}
        public async updateDeploymentStatus() {
            calls.push('history:' + this.kudu.slot);
            return 'synthetic-deployment-id';
        }
    }
    const inputs = {
        Action: 'Swap Slots', ConnectedServiceName: 'synthetic-connection',
        WebAppName: 'synthetic-app', ResourceGroupName: 'synthetic-group',
        SourceSlot: 'staging', TargetSlot: 'production'
    };
    const mocks = {
        path,
        'azure-pipelines-task-lib/task': {
            setResourcePath() {}, getInput: (name: string) => inputs[name] || '',
            getBoolInput: (name: string) => name === 'SwapWithProduction',
            debug() {}, loc: (key: string) => key,
            TaskResult: { Failed: 1 }, setResult: (_result: any, error: any) => failures.push(error)
        },
        'azure-pipelines-tasks-azure-arm-rest/azure-arm-endpoint': {
            AzureRMEndpoint: class { public async getEndpoint() { return { scheme: 'ServicePrincipal' }; } },
            dispose: () => calls.push('dispose')
        },
        'azure-pipelines-tasks-azure-arm-rest/constants': {
            AzureRmEndpointAuthenticationScheme: { PublishProfile: 'publishprofile' }
        },
        'azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service': { AzureAppService: Site },
        'azure-pipelines-tasks-azure-arm-rest/azureAppServiceUtility': { AzureAppServiceUtility: Utility },
        'azure-pipelines-tasks-azure-arm-rest/azure-arm-appinsights': {},
        'azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service-kudu': {},
        './operations/AzureAppServiceUtils': {},
        './operations/KuduServiceUtils': { KuduServiceUtils: History },
        './operations/AzureResourceFilterUtils': {},
        './operations/ContinuousMonitoringUtils': {},
        './operations/SwapDiagnostics': loadDiagnostics(log),
        'azure-pipelines-tasks-utility-common/publishProfileUtility': {}
    };
    const filename = path.join(__dirname, '..', 'azureappservicemanage.js');
    const task = vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        exports: {}, __dirname: path.dirname(filename), console: { log },
        process: { env: options.disableDiagnostics ? {} : { AZURE_APPSERVICE_MANAGE_DIAGNOSTICS: 'true' } },
        require: (name: string) => {
            assert(Object.prototype.hasOwnProperty.call(mocks, name), 'Unexpected task dependency: ' + name);
            return mocks[name];
        }
    }, { filename });
    return { task, calls, records, failures, sourceEntered, releaseSource };
}

describe('Swap diagnostic markers', () => {
    it('returns the original promise without output when disabled', async () => {
        const records: string[] = [];
        const { SwapDiagnostics } = loadDiagnostics(line => records.push(line));
        const diagnostics = new SwapDiagnostics(false);
        const value = {};
        const pending = Promise.resolve(value);
        assert.strictEqual(diagnostics.measure('swap', () => pending), pending);
        diagnostics.mark('dispose', 'start');
        assert.strictEqual(await pending, value);
        assert.deepStrictEqual(records, []);
        const fixture = runSwap({ disableDiagnostics: true });
        await fixture.task;
        assert.deepStrictEqual(fixture.records, []);
        assert.deepStrictEqual(fixture.failures, []);
        assert.deepStrictEqual(fixture.calls.slice(-3), ['history:staging', 'history:production', 'dispose']);
    });

    it('preserves thrown and rejected errors without logging their messages or response data', async () => {
        const output: string[] = [];
        const { SwapDiagnostics } = loadDiagnostics(line => output.push(line));
        const diagnostics = new SwapDiagnostics(true);
        const error = Object.assign(new Error('synthetic-private-detail'), {
            code: 'ETIMEDOUT', response: { body: 'synthetic-response-detail' }
        });
        assert.throws(() => diagnostics.measure('endpoint', () => { throw error; }), value => value === error);
        await assert.rejects(diagnostics.measure('swap', () => Promise.reject(error)), value => value === error);
        const rejected = output.map(line => JSON.parse(line.substring(prefix.length))).filter(row => row.state === 'rejected');
        assert.strictEqual(rejected.length, 2);
        assert(rejected.every(row => row.errorType === 'Error' && row.errorCode === 'ETIMEDOUT'));
        assert(!output.join('').includes(error.message));
        assert(!output.join('').includes(error.response.body));
    });

    it('localizes a pending post-swap await without completing or disposing early', async () => {
        const fixture = runSwap({ blockSource: true });
        await fixture.sourceEntered;
        assert(fixture.calls.includes('swap'));
        assert(!fixture.calls.includes('dispose'));
        assert(!fixture.calls.includes('kudu:production'));
        assert(fixture.records.some(row => row.phase === 'post-swap-source-kudu' && row.state === 'start'));
        assert(!fixture.records.some(row => row.phase === 'post-swap-source-kudu' && row.state === 'returned'));
        fixture.releaseSource({ slot: 'staging' });
        await fixture.task;
        assert.deepStrictEqual(fixture.calls.slice(-3), ['history:staging', 'history:production', 'dispose']);
        assert.deepStrictEqual(fixture.failures, []);
        const returned = fixture.records.find(row => row.phase === 'post-swap-source-kudu' && row.state === 'returned');
        assert(returned.durationMs >= 0);
        assert.strictEqual(returned.node, process.version);
        assert.strictEqual(fixture.records[fixture.records.length - 1].phase, 'task-body');
        assert.strictEqual(fixture.records[fixture.records.length - 1].state, 'reached-end');
    });

    for (const swapError of [undefined, new Error('Synthetic primary swap failure')]) {
        it(`preserves ${swapError ? 'the primary failure' : 'success'} when optional work and tracing fail`, async () => {
            const fixture = runSwap({
                swapError, sourceError: new Error('Synthetic optional history setup failure'), traceError: true
            });
            await fixture.task;
            assert(fixture.calls.includes('dispose'));
            assert.deepStrictEqual(fixture.failures, swapError ? [swapError] : []);
        });
    }
});
