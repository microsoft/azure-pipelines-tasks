import * as https from "https";

export interface HttpResponse {
    status: number;
    body: string;
}

export function postJson(url: URL, headers: Record<string, string>, body?: string): Promise<HttpResponse> {
    return new Promise((resolve, reject) => {
        const request = https.request(url, { method: "POST", headers, rejectUnauthorized: true }, response => {
            let responseBody = "";
            let size = 0;
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
                size += Buffer.byteLength(chunk, "utf8");
                if (size > 65536) {
                    response.destroy();
                    reject(new Error("Response too large"));
                    return;
                }
                responseBody += chunk;
            });
            response.on("error", reject);
            response.on("end", () => resolve({ status: response.statusCode || 0, body: responseBody }));
        });
        request.setTimeout(30000, () => request.destroy(new Error("Request timed out")));
        request.on("error", reject);
        request.end(body);
    });
}
