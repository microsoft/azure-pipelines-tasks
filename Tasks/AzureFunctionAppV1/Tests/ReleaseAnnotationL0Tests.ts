import { addReleaseAnnotation } from '../operations/ReleaseAnnotationUtility';

const azureAppService: any = {
    getApplicationSettings: async () => ({
        properties: {
            APPINSIGHTS_INSTRUMENTATIONKEY: '00000000-0000-0000-0000-000000000000'
        }
    })
};

addReleaseAnnotation({} as any, azureAppService, true);
