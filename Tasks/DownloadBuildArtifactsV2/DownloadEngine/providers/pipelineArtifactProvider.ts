import { BuildArtifact } from '../build/buildClient';
import { ArtifactError } from '../errors';
import { DEFAULT_DOMAIN_ID, DedupTransport, discoverBlobStore, getClientSettings, BlobStoreClientSettings, BlobStoreLocation } from '../dedup/blobStore';
import { BlobReader } from '../dedup/blobReader';
import { getSharedWorkerPool } from '../dedup/blobWorkerPool';
import { downloadManifestArtifact, DownloadSummary } from '../dedup/download';
import { normalizeDedupId } from '../dedup/hashing';
import { withRetry } from '../util/concurrency';
import { DEFAULT_MATCH_OPTIONS } from '../util/patterns';
import { telemetry } from '../util/telemetry';
import { ArtifactDownloadParameters, ArtifactProvider, ArtifactResourceTypes, ProviderContext } from './types';

const DOMAIN_ID_PROPERTY = 'DomainId';

/**
 * Like the agent plugin (maxRetries: 3, canRetryDelegate: e => true), a whole download is repeated up to 3 times after any error, also one
 * that the requests do not repeat themselves, such as a proxy that refuses a connection. Only a cancellation ends it at once.
 */
const DOWNLOAD_RETRIES = 3;

/**
 * A pipeline artifact has no other source, so its blobs are read again after transient failures for about two and a half minutes, and the
 * whole download is repeated after that: like the agent plugin, whose blob client keeps trying for minutes, it rides out an outage.
 */
export const PIPELINE_BLOB_RETRIES = { transientRetries: 12, maxRetryDelayMs: 30000 };

function propertyOf(artifact: BuildArtifact, name: string): string | undefined {
    const properties = artifact.resource.properties ?? {};
    const key = Object.keys(properties).find(candidate => candidate.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : properties[key];
}

export class PipelineArtifactProvider implements ArtifactProvider {
    private location: Promise<BlobStoreLocation> | undefined;
    private settings: Promise<BlobStoreClientSettings> | undefined;

    constructor(private readonly context: ProviderContext) { }

    private getLocation(): Promise<BlobStoreLocation> {
        if (!this.location) {
            const pending = discoverBlobStore(this.context.http, this.context.collectionUri);
            pending.catch(() => { this.location = undefined; });
            this.location = pending;
        }
        return this.location;
    }

    private async createReader(domainId: string): Promise<BlobReader> {
        const logger = this.context.logger;
        const location = await this.getLocation();
        this.settings ??= getClientSettings(this.context.http, location.baseUrl, 'PipelineArtifact', logger);
        const settings = await this.settings;
        const parallelism = this.context.dedupParallelism ?? settings.maxParallelism ?? 192;
        logger.debug(`Max dedup parallelism: ${parallelism}`);
        logger.debug(`DomainId: ${domainId}`);
        return new BlobReader({
            transport: new DedupTransport({ http: this.context.http, location, domainId }),
            http: this.context.http,
            logger,
            concurrency: parallelism,
            signal: this.context.signal,
            ...PIPELINE_BLOB_RETRIES
        });
    }

    private domainOf(artifact: BuildArtifact): string {
        // Artifacts created before multiple domains existed have no DomainId property: use the default domain.
        const value = propertyOf(artifact, DOMAIN_ID_PROPERTY);
        return value !== undefined && value.trim() !== '' ? value.trim() : DEFAULT_DOMAIN_ID;
    }

    async downloadSingleArtifact(params: ArtifactDownloadParameters, artifact: BuildArtifact): Promise<void> {
        const logger = this.context.logger;
        const reader = await this.createReader(this.domainOf(artifact));
        const manifestId = normalizeDedupId(artifact.resource.data, 'artifact manifest identifier');
        const summary = await withRetry(() => downloadManifestArtifact({
            reader,
            manifestId,
            targetDirectory: params.targetDirectory,
            patterns: params.minimatchFilters,
            matchOptions: params.customMinimatchOptions ?? DEFAULT_MATCH_OPTIONS,
            workers: getSharedWorkerPool(this.context.workerThreads, this.context.workerDownloads),
            logger,
            signal: this.context.signal
        }), {
            retries: DOWNLOAD_RETRIES,
            signal: this.context.signal,
            onRetry: (error, attempt) => logger.warning(`Download attempt ${attempt} failed, retrying: ${(error as Error).message}`)
        });
        this.record(summary);
    }

    private record(summary: DownloadSummary): void {
        telemetry.add('pipelineArtifacts');
        telemetry.add('files', summary.files);
        telemetry.add('bytes', summary.bytes);
    }

    async downloadMultipleArtifacts(params: ArtifactDownloadParameters, artifacts: BuildArtifact[]): Promise<void> {
        const logger = this.context.logger;
        for (const artifact of artifacts) {
            const reader = await this.createReader(this.domainOf(artifact));
            const manifestId = normalizeDedupId(artifact.resource.data, 'artifact manifest identifier');
            logger.info(`Downloading artifact ${artifact.name}`);
            const summary = await withRetry(() => downloadManifestArtifact({
                reader,
                manifestId,
                targetDirectory: params.targetDirectory,
                subDirectory: artifact.name,
                matchPrefix: params.minimatchFilterWithArtifactName ? artifact.name : undefined,
                patterns: params.minimatchFilters,
                matchOptions: params.customMinimatchOptions ?? DEFAULT_MATCH_OPTIONS,
                workers: getSharedWorkerPool(this.context.workerThreads, this.context.workerDownloads),
                logger,
                signal: this.context.signal
            }), {
                retries: DOWNLOAD_RETRIES,
                signal: this.context.signal,
                onRetry: (error, attempt) => logger.warning(`Download attempt ${attempt} of ${artifact.name} failed, retrying: ${(error as Error).message}`)
            });
            this.record(summary);
        }
    }
}

export class UnsupportedArtifactTypeError extends ArtifactError { }

export interface ArtifactProviders {
    pipelineArtifact: ArtifactProvider;
    container?: ArtifactProvider;
    fileShare?: ArtifactProvider;
}

export function getProvider(providers: ArtifactProviders, artifact: BuildArtifact): ArtifactProvider {
    const type = artifact.resource.type?.toLowerCase();
    if (type === ArtifactResourceTypes.PipelineArtifact.toLowerCase()) {
        return providers.pipelineArtifact;
    }
    if (type === ArtifactResourceTypes.Container.toLowerCase() && providers.container) {
        return providers.container;
    }
    if ((type === ArtifactResourceTypes.FilePath.toLowerCase() || type === ArtifactResourceTypes.FileShareArtifact) && providers.fileShare) {
        return providers.fileShare;
    }
    throw new UnsupportedArtifactTypeError(`The artifact '${artifact.name}' has the unsupported type '${artifact.resource.type}'.`);
}
