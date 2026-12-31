"use strict";

// The Docker static download index lists relative archive links. Do not use
// displayed text, prereleases, checksums or links to other directories.
export function selectLatestStableVersion(listing: string, archiveExtension: string): string | undefined {
    const links = /<a\s+href\s*=\s*(['"])docker-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\.(tgz|zip)\1/g;
    let latest: string | undefined;
    let highest = [-1, -1, -1];
    let match: RegExpExecArray | null;
    while ((match = links.exec(listing)) !== null) {
        if ("." + match[3] !== archiveExtension) {
            continue;
        }
        const parts = match[2].split(".").map(Number);
        if (!parts.every(Number.isSafeInteger)) {
            continue;
        }
        const difference = parts.findIndex((part, index) => part !== highest[index]);
        if (difference !== -1 && parts[difference] > highest[difference]) {
            latest = match[2];
            highest = parts;
        }
    }
    return latest;
}
