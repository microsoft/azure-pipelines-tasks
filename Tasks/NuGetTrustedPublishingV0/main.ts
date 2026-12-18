import * as tl from "azure-pipelines-task-lib/task";
import { postJson } from "./secureHttp";
import { audience as defaultAudience, validateTokenService } from "./endpointValidation";
import { emitTelemetry } from "azure-pipelines-tasks-artifacts-common/telemetry";

// Matches the tokenServiceUrl default in task.json.
const defaultTokenServiceUrl = "https://www.nuget.org/api/v2/token";

// Only TaskFailure messages are reported to the pipeline. Unexpected errors can
// contain untrusted service data or credentials and must not be printed.
class TaskFailure extends Error {}

// Non-sensitive details reported through telemetry. Never add tokens, API keys,
// response bodies, the NuGet user name, or unapproved URLs.
const telemetry: { [key: string]: string | number | boolean } = {
    environment: "Unapproved",
    isAudienceOverridden: false,
    azureDevOpsStatus: -1,
    tokenServiceStatus: -1,
    succeeded: false
};

// Maps an already validated token service URL to its environment name.
function getEnvironmentName(tokenServiceUrl: string): string {
    switch (new URL(tokenServiceUrl).hostname) {
        case "www.nuget.org": return "PROD";
        case "int.nugettest.org": return "INT";
        case "dev.nugettest.org": return "DEV";
        default: return "Unapproved";
    }
}

// Both services return credentials in JSON. Extract the expected field without
// logging the response, and mask the credential before returning it to a caller.
function readCredential(responseBody: string, property: string, errorKey: string): string {
    let value: unknown;
    try {
        value = JSON.parse(responseBody)[property];
    } catch {
        throw new TaskFailure(tl.loc(errorKey));
    }

    if (typeof value !== "string" || !value || /[\x00-\x1f\x7f]/.test(value)) {
        throw new TaskFailure(tl.loc(errorKey));
    }

    tl.setSecret(value);
    return value;
}

// Exchange the job's Azure DevOps credential for an attributed token bound to
// the selected audience. The NuGet service evaluates the token's identity.
async function getAttributedToken(audience: string): Promise<string> {

    const accessToken = tl.getEndpointAuthorizationParameter("SYSTEMVSSCONNECTION", "AccessToken", false);
    if (!accessToken) {
        throw new TaskFailure(tl.loc("Error_MissingAccessToken"));
    }
    tl.setSecret(accessToken);

    // Address the Azure DevOps API with the system connection URL. The agent protects
    // this value from changes by earlier steps (agent 5.277.0+, the declared minimum);
    // job variables such as System.CollectionUri are not protected that way.
    const collectionUri = tl.getEndpointUrl("SYSTEMVSSCONNECTION", true);
    const projectId = tl.getVariable("System.TeamProjectId");
    const hostType = tl.getVariable("System.HostType");
    const planId = tl.getVariable("System.PlanId");
    const jobId = tl.getVariable("System.JobId");

    if (!collectionUri || ![projectId, hostType, planId, jobId].every(value => value && /^[A-Za-z0-9_-]+$/.test(value))) {
        throw new TaskFailure(tl.loc("Error_MissingOidcUri"));
    }

    let url: URL;
    try {
        url = new URL(collectionUri);
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
            throw new Error(tl.loc("Error_MissingOidcUri"));
        }
        url.pathname = `${url.pathname.replace(/\/?$/, "/")}${projectId}/_apis/distributedtask/hubs/${hostType}/plans/${planId}/jobs/${jobId}/app/${encodeURIComponent(audience)}/accesstoken`;
        url.searchParams.set("api-version", "7.2-preview.1");
    } catch {
        throw new TaskFailure(tl.loc("Error_MissingOidcUri"));
    }
    console.log(tl.loc("Info_RequestingToken"));

    let response;
    try {
        response = await postJson(url, {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json"
        });
    } catch {
        // Status 0 indicates a transport failure rather than an HTTP response.
        telemetry.azureDevOpsStatus = 0;
        throw new TaskFailure(tl.loc("Error_OidcRequestFailed", 0));
    }
    // Redirects and all other non-success responses are failures.
    console.log(tl.loc("Info_AzureDevOpsTokenResponse", response.status));
    telemetry.azureDevOpsStatus = response.status;
    if (response.status < 200 || response.status >= 300) {
        throw new TaskFailure(tl.loc("Error_OidcRequestFailed", response.status));
    }
    const attributedToken = readCredential(response.body, "accessToken", "Error_OidcTokenMissing");
    console.log(tl.loc("Info_AttributedTokenReceived"));
    return attributedToken;
}

// Send the already-masked attributed token to the previously validated NuGet
// endpoint and obtain the short-lived API key for the named account.
async function exchangeToken(tokenServiceUrl: string, user: string, attributedToken: string): Promise<string> {

    console.log(tl.loc("Info_Exchanging"));

    let response;
    try {
        response = await postJson(new URL(tokenServiceUrl), {
            "Authorization": `Bearer ${attributedToken}`,
            "Content-Type": "application/json",
            "Accept": "application/json"
        }, JSON.stringify({ username: user, tokenType: "ApiKey" }));
    } catch {
        telemetry.tokenServiceStatus = 0;
        throw new TaskFailure(tl.loc("Error_TokenExchangeFailed", 0));
    }
    console.log(tl.loc("Info_TokenServiceResponse", response.status));
    telemetry.tokenServiceStatus = response.status;
    if (response.status < 200 || response.status >= 300) {
        throw new TaskFailure(tl.loc("Error_TokenExchangeFailed", response.status));
    }
    const apiKey = readCredential(response.body, "apiKey", "Error_ApiKeyMissing");
    console.log(tl.loc("Info_ApiKeyReceived"));
    return apiKey;
}

async function run(): Promise<void> {
    try {
        // Load task-localized messages before reporting any task result.
        tl.setResourcePath(require("path").join(__dirname, "task.json"));

        const user = tl.getInputRequired("user");
        const audience = tl.getInput("audience", false) || defaultAudience;
        const tokenServiceUrl = tl.getInput("tokenServiceUrl", false) || defaultTokenServiceUrl;
        telemetry.isAudienceOverridden = audience !== defaultAudience;

        try {
            validateTokenService(tokenServiceUrl, audience);
            telemetry.environment = getEnvironmentName(tokenServiceUrl);
        } catch {
            throw new TaskFailure(tl.loc("Error_InvalidTokenService"));
        }

        const attributedToken = await getAttributedToken(audience);
        const apiKey = await exchangeToken(tokenServiceUrl, user, attributedToken);

        tl.setVariable("apiKey", apiKey, true, true);
        console.log(tl.loc("Info_Success"));
        telemetry.succeeded = true;
        tl.setResult(tl.TaskResult.Succeeded, "");
    } catch (err: any) {
        tl.setResult(tl.TaskResult.Failed, err instanceof TaskFailure ? err.message : tl.loc("Error_UnexpectedFailure"));
    } finally {
        try {
            emitTelemetry("Packaging", "NuGetTrustedPublishingV0", telemetry);
        } catch (err) {
            tl.debug(`Unable to emit telemetry: ${err}`);
        }
    }
}

run();
