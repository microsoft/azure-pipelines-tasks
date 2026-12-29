import assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import * as tl from 'azure-pipelines-task-lib/task';
import { createTokenCredential, resolveServiceEndpointCredential } from '../../npmrcCredential';
import { normalizeRegistry, toNerfDart } from '../../npmauthutils';

describe('NpmAuthenticateV0 Unit - npmrcCredential', function () {
    const originalGetEndpointAuthorization = (tl as any).getEndpointAuthorization;
    const originalGetEndpointUrl = (tl as any).getEndpointUrl;
    const endpointId = 'UnitEndpoint';

    before(function () {
        tl.setResourcePath(path.join(__dirname, '..', '..', 'task.json'));
    });

    afterEach(function () {
        (tl as any).getEndpointAuthorization = originalGetEndpointAuthorization;
        (tl as any).getEndpointUrl = originalGetEndpointUrl;
    });

    it('rejects leading and embedded line breaks in a token', function () {
        const url = 'https://registry.example.com/npm/';
        for (const token of ['\ntoken', 'to\rken', 'to\nken']) {
            assert.throws(() => createTokenCredential(url, token, toNerfDart), /single, valid npm setting/i);
        }
    });

    it('throws when endpoint auth is missing', async () => {
        (tl as any).getEndpointAuthorization = () => {
            throw new Error('missing auth');
        };
        (tl as any).getEndpointUrl = () => 'https://registry.example.com/npm';

        try {
            await resolveServiceEndpointCredential(endpointId, normalizeRegistry, toNerfDart);
            assert.fail('Expected resolveServiceEndpointCredential to throw');
        } catch (error) {
            assert(String(error).includes('service connection'),
                `Expected error about service connection, got: ${error}`);
        }
    });

    it('throws when endpoint url is missing', async () => {
        (tl as any).getEndpointAuthorization = () => ({
            scheme: 'UsernamePassword',
            parameters: { username: 'u', password: 'p' }
        });
        (tl as any).getEndpointUrl = () => {
            throw new Error('missing url');
        };

        try {
            await resolveServiceEndpointCredential(endpointId, normalizeRegistry, toNerfDart);
            assert.fail('Expected resolveServiceEndpointCredential to throw');
        } catch (error) {
            assert(String(error).includes('URL for the service connection'),
                `Expected error about service connection URL, got: ${error}`);
        }
    });

    it('throws for unsupported auth scheme', async () => {
        (tl as any).getEndpointAuthorization = () => ({
            scheme: 'Certificate',
            parameters: {}
        });
        (tl as any).getEndpointUrl = () => 'https://registry.example.com/npm';

        try {
            await resolveServiceEndpointCredential(endpointId, normalizeRegistry, toNerfDart);
            assert.fail('Expected resolveServiceEndpointCredential to throw');
        } catch (error) {
            assert(String(error).includes('Unsupported auth scheme'));
        }
    });

    it('trims the username and email but preserves every password byte in basic auth', async () => {
        const password = 'mypassword \r\n';
        (tl as any).getEndpointAuthorization = () => ({
            scheme: 'UsernamePassword',
            parameters: {
                username: 'myuser \r\n',
                password
            }
        });
        (tl as any).getEndpointUrl = () => 'https://registry.example.com/npm';

        const credential = await resolveServiceEndpointCredential(endpointId, normalizeRegistry, toNerfDart);

        assert.strictEqual(credential.url, 'https://registry.example.com/npm/');
        const scope = '//registry.example.com/npm/';
        assert.deepStrictEqual(credential.auth.split(os.EOL), [
            `${scope}:username=myuser`,
            `${scope}:_password=${Buffer.from(password).toString('base64')}`,
            `${scope}:email=myuser`,
            `${scope}:always-auth=true`
        ]);
    });

    it('rejects embedded line breaks in a basic-auth username', async () => {
        (tl as any).getEndpointAuthorization = () => ({
            scheme: 'UsernamePassword',
            parameters: { username: 'my\nuser', password: 'mypassword' }
        });
        (tl as any).getEndpointUrl = () => 'https://registry.example.com/npm';

        await assert.rejects(resolveServiceEndpointCredential(endpointId, normalizeRegistry, toNerfDart),
            /single, valid npm setting/i);
    });
});
