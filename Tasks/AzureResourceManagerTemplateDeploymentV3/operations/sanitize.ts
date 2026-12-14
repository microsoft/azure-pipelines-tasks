import tl = require("azure-pipelines-task-lib/task");

// Characters and escape spellings that changed a name in the legacy hand-built command.
// Raw delimiters corrupted the command while tokens were unescaped by the agent. The safe
// command escapes the leading '%' first, so those tokens now remain literal.
const legacyChangingPattern = /[;\]\r\n]|%(?:3B|5D|0D|0A|AZP25)/;
const sanitizeLogOutputDisabled = tl.getPipelineFeature("AzureResourceGroupDisableSanitizeLogOutput");
let logSanitizationEnabled: boolean | undefined;

/**
 * Reports whether a variable name was truncated, corrupted, or decoded by the legacy
 * hand-built logging command, and so resolves differently now that the declared name is
 * escaped. Used to warn the user that a name they may have referenced has changed.
 */
export function wasTruncatedByLegacyCommandFormat(variableName: string | null | undefined): boolean {
    return !!variableName && legacyChangingPattern.test(variableName);
}

// detect logging commands. We match #+ (not just ##) so that inputs like "####vso[" are
// fully neutralised in a single pass rather than leaving a residual "##vso[" after
// replacing the inner match. Case-insensitive because the agent accepts any casing.
const vsoCommandPattern = /#+vso\[/gi;

// Matches one or more # followed by [ - the prefix for formatting commands such as
// ##[warning] and ##[section].
const formattingCommandPattern = /#+\[/g;

/**
 * Neutralizes Azure Pipelines logging-command prefixes in untrusted text so the agent
 * cannot interpret it as a command.
 *
 * The agent locates the marker with an index-of match, so it is honoured anywhere on a
 * line and not only at the start. Any CR/LF run is therefore collapsed to a single space
 * as well - a space rather than an empty string, so that a value such as "##\nvso[" cannot
 * be rejoined into a live "##vso[" marker.
 *
 * The replacement preserves the text for human readability while making it invisible to
 * the agent's command parser.
 */
export function sanitizeForLoggingCommand(value: string): string;
export function sanitizeForLoggingCommand(value: null | undefined): null | undefined;
export function sanitizeForLoggingCommand(value: string | null | undefined): string | null | undefined {
    if (!value) {
        return value;
    }
    return value
        .replace(vsoCommandPattern, '#vso[')
        .replace(formattingCommandPattern, '#[')
        .replace(/[\r\n]+/g, ' ');
}

export function sanitizeAzureResourceNameForLog(value: string): string {
    return sanitizeLogOutputDisabled ? value : sanitizeForLoggingCommand(value);
}

export function isLogSanitizationEnabled(): boolean {
    if (logSanitizationEnabled === undefined) {
        logSanitizationEnabled = !getPipelineFeatureWithoutLogging("DisableArmTemplateLogSanitization");
    }
    return logSanitizationEnabled;
}

function getPipelineFeatureWithoutLogging(name: string): boolean {
    const originalDebug = tl.debug;
    try {
        (tl as any).debug = () => {};
        return tl.getPipelineFeature(name);
    } finally {
        (tl as any).debug = originalDebug;
    }
}

// Endpoint credentials are not job variables, so later diagnostics need the ones the task resolved.
const endpointSecrets = new Set<string>();
const registeredSecretAliases = new Set<string>();

export function resetLogSanitizationStateForTests(): void {
    logSanitizationEnabled = undefined;
    endpointSecrets.clear();
    registeredSecretAliases.clear();
}

export function protectEndpointSecret(secret: string): void {
    if (!isLogSanitizationEnabled() || !secret) {
        return;
    }
    endpointSecrets.add(secret);
    registerTransformedSecretAliases(value => value.replace(vsoCommandPattern, '#vso['), secret);
}

export function getSecretRepresentations(additionalRepresentations?: (secret: string) => string[]): string[] {
    const secrets = tl.getVariables()
        .filter(variable => variable.secret)
        .map(variable => variable.value)
        .concat([...endpointSecrets]);

    const representations = new Set<string>();
    for (const secret of secrets) {
        if (!secret) {
            continue;
        }
        const encoded = JSON.stringify(secret);
        representations.add(secret);
        if (encoded) {
            representations.add(encoded.substring(1, encoded.length - 1));
        }
        if (additionalRepresentations) {
            for (const representation of additionalRepresentations(secret)) {
                if (representation) {
                    representations.add(representation);
                }
            }
        }
    }
    return [...representations];
}

/**
 * Replaces every occurrence of the given secrets with '***'. Overlapping matches are merged
 * into one span, so redacting one secret can never leave part of another visible.
 */
export function redactSecrets(text: string, secrets: string[]): string {
    const ranges: [number, number][] = [];
    for (const secret of secrets.filter(secret => secret)) {
        for (let index = text.indexOf(secret); index >= 0; index = text.indexOf(secret, index + 1)) {
            ranges.push([index, index + secret.length]);
        }
    }
    ranges.sort((left, right) => left[0] - right[0]);
    let result = '';
    let position = 0;
    for (let i = 0; i < ranges.length;) {
        const start = ranges[i][0];
        let end = ranges[i][1];
        for (i++; i < ranges.length && ranges[i][0] <= end; i++) {
            end = Math.max(end, ranges[i][1]);
        }
        result += text.substring(position, start) + '***';
        position = end;
    }
    return result + text.substring(position);
}

export function registerTransformedSecretAliases(
    transform: (value: string) => string,
    displayedText?: string,
    representations?: string[]
): void {
    if (!isLogSanitizationEnabled()) {
        return;
    }

    const candidates = representations === undefined ? getSecretRepresentations() : representations;
    for (const representation of candidates) {
        if (displayedText !== undefined &&
            !displayedText.includes(representation)) {
            continue;
        }
        const transformed = transform(representation);
        if (transformed !== representation && !registeredSecretAliases.has(transformed)) {
            tl.command('task.setsecret', {}, transformed);
            registeredSecretAliases.add(transformed);
        }
    }
}

export function sanitizeForLoggingCommandIfEnabled<T>(value: T): T | string {
    if (!isLogSanitizationEnabled() || value === null || value === undefined) {
        return value;
    }
    const text = String(value);
    const sanitized = text.replace(vsoCommandPattern, '#vso[');
    const representations = getSecretRepresentations();
    if (sanitized !== text) {
        registerTransformedSecretAliases(
            secret => secret.replace(vsoCommandPattern, '#vso['),
            text,
            representations);
    }
    return redactSecrets(text, representations).replace(vsoCommandPattern, '#vso[');
}
