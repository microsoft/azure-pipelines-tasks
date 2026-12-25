import * as tl from "azure-pipelines-task-lib/task";

// Default audience: the NuGet.org production app ID.
export const audience = "c0ffee9b-cf8b-45bb-93b5-4d396cebdef3";

// Each approved environment is an exact token service URL and audience pair.
// Both the default and explicit :443 forms are listed so that URL spelling,
// not URL parsing, decides what is allowed.
const approvedEnvironments: ReadonlyArray<{ urls: string[]; audience: string }> = [
    {
        // DEV
        urls: ["https://dev.nugettest.org/api/v2/token", "https://dev.nugettest.org:443/api/v2/token"],
        audience: "c0ffee3b-811e-410f-b52d-08ceefd7fd35"
    },
    {
        // INT
        urls: ["https://int.nugettest.org/api/v2/token", "https://int.nugettest.org:443/api/v2/token"],
        audience: "c0ffee6b-79e7-4d0b-833b-d69975c31f22"
    },
    {
        // PROD
        urls: ["https://www.nuget.org/api/v2/token", "https://www.nuget.org:443/api/v2/token"],
        audience: audience
    }
];

export function validateTokenService(tokenServiceUrl: string, audience: string): void {
    const approved = approvedEnvironments.some(environment =>
        environment.audience === audience && environment.urls.includes(tokenServiceUrl));
    if (!approved) {
        throw new Error(tl.loc("Error_InvalidTokenService"));
    }
}