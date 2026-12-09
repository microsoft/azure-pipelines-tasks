import tl = require('azure-pipelines-task-lib');

export let TestEnvVars = {
    operatingSystem: "__operating_system__",
    containerType: "__container_type__",
    command: "__command__",
    useConfigurationFile: "__useConfigurationFile__",
    configuration: "__configuration__",
    arguments: "__arguments__",
    namespace: "__namespace__",
    secretType: "__secretType__",
    secretArguments: "__secretArguments__",
    secretName: "__secretName__",
    forceUpdate: "__forceUpdate__",
    configMapName: "__configMapName__",
    forceUpdateConfigMap: "__forceUpdateConfigMap__",
    useConfigMapFile: "__useConfigMapFile__",
    configMapFile: "__configMapFile__",
    configMapArguments: "__configMapArguments__",
    versionOrLocation: "__versionOrLocation__",
    versionSpec: "__versionspec__",
    checkLatest: "__checkLatest__",
    specifyLocation: "__specifyLocation__",
    outputFormat: "__outputFormat__",
    kubectlOutput: "__kubectlOutput__"
};

export let OperatingSystems = {
    Windows: "Windows",
    Other: "Other"
};

export let Commands = {
    apply: "apply",
    create: "create",
    delete: "delete",
    exec: "exec",
    expose: "expose",
    get: "get",
    logs: "logs",
    run: "run",
    set: "set",
    top: "top"
};

export let isKubectlPresentOnMachine = "true"; 
export let endpointAuthorizationType = "Kubeconfig";

// Inert logging-command sentinels for the kubectl output-handling tests. Tests must never print them,
// because the CI agent also parses test output for logging commands.
export const SyntheticMarkerPrefix = "SYNTHETIC_MARKER_";

export function syntheticMarker(id: string): string {
    return "##vso[task.setvariable variable=" + SyntheticMarkerPrefix + id + "]synthetic";
}

export const KubectlOutputVariable = "KUBECTL_TEST_OUTPUT";
export const KubectlOutputWithMarker = "{\"usage\": \"100%\",\n\"note\": \"" + syntheticMarker("OUTPUT") + "\"}";

export let ContainerTypes = {
    AzureContainerRegistry: "Azure Container Registry",
    ContainerRegistry: "Container Registry"
}

/**
 * Formats the given path to be appropriate for the operating system.
 * @param canonicalPath A non-rooted path using a forward slash (/) as a directory separator.
 */
export function formatPath(canonicalPath: string) {
    if (process.env[TestEnvVars.operatingSystem] === OperatingSystems.Windows) {
        return "F:\\" + canonicalPath.replace('/', '\\');
    } else {
        return "/" + canonicalPath;
    }
};