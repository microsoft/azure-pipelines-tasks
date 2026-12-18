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

function runSwap(options: {
    blockSource?: boolean; swapError?: Error; traceError?: boolean; sourceError?: Error; disableDiagnostics?: boolean;
    probeDelay?: string; sourceSlot?: string; targetSlot?: string; swapWithProduction?: boolean; holdPause?: boolean
} = {}) {
    const calls: string[] = [];
    const records: any[] = [];
    const failures: any[] = [];
    const historyResults: boolean[] = [];
    const timerDelays: number[] = [];
    let enterPause: () => void;
    let releasePause: () => void;
    const pauseEntered = new Promise<void>(resolve => { enterPause = resolve; });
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
        public async pingApplication() { calls.push('warmup:' + this.site.slot); }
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
        public async updateDeploymentStatus(success: boolean) {
            calls.push('history:' + this.kudu.slot);
            historyResults.push(success);
            return 'synthetic-deployment-id';
        }
    }
    const inputs = {
        Action: 'Swap Slots', ConnectedServiceName: 'synthetic-connection',
        WebAppName: 'synthetic-app', ResourceGroupName: 'synthetic-group',
        SourceSlot: options.sourceSlot || 'staging', TargetSlot: options.targetSlot || 'production'
    };
    const environment: { [key: string]: string } = options.disableDiagnostics ? {} :
        { AZURE_APPSERVICE_MANAGE_DIAGNOSTICS: 'true' };
    if (options.probeDelay !== undefined) {
        environment.AZURE_APPSERVICE_MANAGE_POST_ACTION_DELAY_SECONDS = options.probeDelay;
    }
    const mocks = {
        path,
        'azure-pipelines-task-lib/task': {
            setResourcePath() {}, getInput: (name: string) => inputs[name] || '',
            getBoolInput: (name: string) => name === 'SwapWithProduction' && options.swapWithProduction !== false,
            debug() {}, loc: (key: string) => key,
            TaskResult: { Failed: 1 }, setResult: (_result: any, error: any) => failures.push(error)
        },
        'azure-pipelines-tasks-azure-arm-rest/azure-arm-endpoint': {
            AzureRMEndpoint: class {
                public async getEndpoint() { calls.push('endpoint'); return { scheme: 'ServicePrincipal' }; }
            },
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
        process: { env: environment },
        setTimeout: (callback: () => void, delay: number) => {
            timerDelays.push(delay);
            calls.push('pause:' + delay);
            releasePause = () => { calls.push('pause:released'); callback(); };
            enterPause();
            if (!options.holdPause) { releasePause(); }
        },
        require: (name: string) => {
            assert(Object.prototype.hasOwnProperty.call(mocks, name), 'Unexpected task dependency: ' + name);
            return mocks[name];
        }
    }, { filename });
    return { task, calls, records, failures, historyResults, timerDelays, pauseEntered,
        releasePause: () => releasePause(), sourceEntered, releaseSource };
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
        const fixture = runSwap({ disableDiagnostics: true, probeDelay: 'invalid' });
        await fixture.task;
        assert.deepStrictEqual(fixture.records, []);
        assert.deepStrictEqual(fixture.failures, []);
        assert.deepStrictEqual(fixture.calls.slice(-3), ['history:staging', 'history:production', 'dispose']);
        assert.deepStrictEqual(fixture.timerDelays, []);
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

    it('runs the zero-delay same-slot control without a timer or swap', async () => {
        const fixture = runSwap({ probeDelay: '0', targetSlot: 'staging', swapWithProduction: false });
        await fixture.task;
        assert.deepStrictEqual(fixture.timerDelays, []);
        assert(!fixture.calls.some(call => call === 'swap' || call.indexOf('warmup:') === 0));
        assert.deepStrictEqual(fixture.historyResults, [false, false]);
        assert.strictEqual(fixture.failures.length, 1);
        assert.strictEqual(fixture.failures[0].message, 'SourceAndTargetSlotCannotBeSame');
        assert(fixture.records.some(row => row.phase === 'post-action-pause-0s' && row.state === 'returned'));
    });

    it('pauses inside the task after initial authentication and before either post-action client', async () => {
        const fixture = runSwap({ probeDelay: '180', targetSlot: 'staging', swapWithProduction: false, holdPause: true });
        await fixture.pauseEntered;
        assert.deepStrictEqual(fixture.timerDelays, [180000]);
        assert(fixture.calls.indexOf('kudu:initial') < fixture.calls.indexOf('pause:180000'));
        assert(!fixture.calls.includes('kudu:staging'));
        assert(!fixture.calls.includes('swap'));
        assert(!fixture.calls.includes('dispose'));
        fixture.releasePause();
        await fixture.task;
        assert.deepStrictEqual(fixture.calls.slice(-3), ['history:staging', 'history:staging', 'dispose']);
        assert.deepStrictEqual(fixture.historyResults, [false, false]);
        assert.strictEqual(fixture.failures[0].message, 'SourceAndTargetSlotCannotBeSame');
        assert(fixture.records.some(row => row.phase === 'post-action-pause-180s' && row.state === 'returned'));
    });

    for (const inputs of [
        { probeDelay: '60', targetSlot: 'staging', swapWithProduction: false },
        { probeDelay: '0', targetSlot: 'production', swapWithProduction: true },
        { probeDelay: '180', targetSlot: 'other-slot', swapWithProduction: false },
        { probeDelay: '0', sourceSlot: 'production', targetSlot: 'production', swapWithProduction: false }
    ]) {
        it('rejects unsafe timing-probe inputs before endpoint or mutation: ' + JSON.stringify(inputs), async () => {
            const fixture = runSwap(inputs);
            await fixture.task;
            assert.deepStrictEqual(fixture.calls, ['dispose']);
            assert.deepStrictEqual(fixture.timerDelays, []);
            assert.deepStrictEqual(fixture.historyResults, []);
            assert.strictEqual(fixture.failures.length, 1);
            assert(fixture.failures[0].message.indexOf('Timing probe requires') === 0);
        });
    }
});
