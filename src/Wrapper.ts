import fs from "fs";
import os from "os";

import { GroundXClient as FernClient } from "./Client";
import { DocumentsClient as FernDocumentsClient } from "./api/resources/documents/exports.js";
import { GroundXError } from "./errors/index.js";

import * as GroundX from "./api/index";
import * as core from "./core";
import * as environments from "./environments";
import * as path from "path";

import urlJoin from "url-join";

type Format = "json" | "parquet" | null;
type ResultRequest<F extends Format = Format> = FernDocumentsClient.RequestOptions & { format?: F };
type Result<F, T> = core.HttpResponsePromise<F extends "parquet" ? core.BinaryResponse : T>;

class DocumentsClient extends FernDocumentsClient {
    public getXray<F extends Format = "json">(
        id: string,
        request?: ResultRequest<F>,
        options?: FernDocumentsClient.RequestOptions,
    ): Result<F, GroundX.DocumentXray>;
    public getXray(
        id: string,
        request?: ResultRequest,
        options?: FernDocumentsClient.RequestOptions,
    ): Result<Format, GroundX.DocumentXray> {
        return this.result(super.getXray, id, request, options);
    }

    public getExtract<F extends Format = "json">(
        id: string,
        request?: ResultRequest<F>,
        options?: FernDocumentsClient.RequestOptions,
    ): Result<F, GroundX.DocumentsGetExtractResponse>;
    public getExtract(
        id: string,
        request?: ResultRequest,
        options?: FernDocumentsClient.RequestOptions,
    ): Result<Format, GroundX.DocumentsGetExtractResponse> {
        return this.result(super.getExtract, id, request, options);
    }

    private result<T>(
        get: (
            this: FernDocumentsClient,
            id: string,
            request: ResultRequest,
            options: FernDocumentsClient.RequestOptions,
        ) => core.HttpResponsePromise<T>,
        id: string,
        request: ResultRequest = {},
        options: FernDocumentsClient.RequestOptions = {},
    ): Result<Format, T> {
        // Fern added the format request before the existing request options.
        // Pass options in both positions so either generated signature preserves them.
        const params = { ...request, ...options };
        if (request.format) params.queryParams = { ...params.queryParams, format: request.format };
        if (request.format !== "parquet") return get.call(this, id, params, params);

        params.headers = { Accept: "application/octet-stream", ...params.headers };
        const fetcher = this._options.fetcher ?? core.fetcher;
        const client = new FernDocumentsClient({
            ...this._options,
            fetcher: async <R>(args: core.Fetcher.Args) => {
                const response = await fetcher<R>({ ...args, responseType: "binary-response" });
                const { rawResponse } = response;
                if (!response.ok) return response;
                const mediaType = rawResponse.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
                if (mediaType !== "application/vnd.apache.parquet") {
                    throw new GroundXError({
                        message: "Expected a Parquet response",
                        statusCode: rawResponse.status,
                        rawResponse,
                    });
                }
                return response;
            },
        });
        return get.call(client, id, params, params);
    }
}

export type { DocumentsClient };

export class GroundXClient extends FernClient {
    protected declare _documents: DocumentsClient | undefined;

    public get documents(): DocumentsClient {
        this._documents ??= new DocumentsClient(this._options);
        return this._documents;
    }

    public async ingest(
        documents: GroundX.Document[],
        callbackUrl?: string,
        callbackData?: string,
        requestOptions?: FernClient.RequestOptions,
        uploadApi?: string
    ): Promise<GroundX.IngestResponse> {
        if (documents.length === 0) {
            throw new Error("No documents provided for ingestion.");
        }

        const localDocuments: GroundX.Document[] = [];
        const remoteDocuments: GroundX.IngestRemoteDocument[] = [];

        for (const document of documents) {
            if (!document.filePath) {
                throw new Error("Each document must have a 'filePath' attribute.");
            }

            if (this.isUrl(document.filePath)) {
                remoteDocuments.push({
                    bucketId: document.bucketId,
                    fileAccess: document.fileAccess,
                    fileName: document.fileName,
                    fileType: document.fileType,
                    filter: document.filter,
                    processLevel: document.processLevel,
                    searchData: document.searchData,
                    sourceUrl: document.filePath,
                });
            } else if (this.isValidLocalPath(document.filePath)) {
                localDocuments.push(document);
            } else {
                throw new Error(`Invalid file path: ${document.filePath}`);
            }
        }

        const uploadedLocalDocuments = await this.processLocalDocuments(localDocuments, uploadApi, requestOptions);
        remoteDocuments.push(...uploadedLocalDocuments);

        return this.documents.ingestRemote(
            {
                documents: remoteDocuments,
                callbackData,
                callbackUrl,
            },
            requestOptions
        );
    }

