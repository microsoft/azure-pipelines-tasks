const ReservedContainerNames: string[] = ['$root', '$web', '$logs'];

// Azure container naming rules: 3-63 chars of lowercase letters, digits and single hyphens,
// starting and ending with a letter or digit.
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