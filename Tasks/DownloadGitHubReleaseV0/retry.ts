import * as tl from 'azure-pipelines-task-lib/task';
import { HttpClientResponse } from 'typed-rest-client/HttpClient';

export async function readReleaseBody(response: HttpClientResponse): Promise<string> {
    const body = await response.readBody();
    const statusCode = response.message.statusCode;
    if (statusCode >= 400) {
        const error = new Error("GitHub release request failed with HTTP " + statusCode);
        Object.assign(error, { statusCode });
        throw error;
    }
    return body;
}

export function isRetryable(error: any): boolean {
    if (error && error.nonRetryable === true) {
        return false;
    }
    const status = error && error.statusCode;
    // GitHub also uses 403 for rate limits. Keep it retryable, along with
    // request timeouts, throttling, server errors and transport failures.
    return !(status >= 400 && status < 500 && status !== 403 && status !== 408 && status !== 429);
}

export async function executeWithRetries(operationName: string, operation: () => Promise<any>, retryCount: number): Promise<any> {
    for (;;) {
        try {
            return await operation();
        } catch (error) {
            if (retryCount <= 0 || !isRetryable(error)) {
                tl.error(tl.loc("OperationFailed", operationName, error));
                throw error;
            }
            console.log(tl.loc('RetryingOperation', operationName, retryCount));
            retryCount--;
            await new Promise(resolve => setTimeout(resolve, 4 * 1000));
        }
    }
}
