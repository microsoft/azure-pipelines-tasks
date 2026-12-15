// Temporary opt-in markers distinguish pending awaits from reaching the end of the task body.
export class SwapDiagnostics {
    private origin: [number, number];

    constructor(private enabled: boolean) {
        if (enabled) {
            try {
                this.origin = process.hrtime();
            } catch (_) {}
        }
    }

    public mark(phase: string, state: 'start' | 'returned' | 'rejected' | 'reached-end', started?: [number, number], error?: any): void {
        if (!this.enabled) {
            return;
        }

        try {
            const elapsed = this.origin && process.hrtime(this.origin);
            const duration = started && process.hrtime(started);
            const errorTypes = ['Error', 'TypeError', 'RangeError', 'RestError', 'AuthenticationRequiredError'];
            const errorCodes = ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_CANCELED'];
            console.log('[AppServiceManage.SwapDiagnostic] ' + JSON.stringify({
                schema: 1,
                phase,
                state,
                at: new Date().toISOString(),
                elapsedMs: elapsed && elapsed[0] * 1000 + elapsed[1] / 1000000,
                durationMs: duration && duration[0] * 1000 + duration[1] / 1000000,
                node: process.version,
                platform: process.platform,
                arch: process.arch,
                pid: process.pid,
                errorType: error ? (errorTypes.indexOf(error.name) !== -1 ? error.name : 'Other') : undefined,
                errorCode: error && errorCodes.indexOf(error.code) !== -1 ? error.code : undefined
            }));
        } catch (_) {}
    }

    public measure<T>(phase: string, operation: () => Promise<T>): Promise<T> {
        if (!this.enabled) {
            return operation();
        }

        let started: [number, number];
        try {
            started = process.hrtime();
        } catch (_) {}
        this.mark(phase, 'start');

        try {
            return operation().then(value => {
                this.mark(phase, 'returned', started);
                return value;
            }, error => {
                this.mark(phase, 'rejected', started, error);
                throw error;
            });
        } catch (error) {
            this.mark(phase, 'rejected', started, error);
            throw error;
        }
    }
}
