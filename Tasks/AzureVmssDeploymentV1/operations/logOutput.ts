import tl = require('azure-pipelines-task-lib/task');
import { emitTelemetry } from 'azure-pipelines-tasks-utility-common/telemetry';

export const LegacyLogOutputEnabled = 'AzureVmssDeployment.LegacyLogOutputEnabled';

const TaskName = 'AzureVmssDeploymentV1';

// The agent honors these prefixes anywhere in an output line, so they are matched without anchors.
// "#+" neutralizes runs such as "####vso[" in a single pass.
const commandPrefixPattern = /#+vso\[/gi;
const formattingPrefixPattern = /#+\[/g;
const lineBreakPattern = /[\r\n]+/g;

const unsupportedInputPattern = /#vso\[|[\r\n]/i;

export interface InputToCheck {
    name: string;
    value: string;
}

let legacyLogOutputEnabled: boolean | undefined;

// Read once per task run. A failed lookup keeps the default (current) behavior.
export function isLegacyLogOutputEnabled(): boolean {
    if (legacyLogOutputEnabled === undefined) {
        try {
            legacyLogOutputEnabled = tl.getPipelineFeature(LegacyLogOutputEnabled);
        } catch (error) {
            tl.debug(`Unable to read pipeline feature ${LegacyLogOutputEnabled}: ${error}`);
            legacyLogOutputEnabled = false;
        }
    }

    return legacyLogOutputEnabled;
}

// Used by tests to read the feature again.
export function resetLegacyLogOutputEnabled(): void {
    legacyLogOutputEnabled = undefined;
}

export function neutralizeLogText(text: string, keepLineBreaks: boolean = false): string {
    if (!text) {
        return text;
    }

    const result = text
        .replace(commandPrefixPattern, '#vso[')
        .replace(formattingPrefixPattern, '#[');

    // Line breaks become a space (not an empty string) so split prefixes cannot be rejoined.
    return keepLineBreaks ? result : result.replace(lineBreakPattern, ' ');
}

export function formatForLog(message: string, keepLineBreaks: boolean = false): string {
    return isLegacyLogOutputEnabled() ? message : neutralizeLogText(message, keepLineBreaks);
}

export function containsUnsupportedText(value: string): boolean {
    return !!value && unsupportedInputPattern.test(value);
}

// Some dependencies print input values directly, so unsupported values are rejected before they are used.
export function validateInputsForLogOutput(inputs: InputToCheck[]): void {
    if (isLegacyLogOutputEnabled() || inputs.length === 0) {
        return;
    }

    const rejected = inputs.filter(input => containsUnsupportedText(input.value)).map(input => input.name);
    emitTelemetry('TaskHub', TaskName, {
        event: 'InputValidationForLogOutput',
        rejectedInputCount: rejected.length
    });

    if (rejected.length > 0) {
        throw tl.loc("InputContainsUnsupportedText", rejected[0]);
    }
}
