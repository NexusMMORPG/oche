import type { NetName } from './pipeline.ts';

/**
 * Where the three networks live. Point VITE_MODEL_BASE_URL at the public Supabase bucket, e.g.
 * https://<project>.supabase.co/storage/v1/object/public/models
 * Without it the copies in public/models are used.
 */
export const MODEL_BASE = ((import.meta.env.VITE_MODEL_BASE_URL as string | undefined) || `${import.meta.env.BASE_URL}models`).replace(/\/$/, '');

/** dartscribe networks by Ercan Akyürek, AGPL-3.0, https://huggingface.co/geforcefan/dartscribe */
export const MODELS: Record<NetName, { bytes: number; sha256: string }> = {
  crossings: { bytes: 10817881, sha256: 'dc80de8266b92cff3d5c67073f46b5d49c45f688e75877c0579ed9a92928945e' },
  orientation: { bytes: 6253589, sha256: 'bf873efef398feb356ea91990767bbee8eb1d3e2d4f2341f304783bc3ea24322' },
  darts: { bytes: 11108915, sha256: 'ddc167227e98365192d8864682704216d52fc1b18614c1e5c5980cd41ee93725' },
};
const CACHE = 'dart-models-v1';

/** Downloads the networks once, checks them and keeps them in the browser cache. */
export async function loadModels(names: NetName[], progress: (fraction: number) => void): Promise<Partial<Record<NetName, Uint8Array>>> {
  const total = names.reduce((s, n) => s + MODELS[n].bytes, 0);
  const cache = await caches.open(CACHE).catch(() => null);
  let done = 0;
  const step = (n: number) => { done += n; progress(Math.min(1, done / total)); };
  const get = async (name: NetName): Promise<[NetName, Uint8Array]> => {
    const url = `${MODEL_BASE}/${name}.onnx`, want = MODELS[name], hit = await cache?.match(url);
    if (hit) {
      const b = new Uint8Array(await hit.arrayBuffer());
      if (await matches(b, want.sha256)) { step(want.bytes); return [name, b]; }
      await cache?.delete(url);
    }
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`Could not download the ${name} model (${res.status}).`);
    const parts: Uint8Array[] = []; let size = 0;
    for (const reader = res.body.getReader(); ;) { const { done: end, value } = await reader.read(); if (end) break; parts.push(value); size += value.length; step(value.length); }
    const bytes = new Uint8Array(size); let at = 0; for (const p of parts) { bytes.set(p, at); at += p.length; }
    if (!(await matches(bytes, want.sha256))) throw new Error(`The file at ${url} is not the expected ${name} model.`);
    await cache?.put(url, new Response(bytes)).catch(() => {});
    return [name, bytes];
  };
  return Object.fromEntries(await Promise.all(names.map(get)));
}

async function matches(b: Uint8Array, sha: string) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('') === sha;
}
