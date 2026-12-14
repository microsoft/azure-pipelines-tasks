const ReservedContainerNames: string[] = ['$root', '$web', '$logs'];

export function isValidContainerName(containerName: string): boolean {
    if (!containerName) {
        return false;
    }

    if (ReservedContainerNames.indexOf(containerName) !== -1) {
        return true;
    }

    return containerName.length >= 3
        && containerName.length <= 63
        && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(containerName);
}