import { addReleaseAnnotation } from '../operations/ReleaseAnnotationUtility';

const azureAppService: any = {
    getApplicationSettings: async () => ({
        properties: {
            APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://example.invalid/'
        }
    })
};

addReleaseAnnotation({} as any, azureAppService, true);
