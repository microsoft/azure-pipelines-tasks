# Migrate Tasks to Node24

## Table of content

[Update `typescript`](#update-typescript)

[Update `@types/node`](#update-typesnode)

[Update `task-lib`, `tool-lib`, and `node-api`](#update-task-lib-tool-lib-and-node-api)

[Add `Node24` handler](#add-node24_1-handler)

[Retire a generated Node24 variant](#retire-a-generated-node24-variant)

[Specify `minimumAgentVersion`](#specify-minimumagentversion)

[Test the changes](#test-the-changes)

[Feedback](#feedback)

## Update `typescript`

Update `typescript` to the `^5.7.2` version in `devDependencies` in the `package.json` file and fix type errors.

```json
"devDependencies": {
    "typescript": "^5.7.2"
}
```

## Update `@types/node`

Update `@types/node` to the `^24.10.0` version in `dependencies` in the `package.json` file.

```json
"dependencies": {
    "@types/node": "^24.10.0"
}
```

If the task does not use built-in Node.JS modules (such as `fs` or `path`) directly, remove `@types/node` from the task dependencies.

## Update `task-lib`, `tool-lib`, and `node-api`

Update the following packages in `package.json` dependencies, if a task has these packages:

- `azure-pipelines-task-lib` to `^5.2.4`
- `azure-pipelines-tool-lib` to `^2.0.10`
- `azure-devops-node-api` to `^15.1.3`

```json
"dependencies": {
    "azure-pipelines-task-lib": "^5.2.4",
    "azure-pipelines-tool-lib": "^2.0.10",
    "azure-devops-node-api": "^15.1.3"
}
```

`task-lib` package uses some shared (e.g. global object) resources to operate so it may cause unexpected errors in cases when more than one version of the package is installed for a task. This happens if `task-lib` in subdependencies of the task (e.g. in some common npm packages used by the task) has a different version than in dependencies of the task itself. Same for `tool-lib` and `node-api`.

If the task uses `task-lib`, `tool-lib`, `node-api`, and some common npm packages that use these packages as well, make sure they have the same version in common npm packages as in the task itself.
As a possible solution you also can remove these package versions via the `make.json` file, for example:

```json
{
    "rm": [
        {
            "items": [
                "node_modules/any-common-npm-package/node_modules/azure-pipelines-task-lib",
                "node_modules/any-common-npm-package/node_modules/azure-pipelines-tool-lib",
                "node_modules/any-common-npm-package/node_modules/azure-devops-node-api"
            ],
            "options": "-Rf"
        }
    ]
}
```

Here is [the repo with different common npm packages](https://github.com/microsoft/azure-pipelines-tasks-common-packages) that can be used in the task.

## Add `Node24` handler

Add a new `Node24` execution handler in the `task.json` file.

> **⚠️ Deprecation Notice**: Node 6, Node 10, and Node 16 handlers are deprecated and on the end-of-life (EOL) path. We strongly encourage removing these handlers from your tasks and migrating to Node 20 or Node 24.

<table>
<tr>
<th>From</th>
<th>To</th>
</tr>
<tr>
<td>

```json
"execution": {
    "Node20_1": {
        "target": "main.js",
        "argumentFormat": ""
    }
}
```

</td>
<td>

```json
"execution": {
    "Node20_1": {
        "target": "main.js",
        "argumentFormat": ""
    },
    "Node24": {
        "target": "main.js",
        "argumentFormat": ""
    }
}
```

</td>
</tr>
</table>

## Retire a generated Node24 variant

When moving a generated Node24 variant into its base task, keep the Node24 handler and its required dependencies in the base task. Remove the task from its Node24 build config in `make-options.json`. If the task has no remaining build configs, remove its `_generated` base copy, `_Node24` copy, and version map, as well as the unused `_buildConfigs/Node24` overrides in the base task. Removing the config entry alone leaves the build picking up the old variant from `_generated`.

## Specify `minimumAgentVersion`

If several handlers are specified in the `task.json` file, the highest one will be selected from handlers that are available on the certain agent. For example, if `Node20_1` and `Node24` handlers are specified in the `task.json` file, and an old version of the agent (that is going to execute the task) has only `Node20_1` handler, then the `Node20_1` handler will be used. At the same time, the same agent will fail to execute the task if the `Node24` handler only is specified in the `task.json` file. Therefore you should specify `minimumAgentVersion`.

`minimumAgentVersion` specified in the `task.json` file will trigger [an automatic upgrade](https://docs.microsoft.com/en-us/azure/devops/pipelines/agents/agents?view=azure-devops&tabs=browser#agent-version-and-upgrades) for agents less than the specified version.


* [Agent version `4.248.0`](https://github.com/microsoft/azure-pipelines-agent/releases/tag/v4.248.0) is the first version that supports `Node20_1` handler. If you want to run the task using at least `Node20_1` handler, set `minimumAgentVersion` to `4.248.0`.

```json
"minimumAgentVersion": "4.248.0"
```

* [Agent version `4.265.1`](https://github.com/microsoft/azure-pipelines-agent/releases/tag/v4.265.1) is the first version that supports `Node24` handler. If you want to run the task using `Node24` handler for sure, set `minimumAgentVersion` to `4.265.1`.

```json
"minimumAgentVersion": "4.265.1"
```

## Test the changes

Test that the task works correctly on each execution handler specified in the `task.json` file.

How to test the changes:
* Run unit tests (they should pass on each handler specified in the `task.json` file).
* Run pipeline with the task using `Node20_1` handler (if it is specified in the `task.json` file).
* Run pipeline with the task using `Node24` handler.

To force the agent to use Node 24 handler for all Node-based tasks, set the pipeline variable / the agent environment variable `AGENT_USE_NODE24` to `true`.

## Feedback

If you run into some issues while migrating to Node 24, please create a ticket with the label `node-migration: Node24`.
