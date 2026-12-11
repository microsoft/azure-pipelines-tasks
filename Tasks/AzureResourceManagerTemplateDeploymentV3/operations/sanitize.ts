import tl = require("azure-pipelines-task-lib/task");

// Characters and escape spellings that changed a name in the legacy hand-built command.
// Raw delimiters corrupted the command while tokens were unescaped by the agent. The safe
// command escapes the leading '%' first, so those tokens now remain literal.
const legacyChangingPattern = /[;\]\r\n]|%(?:3B|5D|0D|0A|AZP25)/;
const sanitizeLogOutputDisabled = tl.getPipelineFeature("AzureResourceGroupDisableSanitizeLogOutput");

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
    return !tl.getPipelineFeature("DisableArmTemplateLogSanitization");
}

function getSecretRepresentations(additionalSecret?: string, additionalRepresentations?: (secret: string) => string[]): string[] {
    const secrets = tl.getVariables()
        .filter(variable => variable.secret)
        .map(variable => variable.value);
    if (additionalSecret) {
        secrets.push(additionalSecret);
    }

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

function redactKnownSecretRepresentations(value: string, additionalSecret?: string): string {
    const representations = getSecretRepresentations(additionalSecret)
        .sort((left, right) => right.length - left.length);
    return representations.reduce(
        (redacted, representation) => redacted.split(representation).join('***'),
        value);
}

export function registerTransformedSecretAliases(
    transform: (value: string) => string,
    additionalSecret?: string,
    displayedText?: string,
    additionalRepresentations?: (secret: string) => string[]
): Set<string> {
    const registered = new Set<string>();
    if (!isLogSanitizationEnabled()) {
        return registered;
    }

    for (const representation of getSecretRepresentations(additionalSecret, additionalRepresentations)) {
        if (displayedText !== undefined &&
            !displayedText.includes(representation)) {
            continue;
        }
        const transformed = transform(representation);
        if (transformed !== representation && !registered.has(transformed)) {
            tl.command('task.setsecret', {}, transformed);
            registered.add(transformed);
        }
    }
    return registered;
}

export function sanitizeForLoggingCommandIfEnabled<T>(value: T, additionalSecret?: string): T | string {
    if (!isLogSanitizationEnabled() || value === null || value === undefined) {
        return value;
    }
    const text = String(value);
    const sanitized = text.replace(vsoCommandPattern, '#vso[');
    if (sanitized === text) {
        return sanitized;
    }
    registerTransformedSecretAliases(
        secret => secret.replace(vsoCommandPattern, '#vso['),
        additionalSecret,
        text);
    return redactKnownSecretRepresentations(text, additionalSecret)
        .replace(vsoCommandPattern, '#vso[');
}
