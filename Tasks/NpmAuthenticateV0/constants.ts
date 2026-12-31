export const NpmAuthenticateTaskInput = {
    WorkingFile: 'workingFile',
    UseTempUserConfig: 'useTempUserConfig',
    CustomEndpoint: 'customEndpoint'
} as const;

export const SkipProjectNpmrcRestoreTaskVariable = 'NPM_AUTHENTICATE_SKIP_PROJECT_NPMRC_RESTORE';
export const TempUserConfigEnabledVariable = 'NPM_AUTHENTICATE_TEMP_USER_CONFIG';

export enum NpmConfigState {
    Unset = 'unset',
    Empty = 'empty',
    SetAsDefault = 'setAsDefault',
    Set = 'set',
    Unknown = 'unknown'
}

export enum NpmConfigFileState {
    NotApplicable = 'notApplicable',
    ExistingFile = 'existingFile',
    MissingFile = 'missingFile',
    InvalidPath = 'invalidPath',
    Unknown = 'unknown'
}

export enum NpmConfigTelemetryPhase {
    Main = 'main',
    PostJob = 'postJob'
}
