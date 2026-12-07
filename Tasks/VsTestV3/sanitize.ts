/**
 * Neutralizes Azure Pipelines logging commands in untrusted log output while
 * preserving the original diagnostic text and line structure.
 */
export function sanitizeForLoggingCommand(value: string): string {
    return value
        .replace(/##vso\[/gi, '##_vso[')
        .replace(/##\[/g, '##_[');
}

/**
 * Neutralizes the Azure Pipelines logging command marker in an untrusted task input
 * so the value cannot be interpreted as a command wherever it is later printed or echoed.
 * Only the marker the agent acts on is rewritten; empty or unset values are returned as is.
 */
export function neutralizeLoggingCommandMarker(value: string): string {
    if (!value) {
        return value;
    }

    return value.replace(/##vso\[/gi, '##_vso[');
}
