/// <reference types="mocha" />

import * as assert from "assert";
import * as https from "https";
import * as path from "path";
import { EventEmitter } from "events";
import * as ttm from "azure-pipelines-task-lib/mock-test";
import { postJson } from "../secureHttp";
import { validateTokenService } from "../endpointValidation";

describe("NuGet trusted publishing endpoint security", function () {
    const audience = "c0ffee3b-811e-410f-b52d-08ceefd7fd35";
    const endpoint = "https://www.nuget.org/api/v2/token";

    it("accepts only the production endpoint and audience", function () {
        validateTokenService(endpoint, audience);
        validateTokenService("https://www.nuget.org:443/api/v2/token", audience);
    });

    it("accepts the DEV endpoint and audience", function () {
        validateTokenService("https://dev.nugettest.org/api/v2/token", audience);
        validateTokenService("https://dev.nugettest.org:443/api/v2/token", audience);
    });

    it("accepts the INT endpoint and audience", function () {
        validateTokenService("https://int.nugettest.org/api/v2/token", audience);
        validateTokenService("https://int.nugettest.org:443/api/v2/token", audience);
    });

    it("rejects unapproved endpoint and audience combinations", function () {
        const urls = [
            "http://www.nuget.org/api/v2/token",
            "https://www.nuget.org:444/api/v2/token",
            "https://www.nuget.org/api/v2/other",
            "https://www.nuget.org/api/v2/token?",
            "https://www.nuget.org/api/v2/token#",
            "https://user@www.nuget.org/api/v2/token",
            "https://www.nuget.org.evil.example/api/v2/token",
            "https://www.nuget.org/other/../api/v2/token"
        ];
        for (const url of urls) {
            assert.throws(() => validateTokenService(url, audience));
        }
        assert.throws(() => validateTokenService(endpoint, "https://dev.nuget.org"));
    });

    it("rejects DEV look-alikes", function () {
        const urls = [
            "http://dev.nugettest.org/api/v2/token",
            "https://dev.nugettest.org:444/api/v2/token",
            "https://dev.nugettest.org/api/v2/other",
            "https://dev.nugettest.org/api/v2/token?",
            "https://dev.nugettest.org/api/v2/token#",
            "https://user@dev.nugettest.org/api/v2/token",
            "https://dev.nugettest.org.evil.example/api/v2/token"
        ];
        for (const url of urls) {
            assert.throws(() => validateTokenService(url, audience));
        }
        assert.throws(() => validateTokenService("https://dev.nugettest.org/api/v2/token", "https://dev.nugettest.org"));
    });

    it("verifies TLS and does not follow redirects", async function () {
        const originalRequest = https.request;
        let calls = 0;
        let verifyTls: boolean | undefined;
        Object.defineProperty(https, "request", {
            configurable: true,
            value: (_url: URL, options: https.RequestOptions, callback: (response: any) => void) => {
                calls++;
                verifyTls = options.rejectUnauthorized;
                const request = new EventEmitter() as EventEmitter & { setTimeout: () => void; end: () => void };
                request.setTimeout = () => {};
                request.end = () => {
                    const response = new EventEmitter() as EventEmitter & { statusCode: number; setEncoding: () => void };
                    response.statusCode = 302;
                    response.setEncoding = () => {};
                    callback(response);
                    response.emit("end");
                };
                return request;
            }
        });
        try {
            const response = await postJson(new URL(endpoint), { Authorization: "Bearer test" });
            assert.strictEqual(response.status, 302);
            assert.strictEqual(verifyTls, true);
            assert.strictEqual(calls, 1);
        } finally {
            Object.defineProperty(https, "request", { configurable: true, writable: true, value: originalRequest });
        }
    });
});

describe("NuGet trusted publishing task", function () {
    this.timeout(10000);
    const testPath = path.join(__dirname, "TestSetup.js");
    const variable = "TRUSTED_PUBLISHING_TEST_CASE";

    async function runCase(scenario: string): Promise<ttm.MockTestRunner> {
        process.env[variable] = scenario;
        try {
            const runner = new ttm.MockTestRunner(testPath);
            await runner.runAsync();
            return runner;
        } finally {
            delete process.env[variable];
        }
    }

    it("requests and exchanges the token and sets a secret output", async function () {
        const runner = await runCase("success");
        assert.ok(runner.succeeded, runner.stdout);
        assert.ok(runner.stdout.includes("TOKEN_REQUEST_VERIFIED"));
        assert.ok(runner.stdout.includes("EXCHANGE_REQUEST_VERIFIED"));
        assert.ok(runner.stdout.includes("SECRET_OUTPUT_VERIFIED"));
        assert.ok(runner.stdout.includes("Azure DevOps token endpoint returned HTTP 200."));
        assert.ok(runner.stdout.includes("Azure DevOps attributed token received and registered as a secret."));
        assert.ok(runner.stdout.includes("NuGet token service returned HTTP 200."));
        assert.ok(runner.stdout.includes("NuGet API key received and registered as a secret."));
    });

    for (const scenario of ["invalidAudience", "invalidUrl"]) {
        it(`rejects ${scenario} before requesting a token`, async function () {
            const runner = await runCase(scenario);
            assert.ok(runner.failed, runner.stdout);
            assert.ok(!runner.stdout.includes("TOKEN_REQUEST_VERIFIED"));
            assert.ok(!runner.stdout.includes("SECRET_OUTPUT_VERIFIED"));
        });
    }

    for (const scenario of ["oidcRedirect", "missingAttributedToken", "exchangeRedirect", "exchangeFailure", "missingApiKey"]) {
        it(`fails safely on ${scenario}`, async function () {
            const runner = await runCase(scenario);
            assert.ok(runner.failed, runner.stdout);
            assert.ok(!runner.stdout.includes("SECRET_OUTPUT_VERIFIED"));
            assert.ok(!runner.stdout.includes("unsafe-response"));
            assert.ok(!runner.stdout.includes("variable=injected"));
            if (scenario === "oidcRedirect" || scenario === "missingAttributedToken") {
                assert.ok(!runner.stdout.includes("EXCHANGE_REQUEST_VERIFIED"));
                assert.ok(!runner.stdout.includes("Azure DevOps attributed token received and registered as a secret."));
            } else {
                assert.ok(runner.stdout.includes("Azure DevOps attributed token received and registered as a secret."));
                assert.ok(!runner.stdout.includes("NuGet API key received and registered as a secret."));
            }
            if (scenario === "exchangeFailure") {
                assert.ok(runner.stdout.includes("NuGet token service returned HTTP 400."));
            }
        });
    }
});
