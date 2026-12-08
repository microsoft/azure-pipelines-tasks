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
        private name: string;
        constructor(endpoint: any, resourceGroupName: string, name: string) {
            this.name = name;
        }
        async addReleaseAnnotation() {
            if (process.env['APPINSIGHTS_TEST_ANNOTATION_FAIL'] === 'true') {
                throw new Error(`Failed to update Application Insights for resource '${this.name}'. Error: Forbidden`);
            }
        }
    }
});

tr.run();