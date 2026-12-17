import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PassThrough, Transform } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AppError } from "../../../shared/errors.js";
import { contentDisposition } from "../../../shared/http.js";

/**
 * Object storage port (ADR-0011: the bucket and region are configuration). Two adapters:
 * - S3 (staging and production): the browser uploads and downloads directly with presigned URLs.
 * - Local disk (development and tests): bytes go through the API's /files/:id/content endpoint.
 */
export interface UploadTarget {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
}

export interface ObjectStorage {
  readonly direct: boolean;
  /** Presigned upload for direct adapters; null when the client uploads through the API. */
  presignUpload(key: string, contentType: string, size: number): Promise<UploadTarget | null>;
  presignDownload(key: string, filename: string, contentType: string): Promise<string | null>;
  /** Only for adapters that are not direct. */
  write(key: string, body: Readable, maxBytes: number): Promise<number>;
  /** Server-side read (imports, local downloads). Errors surface on the stream. */
  read(key: string): Readable;
  /** Server-side write of generated content (exports). Returns the number of bytes stored. */
  put(key: string, body: Readable, contentType: string): Promise<number>;
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
}

export class LocalStorage implements ObjectStorage {
  readonly direct = false;
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error("Invalid storage key");
    return p;
  }

  async presignUpload() {
    return null;
  }
  async presignDownload() {
    return null;
  }

  async write(key: string, body: Readable, maxBytes: number): Promise<number> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.part`;
    let total = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        total += chunk.length;
        if (total > maxBytes) cb(new AppError("validation_failed", "The file is larger than declared"));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(body, limiter, createWriteStream(tmp));
      await rename(tmp, target);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return total;
  }

  read(key: string): Readable {
    return createReadStream(this.path(key));
  }

  put(key: string, body: Readable): Promise<number> {
    return this.write(key, body, Number.MAX_SAFE_INTEGER);
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.path(key))).size;
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

export class S3Storage implements ObjectStorage {
  readonly direct = true;
  private readonly client: S3Client;
  constructor(
    private readonly bucket: string,
    region: string,
    endpoint?: string,
  ) {
    this.client = new S3Client({ region, ...(endpoint ? { endpoint, forcePathStyle: true } : {}) });
  }

  async presignUpload(key: string, contentType: string, size: number): Promise<UploadTarget> {
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType, ContentLength: size }),
      { expiresIn: 900 },
    );
    return { method: "PUT", url, headers: { "content-type": contentType } };
  }

  async presignDownload(key: string, filename: string, contentType: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: contentType,
        ResponseContentDisposition: contentDisposition(filename),
      }),
      { expiresIn: 300 },
    );
  }

  async write(): Promise<number> {
    throw new Error("S3 uploads go directly to the bucket");
  }
  read(key: string): Readable {
    const out = new PassThrough();
    this.client
      .send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      .then((res) => {
        const body = res.Body as Readable | undefined;
        if (!body) throw new Error("Empty object");
        body.on("error", (e) => out.destroy(e));
        body.pipe(out);
      })
      .catch((e: unknown) => out.destroy(e as Error));
    return out;
  }

  async put(key: string, body: Readable, contentType: string): Promise<number> {
    let total = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        total += chunk.length;
        cb(null, chunk);
      },
    });
    // Multipart upload streams without knowing the length in advance.
    await new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: key, Body: body.pipe(counter), ContentType: contentType },
    }).done();
    return total;
  }

  async size(key: string): Promise<number | null> {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return head.ContentLength ?? null;
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

export { contentDisposition } from "../../../shared/http.js";
