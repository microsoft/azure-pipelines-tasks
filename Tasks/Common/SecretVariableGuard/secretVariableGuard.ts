import * as tl from 'azure-pipelines-task-lib/task';

export interface GuardedVariable {
    /** Value the task should use. */
    value: string | undefined;
    /** True when a secret pipeline variable with this name exists. */
    isSecret: boolean;
}

function normalizeVariableName(name: string): string {
    return name.replace(/\./g, '_').replace(/ /g, '_').toUpperCase();
}

export function isSecretVariable(name: string): boolean {
    const normalizedName = normalizeVariableName(name);
    return tl.getVariables().some(variable => variable.secret && normalizeVariableName(variable.name) === normalizedName);
}

/**
 * Reads a variable that a task uses as a file path or a tool location.
 * Other tasks can create secret variables with arbitrary names (for example, from Azure Key Vault secrets),
 * so a secret variable with this name is ignored and the value is taken from the agent environment instead.
 * The check is skipped when the pipeline feature disableCheckFeature is enabled.
 */
export function getNonSecretVariable(name: string, disableCheckFeature: string, ignoredWarningLocKey: string): GuardedVariable {
    const isSecret = isSecretVariable(name);
    if (isSecret && !tl.getPipelineFeature(disableCheckFeature)) {
        tl.warning(tl.loc(ignoredWarningLocKey));
        return { value: process.env[normalizeVariableName(name)], isSecret };
    }

    return { value: tl.getVariable(name), isSecret };
}
