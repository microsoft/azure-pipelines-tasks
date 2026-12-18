import msRestAzure = require('azure-pipelines-tasks-azure-arm-rest/azure-arm-common');
import azureServiceClient = require("azure-pipelines-tasks-azure-arm-rest/AzureServiceClient");
import azureServiceClientBase = require("azure-pipelines-tasks-azure-arm-rest/AzureServiceClientBase");
import util = require("util");
import tl = require('azure-pipelines-task-lib/task');
import webClient = require("azure-pipelines-tasks-azure-arm-rest/webClient");
import { KeyVaultSecretsApiVersion, UseStableSecretsApiFeature } from './Constants';

export class AzureKeyVaultSecret {
    name: string;
    enabled: boolean;
    expires: Date;
    contentType: string;
}

export class KeyVaultClient extends azureServiceClient.ServiceClient {
    private keyVaultName;
    private keyVaultUrl;

    private readonly retriableErrorCodes = ["ETIMEDOUT", "ECONNRESET", "ENOTFOUND", "ESOCKETTIMEDOUT", "ECONNREFUSED", "EHOSTUNREACH", "EPIPE", "EA_AGAIN", "EAI_AGAIN"];
    private readonly retriableStatusCodes = [408, 409, 500, 502, 503, 504];
    private readonly retriableErrorMessages = ["Request timeout: ", "getaddrinfo "];

    constructor(credentials: msRestAzure.ApplicationTokenCredentials,
        subscriptionId: string,
        keyVaultName: string,
        keyVaultUrl: string,
        isAzureStack: boolean = false) {

        super(credentials, subscriptionId);

        this.keyVaultName = keyVaultName;
        this.keyVaultUrl = keyVaultUrl;
        // Azure Stack Hub stays on the legacy secrets API until it supports the stable version.
        this.apiVersion = !isAzureStack && tl.getPipelineFeature(UseStableSecretsApiFeature)
            ? KeyVaultSecretsApiVersion.Stable
            : KeyVaultSecretsApiVersion.Legacy;
    }

    public async invokeRequest(request: webClient.WebRequest): Promise<webClient.WebResponse> {
        const maxRetryCount: number = 5;
        const retryIntervalInSeconds: number = 2;

        let retryCount: number = 0;

        while (true) {
            try {
                let response = await this.beginRequest(request);
                if (response.statusCode == 401) {
                    const vaultResourceId = this.getValidVaultResourceId(response);
                    if (!!vaultResourceId) {
                        console.log(tl.loc("RetryingWithVaultResourceIdFromResponse", vaultResourceId));

                        this.getCredentials().activeDirectoryResourceId = vaultResourceId; // update vault resource Id
                        this.getCredentials().getToken(true); // Refresh authorization token in cache
                        response = await this.beginRequest(request);
                    }
                }

                if (this.retriableStatusCodes.indexOf(response.statusCode) === -1) {
                    return response;
                }

                if (++retryCount >= maxRetryCount) {
                    return response;
                }

                tl.debug(`Encountered a retriable status code: ${response.statusCode}. Message: '${response.statusMessage}'.`);
            }
            catch (error) {
                if (++retryCount >= maxRetryCount) {
                    throw error;
                }

                if (!this.isRetriableError(error)) {
                    throw error;
                }

                tl.debug(`Encountered an error. Will retry. Error: ${error.code}. Message: ${error.message}.`);
            }

            await webClient.sleepFor(retryIntervalInSeconds);
        }
    }

    private isRetriableError(error: any): boolean {
        if (this.retriableErrorCodes.indexOf(error.code) !== -1) {
            return true;
        }

        if (!error.message) {
            return false;
        }

        return this.retriableErrorMessages.some(m => error.message.startsWith(m));
    }

    public getValidVaultResourceId(response: webClient.WebResponse) {
        if (!!response.headers) {
            var authenticateHeader = response.headers['www-authenticate'];
            if (!!authenticateHeader) {
                var parsedParams = authenticateHeader.split(",").map(pair => pair.split("=").map(function (item) {
                    return item.trim();
                }));

                const properties = {};
                parsedParams.forEach(([key, value]) => properties[key] = value);
                if (properties['resource']) {
                    return properties['resource'].split('"').join('');
                }
            }
        }

        return null;
    }

