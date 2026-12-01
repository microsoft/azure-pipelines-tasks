export const productionAudience = "c0ffee3b-811e-410f-b52d-08ceefd7fd35";
export const productionTokenServiceUrl = "https://www.nuget.org/api/v2/token";

// Each approved environment is an exact token service URL and audience pair.
// Both the default and explicit :443 forms are listed so that URL spelling,
// not URL parsing, decides what is allowed.
const approvedEnvironments: ReadonlyArray<{ urls: string[]; audience: string }> = [
    {
        // Production
        urls: [productionTokenServiceUrl, "https://www.nuget.org:443/api/v2/token"],
        audience: productionAudience
    },
    {
        // DEV
        urls: ["https://dev.nugettest.org/api/v2/token", "https://dev.nugettest.org:443/api/v2/token"],
        audience: "c0ffee3b-811e-410f-b52d-08ceefd7fd35"
    }
];

export function validateTokenService(tokenServiceUrl: string, audience: string): void {
    const approved = approvedEnvironments.some(environment =>
        environment.audience === audience && environment.urls.includes(tokenServiceUrl));
    if (!approved) {
        throw new Error("The token service URL and audience do not match an approved environment.");
    }
}