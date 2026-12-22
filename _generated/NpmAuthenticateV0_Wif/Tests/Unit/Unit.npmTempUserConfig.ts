import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ini from 'ini';
import { mergeTempUserConfig } from '../../npmTempUserConfig';
import { getRegistriesFromNpmrc } from '../../npmauthutils';

describe('NpmAuthenticateV0 Unit - temporary user configuration', function () {
    const url = 'https://registry.example/feed/';
    const token = { url, auth: '//registry.example/feed/:_authToken=new-token', rawValues: ['new-token'] };

    it('matches exact auth keys including npm slashless keys without confusing other scopes', function () {
        const source = [
            '//registry.example:8443/feed:_authToken=replace-token',
            '//registry.example/feed/:_authToken=default-port-token',
            '//registry.example:8443/:_authToken=parent-token',
            '//registry.example:8443/feeds/:_authToken=sibling-token',
            '//registry.example:8443/feed/:custom-setting=keep-setting'
        ];
        const entry = {
            url: 'https://registry.example:8443/feed/',
            auth: '//registry.example:8443/feed/:_authToken=new-token',
            rawValues: ['new-token']
        };
        const result = mergeTempUserConfig(source.join(os.EOL), [entry]);
        assert.deepStrictEqual(result.split(os.EOL), [source[1], source[2], source[3], source[4], entry.auth, '']);
    });

    it('preserves an explicit HTTPS default port when refreshing an unported scope', function () {
        const existing = '//registry.example:443/feed/:_authToken=port-token';

        assert.deepStrictEqual(
            mergeTempUserConfig(existing, [token]).split(os.EOL),
            [existing, token.auth, '']
        );
    });

    it('replaces authentication for HTTP on port 443 without leaving a duplicate', function () {
        const entry = {
            url: 'http://registry.example:443/feed/',
            auth: '//registry.example:443/feed/:_authToken=new-token',
            rawValues: ['new-token']
        };
        const existing = '//registry.example:443/feed/:_authToken=old-token';

        assert.deepStrictEqual(
            mergeTempUserConfig(existing, [entry]).split(os.EOL),
            [entry.auth, '']
        );
    });

    it('refreshes only exact-scope authentication, preserving mappings and other user settings', function () {
        const source = [
            '# user comment',
            'proxy=${PROXY_URL}',
            'registry=https://user.example/',
            '@team:registry=https://team.example/',
            '//registry.example/other/:_authToken=keep-token'
        ];
        const existing = [
            ...source,
            '//registry.example/feed:username=old-user',
            '//registry.example/feed/:_password=old-password',
            '//registry.example/feed/:_authToken=old-token',
            ''
        ].join('\n');
        assert.deepStrictEqual(mergeTempUserConfig(existing, [token]).split(os.EOL), [...source, token.auth, '']);
    });

    it('replaces token authentication with username/password authentication', function () {
        const auth = '//registry.example/feed/:username=user\n'
            + '//registry.example/feed/:_password=cGFzcw==\n'
            + '//registry.example/feed/:always-auth=true';
        const result = ini.parse(mergeTempUserConfig(token.auth, [{ url, auth, rawValues: ['user'] }]));
        assert.strictEqual(result['//registry.example/feed/:_authToken'], undefined);
        assert.strictEqual(result['//registry.example/feed/:username'], 'user');
        assert.strictEqual(result['//registry.example/feed/:_password'], 'cGFzcw==');
    });

    it('rejects INI sections instead of adding entries inside a section', function () {
        assert.throws(() => mergeTempUserConfig('[section]\nkey=value', [token]));
    });

    const smuggledToken = 'x\n//registry.example/feed/:_password=c211Z2dsZWQ=';
    for (const [name, credential] of [
        ['newline-injected settings', { url, auth: `${token.auth}\nscript-shell=evil`, rawValues: [] }],
        ['carriage-return-injected settings', { url, auth: `${token.auth}\rscript-shell=evil`, rawValues: [] }],
        ['authentication for another registry', { url, auth: '//other.example/:_authToken=x', rawValues: [] }],
        ['unsupported authentication keys', { url, auth: '//registry.example/feed/:script-shell=evil', rawValues: [] }],
        ['empty authentication', { url, auth: '', rawValues: [] }],
        ['raw values that serialize to another same-scope line', {
            url,
            auth: `//registry.example/feed/:_authToken=${smuggledToken}`,
            rawValues: [smuggledToken]
        }],
        ['raw values containing a carriage return', { url, auth: token.auth, rawValues: ['new\r-token'] }]
    ] as const) {
        it(`rejects ${name}`, function () {
            assert.throws(() => mergeTempUserConfig('', [credential]), /single, valid npm setting/i);
        });
    }

    it('discovers normalized registry URLs without writing back in read-only mode', function () {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-user-unit-'));
        const file = path.join(directory, '.npmrc');
        try {
            const original = [
                'registry=https://registry.example/feed',
                '@team:registry=https://team.example/',
                '@bad:registry=file:///etc/',
                'script-shell=evil',
                'node-options=--require=evil.js'
            ].join('\n');
            fs.writeFileSync(file, original);
            const expected = [url, 'https://team.example/', 'file:///etc/'];
            assert.deepStrictEqual(getRegistriesFromNpmrc(file, 'readOnly'), expected);
            assert.strictEqual(fs.readFileSync(file, 'utf8'), original);
            assert.deepStrictEqual(getRegistriesFromNpmrc(file), expected);
            const parsed = ini.parse(fs.readFileSync(file, 'utf8'));
            assert.strictEqual(parsed.registry, url);
            assert.strictEqual(parsed['script-shell'], 'evil');
            assert.strictEqual(parsed['node-options'], '--require=evil.js');
        } finally {
            fs.unlinkSync(file);
            fs.rmdirSync(directory);
        }
    });
});