    public getSecrets(nextLink: string, callback: azureServiceClientBase.ApiCallback) {
        if (!callback) {
            throw new Error(tl.loc("CallbackCannotBeNull"));
        }

        // Create HTTP transport objects
        var url = nextLink;
        if (!url) {
            url = this.getRequestUriForBaseUri(
                this.keyVaultUrl,
                '/secrets',
                {},
                ['maxresults=25']);
        }

        var httpRequest = new webClient.WebRequest();
        httpRequest.method = 'GET';
        httpRequest.headers = {};
        httpRequest.uri = url;

        console.log(tl.loc("DownloadingSecretsUsing", url));

        this.invokeRequest(httpRequest).then(async (response: webClient.WebResponse) => {
            var result = [];
            if (response.statusCode == 200) {
                if (response.body.value) {
                    result = result.concat(response.body.value);
                }

                if (response.body.nextLink) {
                    var nextResult = await this.accumulateResultFromPagedResult(response.body.nextLink);
                    if (nextResult.error) {
                        return new azureServiceClientBase.ApiResult(nextResult.error);
                    }
                    result = result.concat(nextResult.result);

                    var listOfSecrets = this.convertToAzureKeyVaults(result);
                    return new azureServiceClientBase.ApiResult(null, listOfSecrets);
                }
                else {
                    var listOfSecrets = this.convertToAzureKeyVaults(result);
                    return new azureServiceClientBase.ApiResult(null, listOfSecrets);
                }
            }
            else {
                return new azureServiceClientBase.ApiResult(azureServiceClientBase.ToError(response));
            }
        }).then((apiResult: azureServiceClientBase.ApiResult) => callback(apiResult.error, apiResult.result),
            (error) => callback(error));
    }

    public getSecretValue(secretName: string, callback: azureServiceClientBase.ApiCallback) {
        if (!callback) {
            throw new Error(tl.loc("CallbackCannotBeNull"));
        }

        // Create HTTP transport objects
        var httpRequest = new webClient.WebRequest();
        httpRequest.method = 'GET';
        httpRequest.headers = {};
        httpRequest.uri = this.getRequestUriForBaseUri(
            this.keyVaultUrl,
            '/secrets/{secretName}',
            {
                '{secretName}': secretName
            }
        );
        console.log(tl.loc("DownloadingSecretValue", secretName));
        this.invokeRequestWithRetry(httpRequest,secretName)
            .then((apiResult: azureServiceClientBase.ApiResult) => callback(apiResult.error, apiResult.result))
            .catch(error => callback(error));

    }

    async invokeRequestWithRetry(httpRequest, secretName, retriesCount: number = 3, retryWait: number = 2000) {
        return this.invokeRequest(httpRequest).then(async (response: webClient.WebResponse) => {
            try {
                // Check response status code
                if (response.statusCode === 200) {
                    var result = response.body.value;
                    return new azureServiceClientBase.ApiResult(null, result);
                } else if (response.statusCode === 400) {
                    return new azureServiceClientBase.ApiResult(tl.loc('GetSecretFailedBecauseOfInvalidCharacters', secretName));
                } else {
                    return new azureServiceClientBase.ApiResult(azureServiceClientBase.ToError(response));
                }
            } catch (error) {
                // Retry logic
                if (retriesCount > 0) {
                    console.error(tl.loc(`failed with error: ${error} - remaining attempts: ${retriesCount}`));
                    console.log(tl.loc(`Retrying ...`));
                    await new Promise(r => setTimeout(r, retryWait));
                    return await this.invokeRequestWithRetry(httpRequest, secretName, retriesCount - 1, retryWait)
                }
            }
            throw new Error(tl.loc(`Failed after ${4 - retriesCount} attempts`));
        });
    }
    
    private convertToAzureKeyVaults(result: any[]): AzureKeyVaultSecret[] {
        var listOfSecrets: AzureKeyVaultSecret[] = [];
        result.forEach((value: any, index: number) => {
            var expires;
            if (value.attributes.exp) {
                expires = new Date(0);
                expires.setSeconds(parseInt(value.attributes.exp));
            }

            var secretIdentifier: string = value.id;
            var lastIndex = secretIdentifier.lastIndexOf("/");
            var name: string = secretIdentifier.substr(lastIndex + 1, secretIdentifier.length);

            var azkvSecret: AzureKeyVaultSecret = {
                name: name,
                contentType: value.contentType,
                enabled: value.attributes.enabled,
                expires: expires
            };

            listOfSecrets.push(azkvSecret);
        });

        return listOfSecrets;
    }
}