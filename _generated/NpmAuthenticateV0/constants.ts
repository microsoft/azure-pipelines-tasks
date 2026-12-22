export const NpmAuthenticateTaskInput = {
    WorkingFile: 'workingFile',
    UseTempUserConfig: 'useTempUserConfig',
    CustomEndpoint: 'customEndpoint'
} as const;

export const AutoEnabledTempUserConfigTaskVariable = 'NPM_AUTHENTICATE_AUTO_ENABLED_TEMP_USER_CONFIG';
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
