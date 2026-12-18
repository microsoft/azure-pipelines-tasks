import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileShareProvider } from '../../DownloadEngine/providers/fileShareProvider';
import { ArtifactDownloadParameters, ProviderContext } from '../../DownloadEngine/providers/types';
import { HttpClient } from '../../DownloadEngine/http/httpClient';
import { consoleLogger } from '../../DownloadEngine/util/logger';

const workRoot = path.join(os.tmpdir(), `dba-share-${process.pid}`);

function workDir(name: string): string {
    const root = path.join(workRoot, name);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    return root;
}

function params(targetDirectory: string, patterns: string[] = ['**']): ArtifactDownloadParameters {
    return {
        project: 'project',
        pipelineId: 1,
        targetDirectory,
        minimatchFilters: patterns,
        minimatchFilterWithArtifactName: true,
        includeArtifactNameInPath: true,
        parallelizationLimit: 1,
        retryDownloadCount: 1,
        checkDownloadedFiles: false,
        extractTars: false,
        appendArtifactNameToTargetPath: false
    };
}

describe('FileShareProvider', function () {
    this.timeout(30000);
    let http: HttpClient;
    let context: ProviderContext;

    beforeEach(() => {
        http = new HttpClient({ allowInsecureLoopback: true, logger: consoleLogger });
        context = { http, collectionUri: 'https://example.invalid/', logger: consoleLogger };
    });

    afterEach(() => {
        http.close();
        fs.rmSync(workRoot, { recursive: true, force: true });
    });

    it('copies filtered files from the file share artifact path', async () => {
        const share = workDir('share');
        const source = path.join(share, 'drop');
        fs.mkdirSync(path.join(source, 'docs'), { recursive: true });
        fs.writeFileSync(path.join(source, 'docs', 'keep.txt'), 'keep');
        fs.writeFileSync(path.join(source, 'docs', 'skip.log'), 'skip');
        fs.writeFileSync(path.join(source, 'root.txt'), 'root');

        const target = workDir('share-target');
        await new FileShareProvider(context).downloadSingleArtifact(params(target, ['drop/**', '!drop/**/*.log']), {
            name: 'drop',
            resource: { type: 'FilePath', data: share }
        });

        assert.strictEqual(fs.readFileSync(path.join(target, 'drop', 'docs', 'keep.txt'), 'utf8'), 'keep');
        assert.strictEqual(fs.readFileSync(path.join(target, 'drop', 'root.txt'), 'utf8'), 'root');
        assert.ok(!fs.existsSync(path.join(target, 'drop', 'docs', 'skip.log')));
    });

    it('follows a link to a folder, a Windows junction too, like the agent plugin, and copies its files under the name of the link', async () => {
        const share = workDir('links-share');
        const source = path.join(share, 'drop');
        const outside = workDir('links-outside');
        fs.mkdirSync(source, { recursive: true });
        fs.mkdirSync(path.join(outside, 'sub'));
        fs.writeFileSync(path.join(source, 'real.txt'), 'real');
        fs.writeFileSync(path.join(outside, 'linked.txt'), 'linked');
        fs.writeFileSync(path.join(outside, 'sub', 'deep.txt'), 'deep');
        fs.symlinkSync(outside, path.join(source, 'folder-link'), 'junction');

        const target = workDir('links-target');
        await new FileShareProvider(context).downloadSingleArtifact(params(target), { name: 'drop', resource: { type: 'FilePath', data: share } });

        const drop = path.join(target, 'drop');
        assert.deepStrictEqual(fs.readdirSync(drop).sort(), ['folder-link', 'real.txt']);
        assert.ok(!fs.lstatSync(path.join(drop, 'folder-link')).isSymbolicLink(), 'the copy is a folder');
        assert.strictEqual(fs.readFileSync(path.join(drop, 'folder-link', 'linked.txt'), 'utf8'), 'linked');
        assert.strictEqual(fs.readFileSync(path.join(drop, 'folder-link', 'sub', 'deep.txt'), 'utf8'), 'deep');
    });

    it('follows a link to a file like the agent plugin', async function () {
        const share = workDir('file-link-share');
        const source = path.join(share, 'drop');
        const outside = workDir('file-link-outside');
        fs.mkdirSync(source, { recursive: true });
        fs.writeFileSync(path.join(outside, 'linked.txt'), 'linked');
        linkFile(path.join(outside, 'linked.txt'), path.join(source, 'file-link'), this);

        const target = workDir('file-link-target');
        await new FileShareProvider(context).downloadSingleArtifact(params(target), { name: 'drop', resource: { type: 'FilePath', data: share } });

        const copy = path.join(target, 'drop', 'file-link');
        assert.strictEqual(fs.readFileSync(copy, 'utf8'), 'linked');
        assert.ok(!fs.lstatSync(copy).isSymbolicLink(), 'the copy is a file');
    });

    it('walks a link to a folder that contains it only once, so that a loop of links ends', async () => {
        const share = workDir('loop-share');
        const source = path.join(share, 'drop');
        fs.mkdirSync(path.join(source, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(source, 'sub', 'file.txt'), 'file');
        const loop = path.join(source, 'sub', 'up');
        fs.symlinkSync(source, loop, 'junction');
        try {
            const target = workDir('loop-target');
            await new FileShareProvider(context).downloadSingleArtifact(params(target), { name: 'drop', resource: { type: 'FilePath', data: share } });

            assert.deepStrictEqual(fs.readdirSync(path.join(target, 'drop')), ['sub']);
            assert.deepStrictEqual(fs.readdirSync(path.join(target, 'drop', 'sub')), ['file.txt']);
        } finally {
            fs.unlinkSync(loop);
        }
    });

    it('fails on a link whose target is missing, like the agent plugin', async function () {
        const share = workDir('broken-share');
        const source = path.join(share, 'drop');
        fs.mkdirSync(source, { recursive: true });
        fs.writeFileSync(path.join(source, 'real.txt'), 'real');
        linkFile(path.join(share, 'missing.txt'), path.join(source, 'broken-link'), this);

        const target = workDir('broken-target');
        await assert.rejects(
            () => new FileShareProvider(context).downloadSingleArtifact(params(target), { name: 'drop', resource: { type: 'FilePath', data: share } }),
            (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
        assert.ok(!fs.existsSync(path.join(target, 'drop', 'broken-link')), 'nothing is left of the file that could not be read');
    });
});

/** Windows makes a link to a file only with a privilege or in developer mode; without them the test is skipped. */
function linkFile(target: string, link: string, test: Mocha.Context): void {
    try {
        fs.symlinkSync(target, link, 'file');
    } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
            test.skip();
        }
        throw error;
    }
}
