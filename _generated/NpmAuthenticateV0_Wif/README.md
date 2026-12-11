# npm authenticate

By default, `npmAuthenticate@0` adds credentials to `workingFile` and restores
the original file post-job. Existing pipelines retain this behavior.

Both modes share credential replacement and insertion logic. Default mode
retains its legacy host/path substring matching and override warnings; user
mode replaces only authentication settings at the exact normalized registry
scope, preserving other scopes and non-authentication settings.

## Opt in to user configuration authentication

Set `useUserConfig: true` to leave `workingFile` unchanged and write
credentials to a task-generated user npm config at
`$(Agent.TempDirectory)/npmAuthenticate-user/.npmrc`. The task reads registries
from `workingFile`, writes only the default and scoped registry settings that it
authenticates along with their credentials, and sets `NPM_CONFIG_USERCONFIG`
for later steps in the same job. Existing user settings are not copied, and the
original user and global configuration files are not modified.

The file is not locked down. Use `npm config set` in later steps to add other
user-level settings. Later runs of the task in the same job update this file:
they replace the registry setting and authentication for a registry that is
already present and append registries that are not.

The agent deletes the file when it cleans `Agent.TempDirectory` after the job's
steps, including post-job steps, and again before the next job on that agent
starts. The task therefore performs no post-job cleanup in this mode. If the
agent is terminated abruptly, the file remains until the next job starts.

On a Windows agent, with registry mappings in the project's `.npmrc`:

```yaml
steps:
- task: npmAuthenticate@0
  inputs:
    workingFile: '$(Build.SourcesDirectory)\.npmrc'
    useUserConfig: true

- pwsh: npm ci
  workingDirectory: '$(Build.SourcesDirectory)'
```

`workingFile` remains required for registry discovery. Existing
`customEndpoint` and WIF credential-selection rules still apply. Feed access
permissions are unchanged.

## Before opting in

- Project settings outrank user settings, and user settings outrank global
  settings. Expired project credentials may break authentication that succeeds
  in default mode. Correct conflicting entries securely or retain default mode.
- Only registry settings with valid `http` or `https` URLs and generated
  authentication settings are written. Other project settings are never
  copied. Unsupported registry settings are skipped, and malformed
  authentication causes an explicit failure.
- Do not pass `--userconfig` or override `NPM_CONFIG_USERCONFIG` afterward
  when expecting task credentials.
- Authenticate separately in each job. Other package managers and separately
  launched containers are not guaranteed to inherit or honor this configuration.
- Do not print, cache, or publish the generated file. Keeping secrets outside
  the checkout does not encrypt them or hide them from the agent account.

Prefer one authentication mode per job; legacy project credentials take
precedence when modes are mixed.
