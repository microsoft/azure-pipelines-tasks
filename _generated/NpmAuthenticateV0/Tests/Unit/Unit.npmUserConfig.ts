import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ini from 'ini';
import { mergeUserConfig } from '../../npmUserConfig';
import { getRegistriesFromNpmrc } from '../../npmauthutils';

describe('NpmAuthenticateV0 Unit - user configuration', function () {
    const url = 'https://registry.example/feed/';
    const token = { url, auth: '//registry.example/feed/:_authToken=new-token' };
    const setting = { key: 'registry', url };

    it('matches normalized scopes without confusing ports, parent paths, or sibling paths', function () {
        const source = [
            '//REGISTRY.EXAMPLE:8443/feed:_authToken=replace-token',
            '//registry.example/feed/:_authToken=default-port-token',
            '//registry.example:8443/:_authToken=parent-token',
            '//registry.example:8443/feeds/:_authToken=sibling-token',
            '//registry.example:8443/feed/:custom-setting=keep-setting'
        ];
        const entry = {
            url: 'https://registry.example:8443/feed/',
            auth: '//registry.example:8443/feed/:_authToken=new-token'
        };
        const result = mergeUserConfig(source.join(os.EOL), [], [entry]);
        assert.deepStrictEqual(result.split(os.EOL), [...source.slice(1), entry.auth, '']);
    });

    it('adds registry settings and authentication while preserving lines written by npm config set', function () {
        const source = [
            '# user comment',
            'proxy=${PROXY_URL}',
            '//registry.example/feed/child/:_authToken=child-token',
            ''
        ].join('\n');
        const result = mergeUserConfig(source, [setting], [token]);
        for (const line of source.split('\n').filter(line => line !== '')) {
            assert(result.includes(line));
        }
        assert(result.includes(`registry=${url}`));
        assert(result.includes(token.auth));
        assert(result.endsWith(os.EOL));
    });

    it('overwrites an existing registry setting and its exact-scope authentication on later runs', function () {
        const source = [
            'registry=https://old.example/',
            '@team:registry=https://team.example/',
            '//REGISTRY.EXAMPLE/feed:username=old-user',
            '//registry.example/feed/:_password=old-password',
            '//registry.example/feed/:_authToken=old-token',
            '//registry.example/other/:_authToken=keep-token'
        ].join(os.EOL) + os.EOL;
        const result = mergeUserConfig(source, [setting], [token]);
        const parsed = ini.parse(result);
        assert.strictEqual(parsed.registry, url);
        assert.strictEqual(parsed['@team:registry'], 'https://team.example/');
        assert(!result.includes('old-'));
        assert(!result.includes('old.example'));
        assert(result.includes('keep-token'));
        assert.strictEqual(result.split(/\r?\n/).filter(line => /^registry=/.test(line)).length, 1);
    });

    it('appends a new scoped registry without altering existing registries', function () {
        const source = `registry=${url}${os.EOL}${token.auth}${os.EOL}`;
        const scoped = { key: '@team:registry', url: 'https://team.example/' };
        const result = mergeUserConfig(source, [scoped], [
            { url: scoped.url, auth: '//team.example/:_authToken=team' }
        ]);
        const parsed = ini.parse(result);
        assert.strictEqual(parsed.registry, url);
        assert.strictEqual(parsed['@team:registry'], scoped.url);
        assert.strictEqual(parsed['//registry.example/feed/:_authToken'], 'new-token');
        assert.strictEqual(parsed['//team.example/:_authToken'], 'team');
    });

    it('replaces token authentication with username/password authentication', function () {
        const auth = '//registry.example/feed/:username=user\n'
            + '//registry.example/feed/:_password=cGFzcw==\n'
            + '//registry.example/feed/:always-auth=true';
        const result = ini.parse(mergeUserConfig(token.auth, [], [{ url, auth }]));
        assert.strictEqual(result['//registry.example/feed/:_authToken'], undefined);
        assert.strictEqual(result['//registry.example/feed/:username'], 'user');
        assert.strictEqual(result['//registry.example/feed/:_password'], 'cGFzcw==');
    });

    it('rejects INI sections instead of adding entries inside a section', function () {
        assert.throws(() => mergeUserConfig('[section]\nkey=value', [setting], [token]));
    });

    for (const [name, credential] of [
        ['newline-injected settings', { url, auth: `${token.auth}\nscript-shell=evil` }],
        ['carriage-return-injected settings', { url, auth: `${token.auth}\rscript-shell=evil` }],
        ['authentication for another registry', { url, auth: '//other.example/:_authToken=x' }],
        ['unsupported authentication keys', { url, auth: '//registry.example/feed/:script-shell=evil' }],
        ['empty authentication', { url, auth: '' }]
    ] as const) {
        it(`rejects ${name}`, function () {
            assert.throws(() => mergeUserConfig('', [], [credential]));
        });
    }

    for (const [name, invalid] of [
        ['non-registry keys', { key: 'script-shell', url }],
        ['non-http URLs', { key: 'registry', url: 'file:///etc/' }],
        ['URLs containing comment characters', { key: 'registry', url: 'https://registry.example/;evil/' }],
        ['URLs containing environment expansion', { key: 'registry', url: 'https://${TOKEN}.example/' }]
    ] as const) {
        it(`rejects registry settings with ${name}`, function () {
            assert.throws(() => mergeUserConfig('', [invalid], []));
        });
    }

    it('optionally returns registry keys while preserving legacy discovery and write-back', function () {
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
            assert.deepStrictEqual(getRegistriesFromNpmrc(file, 'readOnlySettings'), [
                { key: 'registry', url },
                { key: '@team:registry', url: 'https://team.example/' },
                { key: '@bad:registry', url: 'file:///etc/' }
            ]);
            assert.strictEqual(fs.readFileSync(file, 'utf8'), original);
            assert.deepStrictEqual(getRegistriesFromNpmrc(file), [
                url, 'https://team.example/', 'file:///etc/'
            ]);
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
