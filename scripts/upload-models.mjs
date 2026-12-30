/**
 * Puts the three detector models into a public Supabase Storage bucket.
 *   npm run upload-models
 * Reads SUPABASE_URL and SUPABASE_SECRET_KEY from .env.local. The secret key stays on this computer:
 * it has no VITE_ prefix, so it never ends up in the website.
 */
import { existsSync, readFileSync } from 'node:fs';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.SUPABASE_URL?.replace(/\/$/, ''), key = process.env.SUPABASE_SECRET_KEY, bucket = 'models';
if (!url || !key) { console.error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local first (see .env.example).'); process.exit(1); }
const headers = { apikey: key, Authorization: `Bearer ${key}` };

const made = await fetch(`${url}/storage/v1/bucket`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: bucket, name: bucket, public: true }) });
const reply = await made.text();
if (made.ok) console.log(`Created public bucket "${bucket}".`);
else if (/already exists|duplicate/i.test(reply)) console.log(`Bucket "${bucket}" is already there.`);
else { console.error(`Could not create the bucket: ${made.status} ${reply}`); process.exit(1); }

for (const name of ['crossings', 'orientation', 'darts']) {
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${name}.onnx`, {
    method: 'POST', body: readFileSync(`public/models/${name}.onnx`),
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'max-age=31536000', 'x-upsert': 'true' },
  });
  if (!res.ok) { console.error(`${name}: ${res.status} ${await res.text()}`); process.exit(1); }
  console.log(`Uploaded ${name}.onnx`);
}
const base = `${url}/storage/v1/object/public/${bucket}`, check = await fetch(`${base}/orientation.onnx`, { method: 'HEAD' });
if (!check.ok) { console.error(`The files are not publicly readable (${check.status}). Make the bucket "${bucket}" public in the dashboard.`); process.exit(1); }
console.log(`\nDone. Put this line in .env.local and in your host's settings:\nVITE_MODEL_BASE_URL=${base}`);
