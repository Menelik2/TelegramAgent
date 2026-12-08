import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { tenantDb, eq } from "./tenant-store.js";

const model = "gemini-3.5-flash-lite";
export class TenantCredentialError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function personalKeyStorageReady(): boolean {
  return (process.env.APP_ENCRYPTION_KEY?.trim().length ?? 0) >= 32;
}

// AES-256-GCM encrypts tenant-owned credentials at rest. Never expose ciphertext or plaintext in API responses.
function encryptionKey(): Buffer {
  const secret = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!secret || secret.length < 32) throw new TenantCredentialError(503, "Personal key storage needs server setup. Ask the operator to configure APP_ENCRYPTION_KEY (at least 32 random characters) and redeploy.");
  return createHash("sha256").update(secret, "utf8").digest();
}
function seal(value: string, owner: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(owner));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}
function unseal(value: string, owner: string): string {
  const [version, nonce, tag, payload] = value.split(".");
  if (version !== "v1" || !nonce || !tag || !payload) throw new Error("Stored credential format is invalid.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(nonce, "base64"));
  decipher.setAAD(Buffer.from(owner));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(payload, "base64")), decipher.final()]).toString("utf8");
}
type CredentialRow = { owner_id: string; secret_ciphertext: string; model: string };
export async function tenantCredentialStatus(owner: string): Promise<{ configured: boolean; model: string }> {
  const rows = await tenantDb<CredentialRow[]>(`tenant_ai_credentials?select=owner_id,model&owner_id=${eq(owner)}&limit=1`);
  return { configured: rows.length > 0, model: rows[0]?.model || model };
}
export async function tenantCredential(owner: string): Promise<{ apiKey: string; model: string } | null> {
  const rows = await tenantDb<CredentialRow[]>(`tenant_ai_credentials?select=owner_id,secret_ciphertext,model&owner_id=${eq(owner)}&limit=1`);
  if (!rows.length) return null;
  return { apiKey: unseal(rows[0].secret_ciphertext, owner), model: rows[0].model };
}
export async function saveTenantCredential(owner: string, apiKey: string): Promise<void> {
  if (!/^[A-Za-z0-9._-]{16,256}$/.test(apiKey)) throw new TenantCredentialError(400, "Paste the complete API key from Google AI Studio.");
  const secret_ciphertext = seal(apiKey, owner);
  // Exercise the same model and API method used by the worker, with no conversation data.
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 1 } })
  }).catch(() => { throw new TenantCredentialError(503, "Gemini could not be reached. Try verifying the key again."); });
  // Never pass provider output or error details containing credential data to the client.
  await response.body?.cancel();
  if (!response.ok) {
    if ([400, 401, 403].includes(response.status)) throw new TenantCredentialError(400, "Gemini rejected this key. Check the key and its Gemini API permissions in Google AI Studio.");
    if (response.status === 404) throw new TenantCredentialError(422, `Gemini could not find ${model} for this key. Check model access in Google AI Studio.`);
    if (response.status === 429) throw new TenantCredentialError(429, "Gemini reported a quota or rate limit. Check your quota and retry.");
    throw new TenantCredentialError(503, "Gemini could not verify the key. Try again shortly.");
  }
  await tenantDb("tenant_ai_credentials", "POST", { owner_id: owner, model, secret_ciphertext, updated_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal");
}
export async function deleteTenantCredential(owner: string): Promise<void> {
  await tenantDb(`tenant_ai_credentials?owner_id=${eq(owner)}`, "DELETE");
}
