import { createRunner } from './L0Common';

// The proxy settings that the agent passes to a task, and the older way of the environment, which they replace.
createRunner({
    inputs: { buildType: 'current', downloadType: 'single', artifactName: 'drop' },
    variables: {
        'Agent.ProxyUrl': ' http://proxy.contoso.com:8888 ',
        'Agent.ProxyUsername': 'proxyuser',
        'Agent.ProxyPassword': 'proxypass',
        'Agent.ProxyBypassList': JSON.stringify(['*\\.corp\\.local', 'dev\\.azure\\.com']),
        VSTS_HTTP_PROXY: 'http://ignored.contoso.com:3128'
    }
}).run();
