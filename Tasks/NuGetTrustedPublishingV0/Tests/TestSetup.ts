import * as assert from "assert";
import * as path from "path";
import * as tmrm from "azure-pipelines-task-lib/mock-run";

const scenario = process.env["TRUSTED_PUBLISHING_TEST_CASE"] || "success";
const runner = new tmrm.TaskMockRunner(path.join(__dirname, "..", "main.js"));
runner.setInput("user", "contoso-bot");
runner.setInput("audience", scenario === "invalidAudience" ? "https://unapproved.example" : "c0ffee9b-cf8b-45bb-93b5-4d396cebdef3");
runner.setInput("tokenServiceUrl", scenario === "invalidUrl" ? "https://www.nuget.org:444/api/v2/token" : "https://www.nuget.org/api/v2/token");

process.env["SYSTEM_COLLECTIONURI"] = "https://dev.azure.com/organization/";
// The task must ignore the system connection URL; the request must still go to System.CollectionUri.
process.env["ENDPOINT_URL_SYSTEMVSSCONNECTION"] = "https://attacker.example/";
process.env["ENDPOINT_AUTH_SYSTEMVSSCONNECTION"] = JSON.stringify({ scheme: "OAuth", parameters: { AccessToken: "job-token" } });
process.env["ENDPOINT_AUTH_PARAMETER_SYSTEMVSSCONNECTION_ACCESSTOKEN"] = "job-token";
process.env["SYSTEM_TEAMPROJECTID"] = "project-id";
process.env["SYSTEM_HOSTTYPE"] = "build";
process.env["SYSTEM_PLANID"] = "plan-id";
process.env["SYSTEM_JOBID"] = "job-id";

const mockTask = require("azure-pipelines-task-lib/mock-task");
const originalSetSecret = mockTask.setSecret;
const originalSetVariable = mockTask.setVariable;
const registeredSecrets: string[] = [];
mockTask.setSecret = (value: string) => {
    registeredSecrets.push(value);
    originalSetSecret(value);
};
mockTask.setVariable = (name: string, value: string, secret: boolean, output: boolean) => {
    assert.strictEqual(name, "apiKey");
    assert.strictEqual(value, "nuget-api-key");
    assert.strictEqual(secret, true);
    assert.strictEqual(output, true);
    assert.ok(registeredSecrets.includes(value), "API key must be masked before output");
    console.log("SECRET_OUTPUT_VERIFIED");
    originalSetVariable(name, value, secret, output);
};

runner.registerMock("azure-pipelines-tasks-artifacts-common/telemetry", {
    emitTelemetry: (area: string, feature: string, properties: any) => {
        console.log(`TELEMETRY ${area} ${feature} ${JSON.stringify(properties)}`);
    }
});

let requestCount = 0;
runner.registerMock("./secureHttp", {
    postJson: async (url: URL, headers: Record<string, string>, body?: string) => {
        requestCount++;
        if (requestCount === 1) {
            assert.strictEqual(url.origin, "https://dev.azure.com");
            assert.strictEqual(url.pathname, "/organization/project-id/_apis/distributedtask/hubs/build/plans/plan-id/jobs/job-id/app/c0ffee9b-cf8b-45bb-93b5-4d396cebdef3/accesstoken");
            assert.strictEqual(url.search, "?api-version=7.2-preview.1");
            assert.strictEqual(headers.Authorization, "Bearer job-token");
            assert.ok(registeredSecrets.includes("job-token"));
            console.log("TOKEN_REQUEST_VERIFIED");
            if (scenario === "oidcRedirect") {
                return { status: 302, body: "" };
            }
            if (scenario === "missingAttributedToken") {
                return { status: 200, body: JSON.stringify({ oidcToken: "attributed-token" }) };
            }
            return { status: 200, body: JSON.stringify({ accessToken: "attributed-token" }) };
        }
        assert.strictEqual(requestCount, 2);
        assert.strictEqual(url.toString(), "https://www.nuget.org/api/v2/token");
        assert.strictEqual(headers.Authorization, "Bearer attributed-token");
        assert.deepStrictEqual(JSON.parse(body!), { username: "contoso-bot", tokenType: "ApiKey" });
        assert.ok(registeredSecrets.includes("attributed-token"), "attributed token must be masked before exchange");
        console.log("EXCHANGE_REQUEST_VERIFIED");
        if (scenario === "exchangeRedirect") {
            return { status: 307, body: "" };
        }
        if (scenario === "exchangeFailure") {
            return { status: 400, body: "##vso[task.setvariable variable=injected]unsafe-response" };
        }
        if (scenario === "missingApiKey") {
            return { status: 200, body: "{}" };
        }
        return { status: 200, body: JSON.stringify({ apiKey: "nuget-api-key" }) };
    }
});

runner.run();
