import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Abstract blob store interface so `backend-ts` swaps cleanly between local disk
 * (`LocalDiskBlobStore`) and S3 / Cloudflare R2 (`S3BlobStore`) without changing route handlers.
 */
export interface MediaBlobStore {
  readonly driver: "local-disk" | "s3";
  put(key: string, bytes: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  exists(key: string): boolean | Promise<boolean>;
}

export class LocalDiskBlobStore implements MediaBlobStore {
  readonly driver = "local-disk" as const;

  constructor(private readonly rootDir: string) {}

  private resolve(key: string): string {
    return join(this.rootDir, key);
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const fullPath = this.resolve(key);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, bytes);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const fullPath = this.resolve(key);
    if (!existsSync(fullPath)) return null;
    return new Uint8Array(readFileSync(fullPath));
  }

  exists(key: string): boolean {
    return existsSync(this.resolve(key));
  }
}

export interface S3BlobStoreConfig {
  endpoint: string; // e.g. https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com
  region: string; // e.g. auto | us-east-1
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix?: string;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function awsDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function encodeS3Path(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * Pure Node.js S3 / Cloudflare R2 client using AWS Signature Version 4 (no extra dependencies).
 * Works with AWS S3, Cloudflare R2, MinIO, and Backblaze B2 S3-compatible endpoints.
 */
export class S3BlobStore implements MediaBlobStore {
  readonly driver = "s3" as const;
  private readonly endpointUrl: URL;
  private readonly prefix: string;

  constructor(private readonly cfg: S3BlobStoreConfig) {
    this.endpointUrl = new URL(cfg.endpoint.replace(/\/+$/, ""));
    this.prefix = (cfg.keyPrefix ?? "").replace(/^\/+|\/+$/g, "");
  }

  private objectPath(key: string): string {
    const clean = key.replace(/^\/+/, "");
    const scoped = this.prefix ? `${this.prefix}/${clean}` : clean;
    return `/${this.cfg.bucket}/${scoped}`;
  }

  private signedHeaders(method: "PUT" | "GET" | "HEAD", key: string, payloadHash: string, contentType?: string): { url: string; headers: Record<string, string> } {
    const now = new Date();
    const { amzDate, dateStamp } = awsDate(now);
    const canonicalUri = encodeS3Path(this.objectPath(key));
    const host = this.endpointUrl.host;
    const baseHeaders: Record<string, string> = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) baseHeaders["content-type"] = contentType;
    const sortedKeys = Object.keys(baseHeaders).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${baseHeaders[k]}\n`).join("");
    const signedHeaderNames = sortedKeys.join(";");
    const canonicalRequest = [method, canonicalUri, "", canonicalHeaders, signedHeaderNames, payloadHash].join("\n");
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");

    const kDate = hmac(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.cfg.region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

    const headers: Record<string, string> = {
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaderNames}, Signature=${signature}`,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) headers["content-type"] = contentType;
    return { url: `${this.endpointUrl.origin}${canonicalUri}`, headers };
  }

  async put(key: string, bytes: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    const req = this.signedHeaders("PUT", key, sha256Hex(bytes), contentType);
    const res = await fetch(req.url, { method: "PUT", headers: req.headers, body: Buffer.from(bytes) });
    if (!res.ok) throw new Error(`S3 PUT failed (${res.status}) for ${key}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const req = this.signedHeaders("GET", key, sha256Hex(""));
    const res = await fetch(req.url, { method: "GET", headers: req.headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`S3 GET failed (${res.status}) for ${key}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async exists(key: string): Promise<boolean> {
    const req = this.signedHeaders("HEAD", key, sha256Hex(""));
    const res = await fetch(req.url, { method: "HEAD", headers: req.headers });
    return res.ok;
  }
}

export function createBlobStoreFromEnv(localRootDir: string, env: NodeJS.ProcessEnv = process.env): MediaBlobStore {
  if (env.STORAGE_DRIVER === "s3" && env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
    return new S3BlobStore({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION ?? "auto",
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      keyPrefix: env.S3_KEY_PREFIX,
    });
  }
  return new LocalDiskBlobStore(localRootDir);
}
