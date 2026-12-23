import * as os from 'os';
import type { Agent, RequestOptions } from 'http';
import * as tl from 'azure-pipelines-task-lib/task';
import createHttpsProxyAgent from 'https-proxy-agent';

export interface NpmrcCredential {
    url: string;
    auth: string;
}

interface EndpointCredentials {
    username: string;
    password: string;
    email: string;
}

export async function resolveServiceEndpointCredential(
    endpointId: string,
    normalizeRegistry: (url: string) => string,
    toNerfDart: (url: string) => string
): Promise<NpmrcCredential> {
    const endpointAuth = getEndpointAuth(endpointId);
    const endpointUrl = getEndpointUrl(endpointId, normalizeRegistry);

    // For Token auth, probe whether this is an Azure DevOps registry (basic auth)
    // or an external registry (bearer token).
    const isInternalEndpoint = endpointAuth.scheme === 'Token'
        ? await isEndpointInternal(endpointUrl)
        : false;

    const credentials = buildEndpointCredentials(endpointAuth, isInternalEndpoint);

    if (!credentials.username && credentials.password) {
        return createTokenCredential(endpointUrl, credentials.password, toNerfDart, true);
    }
    return createBasicCredential(endpointUrl, credentials.username, credentials.password, credentials.email, toNerfDart);
}

// Validate raw values in these factories before formatting so line breaks cannot inject .npmrc entries.
export function createTokenCredential(
    url: string,
    token: string,
    toNerfDart: (url: string) => string,
    includeAlwaysAuth = false
): NpmrcCredential {
    const normalizedToken = normalizeSingleLineValue(token);
    tl.setSecret(normalizedToken);
    const nerfed = toNerfDart(url);
    const auth = `${nerfed}:_authToken=${normalizedToken}`;
    return { url, auth: includeAlwaysAuth ? `${auth}${os.EOL}${nerfed}:always-auth=true` : auth };
}

function createBasicCredential(
    url: string,
    username: string,
    password: string,
    email: string,
    toNerfDart: (url: string) => string
): NpmrcCredential {
    const normalizedUsername = normalizeSingleLineValue(username);
    const normalizedEmail = normalizeSingleLineValue(email);
    const nerfed = toNerfDart(url);
    const password64 = Buffer.from(password).toString('base64');
    // The task library rejects multiline secrets. Mask each line without changing the encoded password.
    for (const line of password.split(/[\r\n]+/)) {
        if (line.trim()) {
            tl.setSecret(line);
        }
    }
    tl.setSecret(password64);
    return {
        url,
        auth: `${nerfed}:username=${normalizedUsername}${os.EOL}`
            + `${nerfed}:_password=${password64}${os.EOL}`
            + `${nerfed}:email=${normalizedEmail}${os.EOL}`
            + `${nerfed}:always-auth=true`
    };
}

function normalizeSingleLineValue(value: string): string {
    const normalizedValue = value.trimEnd();
    if (/[\r\n]/.test(normalizedValue)) {
        throw new Error(tl.loc('Error_InvalidNpmrcCredential'));
    }
    return normalizedValue;
}

function getEndpointAuth(endpointId: string): tl.EndpointAuthorization {
    try {
        return tl.getEndpointAuthorization(endpointId, false);
    } catch {
        throw new Error(tl.loc('ServiceEndpointNotDefined'));
    }
}

function getEndpointUrl(endpointId: string, normalizeRegistry: (url: string) => string): string {
    try {
        return normalizeRegistry(tl.getEndpointUrl(endpointId, false));
    } catch {
        throw new Error(tl.loc('ServiceEndpointUrlNotDefined'));
    }
}

// ADO npm registries don't support Bearer PATs, so Token auth gets re-encoded as basic auth
function buildEndpointCredentials(
    endpointAuth: tl.EndpointAuthorization,
    isInternalEndpoint: boolean
): EndpointCredentials {
    switch (endpointAuth.scheme) {
        case 'UsernamePassword': {
            const username = endpointAuth.parameters['username'];
            const password = endpointAuth.parameters['password'];
            return { username, password, email: username };
        }
        case 'Token': {
            const apiToken = endpointAuth.parameters['apitoken'];
            if (!isInternalEndpoint) {
                return { username: '', password: apiToken, email: '' };
            }
            return { username: 'VssToken', password: apiToken, email: 'VssEmail' };
        }
        default:
            throw new Error(tl.loc('Error_UnsupportedAuthScheme', endpointAuth.scheme));
    }
}

// Probes the endpoint with an HTTP GET to check for x-tfs/x-vss response
// headers, which indicate an Azure DevOps service.
async function isEndpointInternal(endpointUrl: string): Promise<boolean> {
    const httpModule = new URL(endpointUrl).protocol === 'https:' ? await import('https') : await import('http');
    const TIMEOUT_MS = 10000;

    return new Promise<boolean>((resolve) => {
        const options: RequestOptions = {
            headers: { 'X-TFS-FedAuthRedirect': 'Suppress' },
            timeout: TIMEOUT_MS
        };

        const proxy = tl.getHttpProxyConfiguration();
        if (proxy) {
            const proxyAgent = createHttpsProxyAgent(proxy.proxyUrl);
            // Node accepts agents with addRequest even if they don't extend http.Agent.
            options.agent = proxyAgent as typeof proxyAgent & Agent;
        }

        const req = httpModule.get(endpointUrl, options, (resp) => {
            resp.resume();

            const rawHeaders = resp.rawHeaders || [];
            const isInternal = rawHeaders.some(
                h => h.toLowerCase().includes('x-tfs') || h.toLowerCase().includes('x-vss')
            );
            resolve(isInternal);
        });

        req.on('timeout', () => {
            tl.debug(tl.loc('Error_EndpointProbeTimeout', TIMEOUT_MS));
            req.destroy();
            resolve(false);
        });

        req.on('error', (error) => {
            tl.debug(tl.loc('Error_EndpointProbeFailed', error));
            resolve(false);
        });
    });
}
