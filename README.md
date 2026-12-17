# GroundX TypeScript Library

For repository changes, follow [CONTRIBUTING.md](CONTRIBUTING.md) and inspect
`.fernignore` before editing generated or preserved paths.

[![fern shield](https://img.shields.io/badge/%F0%9F%8C%BF-Built%20with%20Fern-brightgreen)](https://buildwithfern.com?utm_source=github&utm_medium=github&utm_campaign=readme&utm_source=https%3A%2F%2Fgithub.com%2Feyelevelai%2Fgroundx-typescript)
[![npm shield](https://img.shields.io/npm/v/groundx)](https://www.npmjs.com/package/groundx)

The GroundX TypeScript library provides convenient access to the GroundX API from TypeScript.

## Documentation

API reference documentation is available [here](https://docs.eyelevel.ai/reference).

## Installation

```sh
npm i -s groundx
```

## Reference

A full reference for this library is available [here](https://github.com/eyelevelai/groundx-typescript/blob/main/reference.md).

## Usage

Instantiate and use the client with the following:

```typescript
import { GroundXClient } from "groundx";

const client = new GroundXClient({ apiKey: "YOUR_API_KEY" });

await client.ingest(
    [
        {
            bucketId: 1234,
            fileName: "my_file1.txt",
            filePath: "https://my.source.url.com/file1.txt",
            fileType: "txt",
        },
    ],
);
```

## Request And Response Types

The SDK exports all request and response types as TypeScript interfaces. Simply import them with the
following namespace:

```typescript
import { GroundX } from "groundx";

const request: GroundX.Document = {
    ...
};
```

For [combined PDFs](https://docs.groundx.ai/documentation/guides/extract-data-from-documents#split-a-combined-pdf),
check `documentParts` on `client.documents.getXray(documentId)`.
When present, `client.documents.getExtract(documentId)` returns one object per
document in page order. Other workflows may return an array of rows.

## Exception Handling

When the API returns a non-success status code (4xx or 5xx response), a subclass of the following error
will be thrown.

```typescript
import { GroundXError } from "groundx";

try {
    await client.ingest(...);
} catch (err) {
    if (err instanceof GroundXError) {
        console.log(err.statusCode);
        console.log(err.message);
        console.log(err.body);
    }
}
```

## Advanced

### Raw Responses

The SDK provides access to raw response data, including headers, through the `.asRaw()` method. When using `.asRaw()`,
the parsed response body will be available in the `body` field, along with the response headers:

```typescript
const response = await client.ingest(...).asRaw();

console.log(response.headers['X-My-Header']);
console.log(response.body);
```

### Additional Headers

If you would like to send additional headers as part of the request, use the `headers` request option.

```typescript
const response = await client.ingest(..., {
    headers: {
        'X-Custom-Header': 'custom value'
    }
});
```

### Retries

The SDK is instrumented with automatic retries with exponential backoff. A request will be retried as long
as the request is deemed retriable and the number of retry attempts has not grown larger than the configured
retry limit (default: 2).

A request is deemed retriable when any of the following HTTP status codes is returned:

-   [408](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/408) (Timeout)
-   [429](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/429) (Too Many Requests)
-   [5XX](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/500) (Internal Server Errors)

Use the `maxRetries` request option to configure this behavior.

```typescript
const response = await client.ingest(..., {
    maxRetries: 0 // override maxRetries at the request level
});
```

### Timeouts

The SDK defaults to a 60 second timeout. Use the `timeoutInSeconds` option to configure this behavior.

```typescript
const response = await client.ingest(..., {
    timeoutInSeconds: 30 // override timeout to 30s
});
```

### Aborting Requests

The SDK allows users to abort requests at any point by passing in an abort signal.

```typescript
const controller = new AbortController();
const response = await client.ingest(..., {
    abortSignal: controller.signal
});
controller.abort(); // aborts the request
```

### Runtime Compatibility

The SDK defaults to `node-fetch` but will use the global fetch client if present. The SDK works in the following
runtimes:

-   Node.js 18+
-   Vercel
-   Cloudflare Workers
-   Deno v1.25+
-   Bun 1.0+
-   React Native

### Customizing Fetch Client

The SDK provides a way for your to customize the underlying HTTP client / Fetch function. If you're running in an
unsupported environment, this provides a way for you to break glass and ensure the SDK works.

```typescript
import { GroundXClient } from "groundx";

const client = new GroundXClient({
    ...
    fetcher: // provide your implementation here
});
```

## Contributing

While we value open-source contributions to this SDK, this library is generated programmatically.
Additions made directly to this library would have to be moved over to our generation code,
otherwise they would be overwritten upon the next generated release. Feel free to open a PR as
a proof of concept, but know that we will not be able to merge it as-is. We suggest opening
an issue first to discuss with us!

On the other hand, contributions to the README are always very welcome!

## File access and private uploads

These features require an SDK release with file-access models/operations and a compatible deployment with the file gateway and private origins enabled. Confirm support before uploading protected content.

`client.ingest()` requests upload URLs from the configured GroundX API for every local file, public or protected. On-prem uploads use that installation's storage without contacting the hosted upload service. Upload failures stop ingestion without a public fallback. Each initial file policy accompanies upload admission so unavailable protection fails before bytes. Deploy the bucket upload endpoint before adopting this helper. Explicit `uploadApi` overrides retain the legacy broker protocol for public files after a bucket policy check; overrides are rejected for inherited or requested protection.

```typescript
await client.ingest([
    { bucketId: 1234, filePath: "invoice.pdf", fileType: "pdf", fileAccess: { mode: "protected", urlTtlSeconds: 120 } },
    { bucketId: 1234, filePath: "other.pdf", fileType: "pdf", fileAccess: { mode: "protected", urlTtlSeconds: 300 } },
]);
```

Each item keeps its own policy in ingest submission. Omitted or null initial `fileAccess` inherits; creation needs no previous revision. Later policy changes use the existing resource update with the current `fileAccessRevision`. This wrapper does not split files or ingest directories; callers preparing multiple files must preserve the originating policy on every derived item.

Upload grants allow PUT for at most fifteen minutes. They do not expire an already uploaded public file or prevent its later ingestion. Protected source reservations must reach ingest before their deadline; the API rejects expired reservations. Retry those files with a smaller batch. The wrapper checks the grant before PUT and returns ingest errors without renewal or automatic splitting.

Use `client.buckets.fileUpload()` for a native PUT grant and `client.documents.fileLink()` for a finite recipient GET grant. Follow the returned method, required headers and expiry exactly; never forward GroundX credentials to native storage. Stable protected hosted URLs need owner authentication on every read. Refresh expired search links through authorized search or link issuance. See [File Access and Sharing](https://docs.groundx.ai/documentation/fundamentals/file-access-and-sharing) for inheritance, X-Ray presentation and on-prem prerequisites.
