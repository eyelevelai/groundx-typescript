import type * as GroundX from "./api/index.js";
import { DocumentsClient as FernDocumentsClient } from "./api/resources/documents/exports.js";
import * as core from "./core/index.js";
import { GroundXError } from "./errors/index.js";

export * from "./api/resources/documents/exports.js";

export declare namespace DocumentsClient {
    export type Options = FernDocumentsClient.Options;
    export type RequestOptions = FernDocumentsClient.RequestOptions;
}

type Format = "json" | "parquet" | null;
type ResultRequest<F extends Format = Format> = DocumentsClient.RequestOptions & { format?: F };
type Result<F, T> = core.HttpResponsePromise<F extends "parquet" ? core.BinaryResponse : T>;

export class DocumentsClient extends FernDocumentsClient {
    public getXray<F extends Format = "json">(
        id: string,
        request?: ResultRequest<F>,
        options?: DocumentsClient.RequestOptions,
    ): Result<F, GroundX.DocumentXray>;
    public getXray(
        id: string,
        request?: ResultRequest,
        options?: DocumentsClient.RequestOptions,
    ): Result<Format, GroundX.DocumentXray> {
        return this.result(super.getXray, id, request, options);
    }

    public getExtract<F extends Format = "json">(
        id: string,
        request?: ResultRequest<F>,
        options?: DocumentsClient.RequestOptions,
    ): Result<F, GroundX.DocumentsGetExtractResponse>;
    public getExtract(
        id: string,
        request?: ResultRequest,
        options?: DocumentsClient.RequestOptions,
    ): Result<Format, GroundX.DocumentsGetExtractResponse> {
        return this.result(super.getExtract, id, request, options);
    }

    private result<T>(
        get: (
            this: FernDocumentsClient,
            id: string,
            request: ResultRequest,
            options: DocumentsClient.RequestOptions,
        ) => core.HttpResponsePromise<T>,
        id: string,
        request: ResultRequest = {},
        options: DocumentsClient.RequestOptions = {},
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