    private async getPresignedUrl(
        endpoint: string,
        fileName: string,
        fileExtension: string
    ): Promise<Record<string, any>> {
        const url = new URL(endpoint);
        url.searchParams.set("name", fileName);
        url.searchParams.set("type", fileExtension);

        const response = await (this._options.fetcher ?? core.fetcher)({
            url: url.toString(),
            method: "GET",
            headers: {
                ...(await this._getCustomAuthorizationHeaders()),
            },
        });

        if (!response.ok) {
            if (response.error.reason === "status-code") {
                throw new Error(`Failed to get presigned URL: ${response.error.statusCode}`);
            }
            if (response.error.reason === "non-json") {
                throw new Error(`Failed to get presigned URL: ${response.error.rawBody}`);
            }
            if (response.error.reason === "timeout") {
                throw new Error("Timeout exceeded when requesting presigned URL.");
            }
            if (response.error.reason === "unknown") {
                throw new Error(response.error.errorMessage);
            }
            throw new Error("Failed to get presigned URL.");
        }

        return response.body as Record<string, any>;
    }

    private stripQueryParams(inputUrl: string): string {
        const parsed = new URL(inputUrl);
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString();
    }

    private getFileExtension(fileName: string): string {
        const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
        return DOCUMENT_TYPE_ALIASES[extension] ?? extension;
    }

