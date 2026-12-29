import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');

const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'azurewebappsettings.js'));

tr.setInput('ConnectedServiceName', 'AzureRMSpn');
tr.setInput('appName', process.env['APPSERVICESETTINGS_TEST_APP_NAME']);
tr.setInput('appSettings', '[]');

tr.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-endpoint', {
    AzureRMEndpoint: class {
        async getEndpoint() {
            return {};
        }
    },
    dispose: () => { }
});

tr.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-resource', {
    Resources: class {
        async getResources() {
            return [];
        }
    }
});

tr.run();
