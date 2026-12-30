import { createRunner } from './L0Common';

// The older way of the agent: the proxy in the environment, without a bypass list.
createRunner({
    inputs: { buildType: 'current', downloadType: 'single', artifactName: 'drop' },
    variables: {
        VSTS_HTTP_PROXY: ' http://legacy.contoso.com:3128 ',
        VSTS_HTTP_PROXY_USERNAME: 'legacyuser',
        VSTS_HTTP_PROXY_PASSWORD: 'legacypass'
    }
}).run();
