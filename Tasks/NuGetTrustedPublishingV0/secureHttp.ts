import * as http from "http";
import * as tl from "azure-pipelines-task-lib/task";
import { HttpClient } from "typed-rest-client/HttpClient";
import { IRequestOptions } from "typed-rest-client/Interfaces";

export interface HttpResponse {
    status: number;
    body: string;
}

const maxResponseBytes = 65536;

// Request options follow the repository's convention for outbound calls: the
// agent's proxy and certificate settings are applied, TLS verification stays
// on (ignoreSslError is never set), and redirects and retries are disabled so
// a bearer token is never re-sent to a different destination.
export function getRequestOptions(url: URL): IRequestOptions {
    return {
        socketTimeout: 30000,
        allowRetries: false,
        allowRedirects: false,
        proxy: tl.getHttpProxyConfiguration(url.toString()) || undefined,
        cert: tl.getHttpCertConfiguration() || undefined
    };
}

export async function postJson(url: URL, headers: Record<string, string>, body?: string): Promise<HttpResponse> {
    const client = new HttpClient("AzurePipelines-NuGetTrustedPublishingV0", undefined, getRequestOptions(url));
    const response = await client.post(url.toString(), body || "", headers);
    const responseBody = await readBodyWithLimit(response.message);
    return { status: response.message.statusCode || 0, body: responseBody };
}

// Reads the response body and stops as soon as it exceeds the size limit.
function readBodyWithLimit(message: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        message.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponseBytes) {
                message.destroy();
                reject(new Error(tl.loc("Error_ResponseTooLarge")));
                return;
            }
            chunks.push(chunk);
        });
        message.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        message.on("error", reject);
    });
}
