export class NpmAuthenticateTaskInput  {
    public static WorkingFile: string = 'workingFile';
    public static UseTempUserConfig: string = 'useTempUserConfig';
    public static CustomEndpoint: string = 'customEndpoint';
}

export const AutoEnabledTempUserConfigTaskVariable = 'NPM_AUTHENTICATE_AUTO_ENABLED_TEMP_USER_CONFIG';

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
