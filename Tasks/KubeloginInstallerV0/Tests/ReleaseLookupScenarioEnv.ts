// Imported first by ReleaseLookupL0Runner: task-lib reads inputs and endpoint secrets once, when it first loads,
// and writes its vault key into the agent temp directory at that time.
import fs = require('fs');

import {
  FEATURE_ENVIRONMENT_VARIABLE,
  FIXED_NOW_MS,
  GITHUB_CONNECTION_ID,
  SCENARIO_VARIABLE,
  getScenarioPaths,
  getScenarios
} from './ReleaseLookupScenarios';

Date.now = () => FIXED_NOW_MS;

const scenarioName: string = process.env[SCENARIO_VARIABLE] || '';
const scenario = getScenarios()[scenarioName];
if (!scenario) {
  throw new Error(`Unknown release lookup scenario: ${scenarioName}`);
}

function setOrDelete(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

const paths = getScenarioPaths(scenarioName);
fs.rmSync(paths.root, { recursive: true, force: true });
fs.mkdirSync(paths.toolsDirectory, { recursive: true });
fs.mkdirSync(paths.tempDirectory, { recursive: true });

process.env['AGENT_TOOLSDIRECTORY'] = paths.toolsDirectory;
process.env['AGENT_TEMPDIRECTORY'] = paths.tempDirectory;
process.env['AGENT_ISSELFHOSTED'] = '1';
process.env['INPUT_KUBELOGINVERSION'] = scenario.kubeloginVersion;
setOrDelete(FEATURE_ENVIRONMENT_VARIABLE, scenario.flag);
setOrDelete('USE_AUTHORIZATION_FOR_API_CALL', scenario.useAuthorizationVariable ? 'true' : undefined);

if (scenario.gitHubConnection) {
  process.env['INPUT_GITHUBCONNECTION'] = GITHUB_CONNECTION_ID;
  process.env[`ENDPOINT_AUTH_${GITHUB_CONNECTION_ID}`] = JSON.stringify(scenario.gitHubConnection);
} else {
  delete process.env['INPUT_GITHUBCONNECTION'];
}
