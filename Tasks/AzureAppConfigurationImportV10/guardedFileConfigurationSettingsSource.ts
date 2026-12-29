import * as tl from "azure-pipelines-task-lib/task";
import { FeatureFlagValue, SecretReferenceValue, SetConfigurationSettingParam } from "@azure/app-configuration";
import { ArgumentError } from "@azure/app-configuration-importer";
import { FileConfigurationSettingsSource } from "@azure/app-configuration-importer-file-source";

type ImportSetting = SetConfigurationSettingParam<string | FeatureFlagValue | SecretReferenceValue>;

/**
 * Rejects keys that are inherited Object.prototype members, such as "__proto__" or "constructor".
 *
 * AppConfigurationImporter indexes settings by key in a plain object, which does not support these keys.
 */
export class GuardedFileConfigurationSettingsSource extends FileConfigurationSettingsSource {

    public async GetConfigurationSettings(): Promise<ImportSetting[]> {

        const settings: ImportSetting[] = await super.GetConfigurationSettings();

        for (const setting of settings) {

            if (setting.key in Object.prototype) {

                throw new ArgumentError(tl.loc("ReservedKeyNotSupported", setting.key));
            }
        }

        return settings;
    }
}
