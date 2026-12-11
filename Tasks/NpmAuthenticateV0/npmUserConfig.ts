import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as ini from 'ini';
import * as tl from 'azure-pipelines-task-lib/task';
import { NpmrcCredential } from './npmrcCredential';
import { NpmrcRegistrySetting, toNerfDart } from './npmauthutils';

export const userConfigDirectoryName = 'npmAuthenticate-user';
const selectionVariable = 'NPM_CONFIG_USERCONFIG';

// Only default and scoped registry settings are copied; all other project settings are ignored.
const registryKeyPattern = /^(@[a-z0-9~-][a-z0-9._~-]*:)?registry$/i;
// Reject characters that ini treats as comments, quoting, escapes, or env expansion.
const registryUrlPattern = /^https?:\/\/[^\s;#"'`\\$]+$/i;
const authLinePattern = /^(\/\/[^\s=;#]+):(_auth|_authToken|username|_password|email|always-auth)=[^\r\n]*$/;
const authKeys = new Set(['_auth', '_authToken', 'username', '_password', 'email', 'always-auth']);

// Use a fixed path so later steps in the job update the same file.
function getUserConfigPath(): string {
    const tempDirectory = tl.getVariable('Agent.TempDirectory');
    if (!tempDirectory) {
        throw new Error(tl.loc('Error_UserConfigTempDirectory'));
    }
    return path.join(tempDirectory, userConfigDirectoryName, '.npmrc');
}

function isValidRegistrySetting(setting: NpmrcRegistrySetting): boolean {
    if (!registryKeyPattern.test(setting.key) || !registryUrlPattern.test(setting.url)) {
        return false;
    }
    try {
        new URL(setting.url);
        return true;
    } catch {
        return false;
    }
}

// Limit generated authentication to single-line auth settings scoped to the credential's registry.
function validateCredentialLines(lines: string[], expectedScope: string): void {
    const entries = lines.filter(line => line !== '');
    if (entries.length === 0 || entries.some(line => authLinePattern.exec(line)?.[1] !== expectedScope)) {
        throw new Error(tl.loc('Error_UserConfigInvalidEntry'));
    }
}

function isCredentialLineForScope(line: string, scope: string): boolean {
    return Object.keys(ini.parse(line)).some(key => {
        const separator = key.lastIndexOf(':');
        if (separator < 0 || !authKeys.has(key.slice(separator + 1))) {
            return false;
        }
        const prefix = key.slice(0, separator);
        return prefix.startsWith('//') && toNerfDart(`https:${prefix}`) === scope;
    });
}

function isSettingLine(line: string, key: string): boolean {
    return Object.keys(ini.parse(line)).includes(key);
}

// Replace registry settings and authentication for each registry while preserving other user-config lines.
export function mergeUserConfig(
    contents: string,
    settings: NpmrcRegistrySetting[],
    credentials: NpmrcCredential[]
): string {
    let lines = contents ? contents.split(/\r?\n/) : [];
    if (lines.some(line => /^\s*\[/.test(line))) {
        throw new Error(tl.loc('Error_UserConfigSections'));
    }
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    for (const setting of settings) {
        if (!isValidRegistrySetting(setting)) {
            throw new Error(tl.loc('Error_UserConfigInvalidEntry'));
        }
        lines = lines.filter(line => !isSettingLine(line, setting.key));
        lines.push(`${setting.key}=${setting.url}`);
    }
    for (const credential of credentials) {
        const scope = toNerfDart(credential.url);
        const authLines = credential.auth.split(/\r?\n/);
        validateCredentialLines(authLines, scope);
        lines = lines.filter(line => !isCredentialLineForScope(line, scope));
        lines.push(...authLines);
    }
    return lines.join(os.EOL) + os.EOL;
}

function readExistingUserConfig(configPath: string): string {
    let stats: fs.Stats;
    try {
        stats = fs.lstatSync(configPath);
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return '';
        }
        throw error;
    }
    if (!stats.isFile()) {
        throw new Error(tl.loc('Error_UserConfigNotFile', configPath));
    }
    return fs.readFileSync(configPath, 'utf8');
}

// Create or update the task-generated user config and select it for subsequent job steps.
export function saveAndActivateUserConfig(registrySettings: NpmrcRegistrySetting[], credentials: NpmrcCredential[]): void {
    const configPath = getUserConfigPath();
    const authenticatedScopes = new Set(credentials.map(credential => toNerfDart(credential.url)));
    const settings = registrySettings.filter(setting => {
        if (isValidRegistrySetting(setting)) {
            return true;
        }
        tl.debug(tl.loc('Debug_UserConfigRegistrySettingSkipped'));
        return false;
    })
        .filter(setting => authenticatedScopes.has(toNerfDart(setting.url)));
    const contents = mergeUserConfig(readExistingUserConfig(configPath), settings, credentials);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    // The mode applies only on creation and grants the agent account read and write access.
    fs.writeFileSync(configPath, contents, { mode: 0o600 });
    tl.setVariable(selectionVariable, configPath);
    tl.warning(tl.loc('Warning_UserConfigPrecedence'));
}
