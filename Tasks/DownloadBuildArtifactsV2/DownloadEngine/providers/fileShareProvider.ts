import * as fs from 'fs';
import * as path from 'path';
import * as util from 'util';
import { once } from 'events';
import { pipeline } from 'stream/promises';
import { BuildArtifact } from '../build/buildClient';
import { IntegrityError } from '../errors';
import { forEachLimit } from '../util/concurrency';
import { artifactPathSegments, resolveInside } from '../util/paths';
import { DEFAULT_MATCH_OPTIONS, matchPaths } from '../util/patterns';
import { telemetry } from '../util/telemetry';
import { ArtifactDownloadParameters, ArtifactProvider, ProviderContext } from './types';

const DEFAULT_STREAM_BUFFER_SIZE = 8192;

function trimTrailingSeparators(value: string): string {
    return value.replace(/[\\/]+$/, '');
}

interface PlannedFile {
    source: string;
    relative: string;
    matchPath: string;
}

export class FileShareProvider implements ArtifactProvider {
    constructor(protected readonly context: ProviderContext) { }

    async downloadSingleArtifact(params: ArtifactDownloadParameters, artifact: BuildArtifact): Promise<void> {
        await this.downloadMultipleArtifacts(params, [artifact]);
    }

    async downloadMultipleArtifacts(params: ArtifactDownloadParameters, artifacts: BuildArtifact[]): Promise<void> {
        this.context.logger.warning(this.loc('DownloadArtifactWarning', 'Please use Download Build Artifact task for downloading %s type artifact. https://docs.microsoft.com/en-us/azure/devops/pipelines/tasks/utility/download-build-artifacts?view=azure-devops', 'UNC'));

        for (const artifact of artifacts) {
            // The name is a folder name on the share and in the destination: like every path of the other providers it must stay inside.
            const segments = artifactPathSegments('/' + artifact.name.replace(/\\/g, '/'));
            const sourceRoot = path.join(trimTrailingSeparators(artifact.resource.data), ...segments);
            const destinationRoot = resolveInside(params.targetDirectory, segments);
            const selected = await this.planFiles(sourceRoot, artifact.name, params);
            await forEachLimit(selected, 1, file => this.copyFile(file.source, path.join(destinationRoot, file.relative)), this.context.signal);
            telemetry.add('fileShareArtifacts');
        }
    }

    private loc(key: string, fallback: string, ...args: unknown[]): string {
        if (this.context.loc) {
            return this.context.loc(key, ...args);
        }
        return util.format(fallback, ...args);
    }

    private async planFiles(sourceRoot: string, artifactName: string, params: ArtifactDownloadParameters): Promise<PlannedFile[]> {
        const files = await this.enumerateFiles(sourceRoot);
        const paths = files.map(file => path.join(artifactName, file.relative).replace(/\\/g, '/'));
        const matched = new Set(matchPaths(paths, params.minimatchFilters, params.customMinimatchOptions ?? DEFAULT_MATCH_OPTIONS, this.context.logger));
        const selected = files.filter(file => matched.has(path.join(artifactName, file.relative).replace(/\\/g, '/')));

        this.context.logger.debug(`${selected.length} final results`);
        for (const file of files) {
            const matchPath = path.join(artifactName, file.relative).replace(/\\/g, '/');
            if (!matched.has(matchPath)) {
                this.context.logger.debug(`File excluded: ${file.source}`);
            }
        }
        return selected.map(file => ({ ...file, matchPath: path.join(artifactName, file.relative).replace(/\\/g, '/') }));
    }

    /**
     * Lists the files of an artifact like the agent plugin (EnumerateFiles with AllDirectories): links to files and to folders, Windows junctions
     * too, are followed, and the files in a linked folder are listed under the path through the link. A link whose target cannot be read is
     * listed as a file, so that copying it fails as in the agent plugin. A link to a folder that contains it is not walked again, so that a loop
     * of links ends; pipes, sockets and devices are left out.
     */
    private async enumerateFiles(sourceRoot: string): Promise<Array<{ source: string; relative: string }>> {
        const root = trimTrailingSeparators(path.resolve(sourceRoot));
        const result: Array<{ source: string; relative: string }> = [];
        // Every folder to walk comes with its real path and the real paths of the folders above it.
        const stack = [{ directory: root, real: await fs.promises.realpath(root), above: new Set<string>() }];
        while (stack.length > 0) {
            const { directory, real, above } = stack.pop()!;
            const branch = new Set(above).add(real);
            for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
                const absolute = path.join(directory, entry.name);
                if (entry.isDirectory()) {
                    stack.push({ directory: absolute, real: path.join(real, entry.name), above: branch });
                } else if (entry.isFile()) {
                    result.push({ source: absolute, relative: path.relative(root, absolute) });
                } else if (entry.isSymbolicLink()) {
                    const target = await fs.promises.stat(absolute).catch(() => undefined);
                    if (!target || target.isFile()) {
                        result.push({ source: absolute, relative: path.relative(root, absolute) });
                    } else if (target.isDirectory()) {
                        const linked = await fs.promises.realpath(absolute);
                        if (branch.has(linked)) {
                            this.context.logger.debug(`Not walking ${absolute}: it links to a folder that contains it.`);
                        } else {
                            stack.push({ directory: absolute, real: linked, above: branch });
                        }
                    }
                }
            }
        }
        return result;
    }

    private async copyFile(source: string, destination: string): Promise<void> {
        this.context.logger.info(this.loc('CopyFileToDestination', "Copy file '%s' to '%s'", source, destination));
        // Like the agent plugin, the source is opened before the destination is created, so that a file that cannot be read (a broken link,
        // say) leaves nothing behind; pipeline() closes both files whatever happens.
        const sourceStream = fs.createReadStream(source, { highWaterMark: DEFAULT_STREAM_BUFFER_SIZE });
        try {
            await once(sourceStream, 'ready');
            await fs.promises.mkdir(path.dirname(destination), { recursive: true });
        } catch (error) {
            sourceStream.destroy();
            throw error;
        }
        await pipeline(sourceStream, fs.createWriteStream(destination, { highWaterMark: DEFAULT_STREAM_BUFFER_SIZE }));
        const [sourceStat, targetStat] = await Promise.all([fs.promises.stat(source), fs.promises.stat(destination)]);
        if (sourceStat.size !== targetStat.size) {
            throw new IntegrityError(this.loc('IntegrityCheckNotPassed', 'Artifact items integrity check failed'));
        }
        telemetry.add('files');
        telemetry.add('bytes', targetStat.size);
    }
}