    private async uploadFile(
        document: GroundX.Document,
        fileType: GroundX.DocumentType,
        requestOptions?: FernClient.RequestOptions,
        uploadApi?: string
    ): Promise<string> {
        const fileName = document.fileName ?? this.getFileName(this.expandedPath(document.filePath));
        if (!fileName) throw new Error(`Invalid file path: ${document.filePath}`);
        let uploadUrl: string;
        let hostedUrl: string | undefined;
        let headers: Record<string, string>;
        if (uploadApi !== undefined) {
            const bucket = (await this.buckets.get(document.bucketId, requestOptions)).bucket;
            const inherited = bucket.effectiveFileAccess?.mode ?? bucket.fileAccess?.mode;
            if (inherited === "protected" || document.fileAccess?.mode === "protected") {
                throw new Error("Protected uploads require the configured GroundX API, without an uploadApi override.");
            }
            const legacyName = this.getFileName(this.expandedPath(document.filePath)) ?? fileName;
            const grant = await this.getPresignedUrl(uploadApi, legacyName, this.getFileExtension(legacyName));
            if (String(grant.Method ?? "PUT").toUpperCase() !== "PUT") {
                throw new Error(`Unsupported HTTP method: ${grant.Method}`);
            }
            uploadUrl = grant.URL;
            headers = {};
            for (const [key, value] of Object.entries(grant.Header ?? {})) {
                const header = Array.isArray(value) ? value[0] : value;
                if (header === undefined) continue;
                if (key.toLowerCase() === "gx-hosted-url") hostedUrl = String(header);
                else headers[key] = String(header);
            }
        } else {
            const grant = await this.buckets.fileUpload(document.bucketId, { fileName, fileType, fileAccess: document.fileAccess }, requestOptions);
            const expiry = Date.parse(grant.expiresAt);
            if (!Number.isFinite(expiry) || expiry <= Date.now()) {
                throw new Error("Upload reservation has expired.");
            }
            if (grant.method !== "PUT") throw new Error(`Unsupported HTTP method: ${grant.method}`);
            for (const name of Object.keys(grant.headers)) {
                if (["x-api-key", "x-customer-key", "authorization", "proxy-authorization", "cookie", "gx-hosted-url", "host"].includes(name.toLowerCase())) {
                    throw new Error("Unexpected credential or metadata header on upload.");
                }
            }
            uploadUrl = grant.uploadUrl;
            hostedUrl = grant.hostedUrl;
            headers = grant.headers;
        }
        const target = new URL(uploadUrl);
        if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
            throw new Error("Invalid upload target.");
        }
        const response = await (this._options.fetch ?? fetch)(uploadUrl, {
            method: "PUT",
            headers,
            body: new Uint8Array(this.readFile(document.filePath)),
            redirect: "error",
            signal: requestOptions?.abortSignal,
        });
        if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
        return hostedUrl ?? this.stripQueryParams(uploadUrl);
    }

    private async processLocalDocuments(
        localDocuments: GroundX.Document[],
        uploadApi: string | undefined,
        requestOptions?: FernClient.RequestOptions
    ): Promise<GroundX.IngestRemoteDocument[]> {
        const remoteDocuments: GroundX.IngestRemoteDocument[] = [];

        for (const document of localDocuments) {
            const expandedPath = this.expandedPath(document.filePath);
            let fileName = this.getFileName(expandedPath);
            if (!fileName) {
                throw new Error(`Invalid file path: ${document.filePath}`);
            }

            if (document.fileName) {
                fileName = document.fileName;
            }

            let fileType = document.fileType;
            if (!fileType) {
                const extension = this.getFileExtension(fileName);
                fileType = this.getDocumentTypeFromMimeType(
                    this.getMimeTypeFromDocumentType(extension)
                );
            }

            const sourceUrl = await this.uploadFile(document, fileType, requestOptions, uploadApi);

            remoteDocuments.push({
                bucketId: document.bucketId,
                fileAccess: document.fileAccess,
                fileName,
                fileType,
                filter: document.filter,
                processLevel: document.processLevel,
                searchData: document.searchData,
                sourceUrl,
            });
        }

        return remoteDocuments;
    }

    private expandedPath(filePath: string): string {
        return filePath.startsWith("~")
        ? filePath.replace("~", os.homedir())
        : path.resolve(filePath);
    }

    private getDocumentTypeFromMimeType(mimeType: string): GroundX.DocumentType {
        return (MIME_TO_DOCUMENT_TYPE[mimeType] || "txt") as GroundX.DocumentType;
    }

    private getMimeTypeFromDocumentType(documentType: GroundX.DocumentType | string): string {
        return DOCUMENT_TYPE_TO_MIME[documentType] || "application/octet-stream";
    }

    private isUrl(filePath: string): boolean {
        try {
            const url = new URL(filePath);
            return !!url.protocol && !!url.hostname;
        } catch {
            return false;
        }
    }

    private isValidLocalPath(filePath: string): boolean {
        try {
            const expandedPath = this.expandedPath(filePath);

            const stats = fs.statSync(expandedPath);
            return stats.isFile();
        } catch {
            return false;
        }
    }

    private getFileName(filePath: string): string | null {
        return filePath.split("/").pop() || null;
    }

    private readFile(filePath: string): Buffer {
        const expandedPath = this.expandedPath(filePath);

        return fs.readFileSync(expandedPath);
    }

    protected async _getCustomAuthorizationHeaders(): Promise<Record<string, string>> {
        const apiKeyValue = await core.Supplier.get(this._options.apiKey);
        return { "X-API-Key": apiKeyValue || "" };
    }

}

const DOCUMENT_TYPE_ALIASES: Record<string, string> = {
    jfi: "jpg",
    jfif: "jpg",
    jpe: "jpg",
    jpeg: "jpg",
    heic: "heif",
    tif: "tiff",
    md: "txt",
};


const DOCUMENT_TYPE_TO_MIME: Record<string, string> = {
    bmp: "image/bmp",
    gif: "image/gif",
    heif: "image/heif",
    hwp: "application/x-hwp",
    ico: "image/vnd.microsoft.icon",
    svg: "image/svg",
    tiff: "image/tiff",
    webp: "image/webp",
    txt: "text/plain",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    csv: "text/csv",
    tsv: "text/tab-separated-values",
    json: "application/json",
};

const MIME_TO_DOCUMENT_TYPE: Record<string, GroundX.DocumentType> = Object.fromEntries(
    Object.entries(DOCUMENT_TYPE_TO_MIME).map(([key, value]) => [value, key as GroundX.DocumentType])
) as Record<string, GroundX.DocumentType>;