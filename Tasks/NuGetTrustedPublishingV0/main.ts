import * as tl from "azure-pipelines-task-lib/task";
import { postJson } from "./secureHttp";
import { productionAudience, productionTokenServiceUrl, validateTokenService } from "./endpointValidation";

// Only TaskFailure messages are reported to the pipeline. Unexpected errors can
// contain untrusted service data or credentials and must not be printed.
class TaskFailure extends Error {}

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

    const accessToken = tl.getEndpointAuthorizationParameter("SystemVssConnection", "AccessToken", false);
    if (!accessToken) {
        throw new TaskFailure(tl.loc("Error_MissingAccessToken"));
    }
    tl.setSecret(accessToken);

    // Use the system endpoint and job context to address the Azure DevOps API
    const collectionUri = tl.getEndpointUrl("SystemVssConnection", false);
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
            throw new Error();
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
        throw new TaskFailure(tl.loc("Error_OidcRequestFailed", 0));
    }
    // Redirects and all other non-success responses are failures.
    console.log(`Azure DevOps token endpoint returned HTTP ${response.status}.`);
    if (response.status < 200 || response.status >= 300) {
        throw new TaskFailure(tl.loc("Error_OidcRequestFailed", response.status));
    }
    const attributedToken = readCredential(response.body, "accessToken", "Error_OidcTokenMissing");
    console.log("Azure DevOps attributed token received and registered as a secret.");
    logTokenClaims(attributedToken);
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
            "Accept": "application/json",
            "User-Agent": "AzurePipelines-NuGetTrustedPublishing"
        }, JSON.stringify({ username: user, tokenType: "ApiKey" }));
    } catch {
        throw new TaskFailure(tl.loc("Error_TokenExchangeFailed", 0));
    }
    console.log(`NuGet token service returned HTTP ${response.status}.`);
    if (response.status < 200 || response.status >= 300) {
        throw new TaskFailure(tl.loc("Error_TokenExchangeFailed", response.status));
    }
    const apiKey = readCredential(response.body, "apiKey", "Error_ApiKeyMissing");
    console.log("NuGet API key received and registered as a secret.");
    return apiKey;
}

async function run(): Promise<void> {
    try {
        // Load task-localized messages before reporting any task result.
        tl.setResourcePath(require("path").join(__dirname, "task.json"));

        const user = tl.getInputRequired("user");
        const audience = tl.getInput("audience", false) || productionAudience;
        const tokenServiceUrl = tl.getInput("tokenServiceUrl", false) || productionTokenServiceUrl;

        try {
            validateTokenService(tokenServiceUrl, audience);
        } catch {
            throw new TaskFailure(tl.loc("Error_InvalidTokenService"));
        }

        const attributedToken = await getAttributedToken(audience);
        const apiKey = await exchangeToken(tokenServiceUrl, user, attributedToken);

        tl.setVariable("apiKey", apiKey, true, true);
        console.log(tl.loc("Info_Success"));
        tl.setResult(tl.TaskResult.Succeeded, "");
    } catch (err: any) {
        tl.setResult(tl.TaskResult.Failed, err instanceof TaskFailure ? err.message : "NuGet trusted publishing failed.");
    }
}

run();
