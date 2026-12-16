import * as path from 'path';
import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as mt from 'azure-pipelines-task-lib/mock-task';
import * as tl from 'azure-pipelines-task-lib/task';
import { TestData, TestEnvVars } from './TestConstants';

const root = process.env[TestEnvVars.tempUserConfigTestRoot];
const tr = new tmrm.TaskMockRunner(path.join(__dirname, 'TempUserConfigScenario.js'));
process.env.AGENT_TEMPDIRECTORY = root;
process.env.SYSTEM_JOBID = TestData.tempUserConfigJobId;
process.env.SYSTEM_JOBATTEMPT = '1';
delete process.env.npm_config_userconfig;
process.env.NPM_CONFIG_USERCONFIG = path.join(root, 'original.npmrc');

tr.registerMock('azure-pipelines-task-lib/task', {
    ...mt,
    loc: tl.loc,
    setResourcePath: tl.setResourcePath,
    execSync: () => {
        throw new Error('Temporary user configuration must not invoke external tools');
    }
});
tr.run(true);
