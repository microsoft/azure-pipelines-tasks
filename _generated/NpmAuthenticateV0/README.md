# npm authenticate

By default, `npmAuthenticate@0` adds credentials to `workingFile` and restores
the original file post-job. Existing pipelines retain this behavior.

Both modes share credential selection. The task trims trailing whitespace from
tokens written as `_authToken`, usernames, and email values, and rejects any
remaining line breaks in those values. Passwords are encoded without trimming.
Default mode retains its legacy
host/path substring matching and override warnings; temporary user config
mode replaces only authentication settings at the exact normalized registry
scope, preserving other scopes and non-authentication settings.

## Opt in to temporary user configuration

Set `useTempUserConfig: true` to leave `workingFile` unchanged and write
credentials to a temporary user npm config at
`$(Agent.TempDirectory)\npmAuthenticate-v0\.npmrc`. The task reads registries
from `workingFile`, writes only registry-scoped credentials, and sets
`NPM_CONFIG_USERCONFIG` for later steps in the same job. It does not copy
`registry` or `@scope:registry` mappings. Project commands still use their
project mappings; commands that do not read the project config can select a
registry explicitly or use a mapping you set. Existing user settings are not
copied, and the original user and global configuration files are not modified.

The file remains editable. Use `npm config set --location=user` in later steps
to add user settings, including registry mappings. Later runs of the task in the
same job attempt replace authentication only for the registry scopes they
authenticate, preserving other settings and credentials.

After a step enables temporary user configuration, the task sets a non-secret
job variable so later `npmAuthenticate` steps in the same job attempt keep using
it even if `useTempUserConfig` is omitted or set to `false`, or the temporary
directory is deleted. A leftover directory alone does not enable temporary
mode. If a project-mode step ran first, the task warns: credentials
already written to a project `.npmrc` can take precedence over temporary user
credentials until post-job cleanup restores the project file. To avoid mixing
modes, set `useTempUserConfig: true` on the first `npmAuthenticate` step (or on
every step). Temporary user configuration cannot be turned off later in the same
job attempt; to return to default mode, authenticate in a separate job.

The task records the job attempt and the identity of the `.npmrc` it creates in
a `.job` file in the same directory. Later runs edit that file in place and fail
if it was replaced, linked, or redirected, or if the directory belongs to another
job attempt. If the directory was deleted, or the file was deleted and only
`.job` remains, the task recreates the directory and file as on first use.

On Linux and macOS, the task uses owner-only permissions (`0700` for the
directory and `0600` for the file). On Windows, the task does not set or verify
an ACL. The directory and file inherit their permissions from
`Agent.TempDirectory`, and the task assumes those permissions are sufficient.
The agent creates `Agent.TempDirectory` with the permissions it inherits from
the agent's work folder, so configure the agent so unrelated accounts cannot
read or modify files there.

Run npm under the same OS account as the task, including in container steps.
The task's telemetry records when the operating system denies access to
`Agent.TempDirectory`, the task's directory, or its files, without paths or
error text. It also records whether temp mode was enabled automatically and
whether mixed modes were detected.

The agent deletes the file when it cleans `Agent.TempDirectory` after the job's
steps, including post-job steps, and again before the next job on that agent
starts. Steps that used temp mode skip post-job restoration of the project
`.npmrc`; earlier project-mode steps still restore their backups. If the agent
is terminated abruptly, the temporary file remains until the next job starts.

## Temporary user configuration execution flow

The sequence below shows mode selection, credential collection, use by later
steps, and cleanup. Temporary mode is selected when the input is enabled or a
previous `npmAuthenticate` step in the same job enabled it.

```mermaid
sequenceDiagram
    participant Job as Pipeline job
    participant Auth as npmAuthenticate
    participant Project as workingFile (.npmrc)
    participant Temp as npmTempUserConfig
    participant Disk as Agent.TempDirectory
    participant Npm as Later npm step
    participant Cleanup as Post-job cleanup
    participant Agent as Build agent

    Job->>Auth: Run with useTempUserConfig input
    Auth->>Job: Read job temp-mode variable
    Auth->>Auth: Select temp mode if input or job flag is true
    alt Temp mode
        Auth->>Job: Set job temp-mode and skip-project-restore variables
        Auth->>Project: Read registry mappings (read-only)
        Auth->>Auth: Resolve internal, external, and federated credentials
        Auth->>Temp: Save and activate credentials
        Temp->>Disk: Validate, create, update, or recreate temp config
        Disk-->>Temp: Config file identity
        Temp->>Job: Set NPM_CONFIG_USERCONFIG
        Temp-->>Auth: Save complete
        Auth-->>Job: Warn about npm config precedence
    else Project mode
        Auth->>Project: Back up and add credentials
    end

    Job->>Npm: Run a later step
    Npm->>Project: Read project config if applicable
    Npm->>Disk: Read selected user config in temp mode
    Note over Project,Disk: Project settings take precedence over user settings.

    opt Another npmAuthenticate step in this job
        Job->>Auth: Run next task step
        Auth->>Job: Inherit temp mode from the job variable
        Auth->>Project: Read registry mappings
        Auth->>Temp: Refresh credentials for authenticated scopes
        Temp->>Disk: Update the checked config file
    end

    Job->>Cleanup: Run npmAuthenticate post-job handler
    Cleanup->>Cleanup: Check skip-project-restore task variable
    alt Temp mode
        Cleanup-->>Cleanup: Skip project-file restoration
    else Project mode
        Cleanup->>Project: Restore backed-up project config
    end
    Agent->>Disk: Remove Agent.TempDirectory after the job
    Note over Cleanup,Disk: Earlier project-mode steps still restore their backups.
```

The save operation has its own filesystem decision flow:

```mermaid
flowchart TD
    A[saveAndActivateTempUserConfig] --> B[Resolve Agent.TempDirectory and job-attempt key]
    B --> C[Validate generated credentials before filesystem changes]
    C --> D[Resolve the real temp root and attempt to create the task directory]
    D -->|Created| E[Verify directory and write job marker]
    D -->|Already exists| F[Verify directory and read marker]
    F -->|Unsafe, malformed, or different job attempt| X[Fail the task]
    F --> G{Task .npmrc exists?}
    E --> H[Create .npmrc and capture its file identity]
    G -->|Yes| I[Open and verify the recorded file identity]
    I -->|Missing identity, replacement, or invalid file| X
    I --> J[Merge credentials for exact scopes; preserve other settings]
    J -->|INI sections or invalid credentials| X
    J --> K[Write through the checked file handle]
    G -->|No| L{Is .job the directory's only entry?}
    L -->|No| X
    L -->|Yes| M[Reset directory and create a fresh job marker]
    M --> H
    H --> N[Write file identity to job marker]
    K --> O[Set NPM_CONFIG_USERCONFIG and warn about precedence]
    N --> O
```

On a Windows agent, with registry mappings in the project's `.npmrc`:

```yaml
steps:
- task: npmAuthenticate@0
  inputs:
    workingFile: '$(Build.SourcesDirectory)\.npmrc'
    useTempUserConfig: true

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
- No project settings are copied. Malformed generated authentication causes an
  explicit failure.
- Do not pass `--userconfig` or override `NPM_CONFIG_USERCONFIG` afterward
  when expecting task credentials.
- Authenticate separately in each job. Other package managers and separately
  launched containers are not guaranteed to inherit or honor this configuration.
- Do not print, cache, or publish the generated file. Keeping secrets outside
  the checkout does not encrypt them or hide them from the agent account.
