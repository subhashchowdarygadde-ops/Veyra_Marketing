import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AppError } from "../../../shared/errors.js";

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
  read(key: string): Readable;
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
  read(): Readable {
    throw new Error("S3 downloads go directly to the bucket");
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

/** RFC 6266 attachment header with a safe ASCII fallback and the UTF-8 name. */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
