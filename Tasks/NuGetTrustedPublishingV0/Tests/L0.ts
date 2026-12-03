/// <reference types="mocha" />

import * as assert from "assert";
import * as path from "path";
import * as ttm from "azure-pipelines-task-lib/mock-test";
import { getRequestOptions } from "../secureHttp";
import { validateTokenService } from "../endpointValidation";

describe("NuGet trusted publishing endpoint security", function () {
    const audience = "c0ffee9b-cf8b-45bb-93b5-4d396cebdef3";
    const devAudience = "c0ffee3b-811e-410f-b52d-08ceefd7fd35";
    const intAudience = "c0ffee6b-79e7-4d0b-833b-d69975c31f22";
    const endpoint = "https://www.nuget.org/api/v2/token";

    it("accepts only the production endpoint and audience", function () {
        validateTokenService(endpoint, audience);
        validateTokenService("https://www.nuget.org:443/api/v2/token", audience);
    });

    it("accepts the DEV endpoint and audience", function () {
        validateTokenService("https://dev.nugettest.org/api/v2/token", devAudience);
        validateTokenService("https://dev.nugettest.org:443/api/v2/token", devAudience);
    });

    it("accepts the INT endpoint and audience", function () {
        validateTokenService("https://int.nugettest.org/api/v2/token", intAudience);
        validateTokenService("https://int.nugettest.org:443/api/v2/token", intAudience);
    });

    it("rejects an audience from a different environment", function () {
        assert.throws(() => validateTokenService(endpoint, devAudience));
        assert.throws(() => validateTokenService(endpoint, intAudience));
        assert.throws(() => validateTokenService("https://dev.nugettest.org/api/v2/token", audience));
        assert.throws(() => validateTokenService("https://int.nugettest.org/api/v2/token", devAudience));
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
            "https://nuget.org/api/v2/token",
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
            assert.throws(() => validateTokenService(url, devAudience));
        }
        assert.throws(() => validateTokenService("https://dev.nugettest.org/api/v2/token", "https://dev.nugettest.org"));
    });

    it("keeps TLS verification on and does not follow redirects or retry", function () {
        const options = getRequestOptions(new URL(endpoint));
        assert.strictEqual(options.allowRedirects, false);
        assert.strictEqual(options.allowRetries, false);
        assert.ok(!options.ignoreSslError, "TLS verification must not be disabled");
        assert.strictEqual(options.socketTimeout, 30000);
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
        assert.ok(runner.stdout.includes("Info_AzureDevOpsTokenResponse"));
        assert.ok(runner.stdout.includes("Info_AttributedTokenReceived"));
        assert.ok(runner.stdout.includes("Info_TokenServiceResponse"));
        assert.ok(runner.stdout.includes("Info_ApiKeyReceived"));
        assert.ok(runner.stdout.includes("TELEMETRY Packaging NuGetTrustedPublishingV0"));
        assert.ok(runner.stdout.includes("\"environment\":\"PROD\""));
        assert.ok(runner.stdout.includes("\"azureDevOpsStatus\":200"));
        assert.ok(runner.stdout.includes("\"tokenServiceStatus\":200"));
        assert.ok(runner.stdout.includes("\"succeeded\":true"));
        const telemetryLine = runner.stdout.split(/\r?\n/).find(line => line.startsWith("TELEMETRY ")) || "";
        for (const sensitive of ["job-token", "attributed-token", "nuget-api-key", "contoso-bot"]) {
            assert.ok(!telemetryLine.includes(sensitive), `telemetry must not contain ${sensitive}`);
        }
    });

    for (const scenario of ["invalidAudience", "invalidUrl"]) {
        it(`rejects ${scenario} before requesting a token`, async function () {
            const runner = await runCase(scenario);
            assert.ok(runner.failed, runner.stdout);
            assert.ok(!runner.stdout.includes("TOKEN_REQUEST_VERIFIED"));
            assert.ok(!runner.stdout.includes("SECRET_OUTPUT_VERIFIED"));
            assert.ok(runner.stdout.includes("\"environment\":\"Unapproved\""));
            assert.ok(runner.stdout.includes("\"succeeded\":false"));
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
                assert.ok(!runner.stdout.includes("Info_AttributedTokenReceived"));
            } else {
                assert.ok(runner.stdout.includes("Info_AttributedTokenReceived"));
                assert.ok(!runner.stdout.includes("Info_ApiKeyReceived"));
            }
            if (scenario === "exchangeFailure") {
                assert.ok(runner.stdout.includes("Info_TokenServiceResponse"));
            }
        });
    }
});
