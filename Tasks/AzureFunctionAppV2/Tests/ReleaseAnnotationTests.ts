import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');

const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(path.join(__dirname, 'ReleaseAnnotationL0Tests.js'));

tr.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-appinsights', {
    ApplicationInsightsResources: class {
        async list() {
            return [{
                id: '/subscriptions/sub/resourceGroups/rg/providers/microsoft.insights/components/ai',
                name: process.env['APPINSIGHTS_TEST_RESOURCE_NAME']
            }];
        }
    },
    AzureApplicationInsights: class {
        async addReleaseAnnotation() { }
    }
});

tr.run();