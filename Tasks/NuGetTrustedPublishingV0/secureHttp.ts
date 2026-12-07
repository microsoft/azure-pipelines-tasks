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
    const responseBody = await response.readBody();
    if (Buffer.byteLength(responseBody, "utf8") > maxResponseBytes) {
        throw new Error(tl.loc("Error_ResponseTooLarge"));
    }
    return { status: response.message.statusCode || 0, body: responseBody };
}
