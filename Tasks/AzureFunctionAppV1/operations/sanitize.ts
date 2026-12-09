import tl = require("azure-pipelines-task-lib/task");

// detect logging commands. We match #+ (not just ##) so inputs like "####vso[" are fully
// neutralized in one pass. Case-insensitive because the agent accepts any casing.
const vsoCommandPattern = /#+vso\[/gi;

// Matches one or more # followed by [ - the prefix for formatting commands such as
// ##[warning] and ##[section].
const formattingCommandPattern = /#+\[/g;

const sanitizeLogOutputDisabled = tl.getPipelineFeature("AzureFunctionAppDisableSanitizeLogOutput");

/**
 * Neutralizes Azure Pipelines logging-command prefixes in untrusted text so the agent
 * cannot interpret it as a command. Preserves the text for human readability while making
 * it invisible to the agent's command parser.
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

/** false (default) -> sanitize; true -> restore pre-fix raw logging (rollback switch). */
export function sanitizeAzureResourceNameForLog(value: string): string {
    return sanitizeLogOutputDisabled ? value : sanitizeForLoggingCommand(value);
}
