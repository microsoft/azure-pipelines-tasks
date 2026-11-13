export const productionAudience = "c0ffee3b-811e-410f-b52d-08ceefd7fd35";
export const productionTokenServiceUrl = "https://www.nuget.org/api/v2/token";

export function validateTokenService(tokenServiceUrl: string, audience: string): void {
    if ((tokenServiceUrl !== productionTokenServiceUrl &&
        tokenServiceUrl !== "https://www.nuget.org:443/api/v2/token") || audience !== productionAudience) {
        throw new Error("The token service URL and audience do not match an approved environment.");
    }
}
