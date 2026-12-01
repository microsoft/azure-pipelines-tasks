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
        // A malformed response is reported using a task-controlled message.
        throw new TaskFailure(tl.loc(errorKey));
    }
    // Reject empty values and control characters that could corrupt output or
    // introduce additional lines into an agent logging command.
    if (typeof value !== "string" || !value || /[\x00-\x1f\x7f]/.test(value)) {
        throw new TaskFailure(tl.loc(errorKey));
    }
    // Register the secret immediately, before it is exchanged or exposed.
    tl.setSecret(value);
    return value;
}

// Logs selected, non-secret claims from a JWT so the issuing tenant and identity
// can be diagnosed. Never logs the signature or the token itself, so the logged
// claims cannot be replayed as a credential.
function logTokenClaims(token: string): void {
    try {
        const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
        for (const claim of ["iss", "tid", "aud", "appid", "azp", "sub", "exp"]) {
            const value = payload[claim];
            if (typeof value === "string" || typeof value === "number") {
                // Strip characters that could form an agent logging command.
                console.log(`Attributed token claim ${claim}: ${String(value).replace(/[\x00-\x1f\x7f#\[\]]/g, "")}`);
            }
        }
    } catch {
        console.log("Attributed token is not a readable JWT; claims not logged.");
    }
}

// Exchange the job's Azure DevOps credential for an attributed token bound to
// the selected audience. The NuGet service evaluates the token's identity.
async function getAttributedToken(audience: string): Promise<string> {
    // SystemVssConnection is supplied by the agent, not by a task input. Its
    // access token is the job-scoped System.AccessToken credential.
    const accessToken = tl.getEndpointAuthorizationParameter("SystemVssConnection", "AccessToken", false);
    if (!accessToken) {
        throw new TaskFailure(tl.loc("Error_MissingAccessToken"));
    }
    // Mask the job credential before any request or diagnostic can use it.
    tl.setSecret(accessToken);

    // Use the system endpoint and job context to address the Azure DevOps API;
    // never obtain the access-token destination from a user-supplied input.
    const collectionUri = tl.getEndpointUrl("SystemVssConnection", false);
    const projectId = tl.getVariable("System.TeamProjectId");
    const hostType = tl.getVariable("System.HostType");
    const planId = tl.getVariable("System.PlanId");
    const jobId = tl.getVariable("System.JobId");
    // These values become URL path segments. Restrict their characters so they
    // cannot introduce a new path, query, fragment, or URL authority.
    if (!collectionUri || ![projectId, hostType, planId, jobId].every(value => value && /^[A-Za-z0-9_-]+$/.test(value))) {
        throw new TaskFailure(tl.loc("Error_MissingOidcUri"));
    }

    let url: URL;
    try {
        url = new URL(collectionUri);
        // The system endpoint must be HTTPS and must not contain credentials or
        // an existing query or fragment that could change the request target.
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
            throw new Error();
        }
        // The selected audience is the first-party app ID in the access-token
        // endpoint path. Preserve the collection path and current job context.
        url.pathname = `${url.pathname.replace(/\/?$/, "/")}${projectId}/_apis/distributedtask/hubs/${hostType}/plans/${planId}/jobs/${jobId}/app/${encodeURIComponent(audience)}/accesstoken`;
        url.searchParams.set("api-version", "7.2-preview.1");
    } catch {
        throw new TaskFailure(tl.loc("Error_MissingOidcUri"));
    }
    console.log(tl.loc("Info_RequestingToken"));

    // postJson uses HTTPS certificate verification and does not follow
    // redirects, so the bearer token is not forwarded to a redirect target.
    let response;
    try {
        response = await postJson(url, {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json"
        });
    } catch {
        // Status 0 indicates a transport failure rather than an HTTP response.
        // Do not expose the underlying exception, which may contain URLs or data.
        throw new TaskFailure(tl.loc("Error_OidcRequestFailed", 0));
    }
    // Redirects and all other non-success responses are failures. Never log
    // their response bodies, which are controlled by the remote service.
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
        // The user identifies the policy owner; it is not itself a credential.
        // The attributed token is sent only in the Authorization header.
        response = await postJson(new URL(tokenServiceUrl), {
            "Authorization": `Bearer ${attributedToken}`,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "AzurePipelines-NuGetTrustedPublishing"
        }, JSON.stringify({ username: user, tokenType: "ApiKey" }));
    } catch {
        // Report only a task-controlled message on transport failures.
        throw new TaskFailure(tl.loc("Error_TokenExchangeFailed", 0));
    }
    // Do not print the service's response body: it could contain sensitive
    // data or text interpreted by the agent as a logging command.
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

        // Production defaults are shared with the endpoint validator. The
        // account is required because the service needs a policy owner.
        const user = tl.getInputRequired("user");
        const audience = tl.getInput("audience", false) || productionAudience;
        const tokenServiceUrl = tl.getInput("tokenServiceUrl", false) || productionTokenServiceUrl;

        // Reject unapproved endpoint/audience pairs before reading the job
        // credential or requesting any attributed token.
        try {
            validateTokenService(tokenServiceUrl, audience);
        } catch {
            throw new TaskFailure(tl.loc("Error_InvalidTokenService"));
        }

        const attributedToken = await getAttributedToken(audience);
        const apiKey = await exchangeToken(tokenServiceUrl, user, attributedToken);

        // Expose the key only as a secret output variable. A named task step
        // allows later steps to reference it as $(stepName.apiKey).
        tl.setVariable("apiKey", apiKey, true, true);
        console.log(tl.loc("Info_Success"));
        tl.setResult(tl.TaskResult.Succeeded, "");
    } catch (err: any) {
        // Never forward unexpected exception text to the agent log: it may be
        // untrusted or include a credential that is not yet registered.
        tl.setResult(tl.TaskResult.Failed, err instanceof TaskFailure ? err.message : "NuGet trusted publishing failed.");
    }
}

run();
