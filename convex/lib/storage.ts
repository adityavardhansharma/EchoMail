// Blob storage for attachments and large bodies.
// Production: a private Cloudflare R2 bucket (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET).
// Without those (local development, tests) it falls back to Convex file storage, so everything still works.
import { AwsClient } from "aws4fetch";
import type { GenericActionCtx, GenericMutationCtx } from "convex/server";
import type { DataModel, Id } from "../_generated/dataModel";
import { randomToken } from "./crypto";

export type BlobRef = { kind: "r2"; key: string } | { kind: "convex"; storageId: Id<"_storage"> };
type ActionCtx = GenericActionCtx<DataModel>;
type MutationCtx = GenericMutationCtx<DataModel>;

/** Signed links to private files live this long. */
export const SIGNED_URL_SECONDS = 300;

type R2 = { client: AwsClient; base: string };

function r2(): R2 | null {
  const account = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  if (!account || !accessKeyId || !secretAccessKey || !bucket) return null;
  return {
    client: new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" }),
    base: `https://${account}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}`,
  };
}

export const usingR2 = (): boolean => r2() !== null;

/** Strict ownership check for client-supplied R2 upload keys (`up/<userId>/<24-char-token>`). */
export function ownsUploadKey(userId: string, key: string): boolean {
  const prefix = `up/${userId}/`;
  if (!key.startsWith(prefix)) return false;
  const tail = key.slice(prefix.length);
  return /^[A-Za-z0-9_-]{24}$/.test(tail);
}

const objectUrl = (r: R2, key: string) => `${r.base}/${key.split("/").map(encodeURIComponent).join("/")}`;

function newKey(userId: string, prefix: string): string {
  return `${prefix}/${userId}/${randomToken(18)}`;
}

async function presign(
  r: R2,
  key: string,
  method: "GET" | "PUT",
  query: Record<string, string> = {},
  headers?: Record<string, string>,
): Promise<string> {
  const u = new URL(objectUrl(r, key));
  u.searchParams.set("X-Amz-Expires", String(SIGNED_URL_SECONDS));
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  const signed = await r.client.sign(u.toString(), {
    method,
    ...(headers ? { headers } : {}),
    aws: { signQuery: true, ...(headers ? { allHeaders: true } : {}) },
  });
  return signed.url;
}

export async function putBlob(ctx: ActionCtx, userId: string, bytes: Uint8Array, contentType: string, prefix = "att"): Promise<BlobRef> {
  const r = r2();
  if (!r) {
    const storageId = await ctx.storage.store(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }));
    return { kind: "convex", storageId };
  }
  const key = newKey(userId, prefix);
  const res = await r.client.fetch(objectUrl(r, key), { method: "PUT", body: bytes as Uint8Array<ArrayBuffer>, headers: { "Content-Type": contentType } });
  if (!res.ok) throw new Error(`Storage upload failed (${res.status}).`);
  return { kind: "r2", key };
}

export async function getBlobBytes(ctx: ActionCtx, ref: BlobRef): Promise<Uint8Array> {
  if (ref.kind === "convex") {
    const blob = await ctx.storage.get(ref.storageId);
    if (!blob) throw new Error("That file is missing from storage.");
    return new Uint8Array(await blob.arrayBuffer());
  }
  const r = r2();
  if (!r) throw new Error("R2 is not configured on this deployment.");
  const res = await r.client.fetch(objectUrl(r, ref.key));
  if (!res.ok) throw new Error(`Storage read failed (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

/** A short-lived link to a private file. Callers check ownership first. */
export async function signedUrl(ctx: ActionCtx, ref: BlobRef, opts: { filename?: string; download?: boolean } = {}): Promise<string> {
  if (ref.kind === "convex") {
    const url = await ctx.storage.getUrl(ref.storageId);
    if (!url) throw new Error("That file is missing from storage.");
    return url;
  }
  const r = r2();
  if (!r) throw new Error("R2 is not configured on this deployment.");
  const q: Record<string, string> = {};
  if (opts.filename) {
    const safe = opts.filename.replace(/["\\\r\n]/g, "_");
    q["response-content-disposition"] = `${opts.download ? "attachment" : "inline"}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(opts.filename)}`;
  }
  return presign(r, ref.key, "GET", q);
}

export type UploadTarget = { kind: "r2"; url: string; key: string } | { kind: "convex"; url: string };

/** Where the app uploads a compose attachment directly, without passing bytes through Convex. */
export async function uploadTarget(
  ctx: ActionCtx,
  userId: string,
  opts?: { size?: number; contentType?: string },
): Promise<UploadTarget> {
  const r = r2();
  if (!r) return { kind: "convex", url: await ctx.storage.generateUploadUrl() };
  const key = newKey(userId, "up");
  const headers =
    opts?.size && opts?.contentType
      ? { "Content-Length": String(opts.size), "Content-Type": opts.contentType }
      : undefined;
  return { kind: "r2", key, url: await presign(r, key, "PUT", {}, headers) };
}

export async function headR2Size(key: string): Promise<number | null> {
  const r = r2();
  if (!r) return null;
  const res = await r.client.fetch(objectUrl(r, key), { method: "HEAD" });
  if (!res.ok) return null;
  const len = Number(res.headers.get("content-length") ?? NaN);
  return Number.isInteger(len) && len >= 0 ? len : null;
}

export async function deleteBlob(ctx: ActionCtx, ref: BlobRef): Promise<void> {
  if (ref.kind === "convex") {
    await ctx.storage.delete(ref.storageId);
    return;
  }
  const r = r2();
  if (!r) return;
  const res = await r.client.fetch(objectUrl(r, ref.key), { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status}).`);
}

/** Mutations can delete Convex-stored blobs right away; R2 keys are returned for an action to delete. */
export async function deleteBlobInMutation(ctx: MutationCtx, ref: BlobRef): Promise<string | null> {
  if (ref.kind === "convex") {
    await ctx.storage.delete(ref.storageId).catch(() => undefined);
    return null;
  }
  return ref.key;
}

export async function deleteR2Keys(keys: string[]): Promise<void> {
  const r = r2();
  if (!r) return;
  for (const key of keys) {
    const res = await r.client.fetch(objectUrl(r, key), { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status}).`);
  }
}

export function bytesFromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function base64FromBytes(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
