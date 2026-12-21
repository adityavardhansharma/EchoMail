# EchoMail Cloudflare R2 Edge Worker

Serves EchoMail's private R2 objects (pre-gzipped HTML bodies and attachments) directly from Cloudflare's edge with **zero Convex action hops**, **<0.5 ms CPU** per request (Cloudflare Workers Free Tier safe), **Edge Cache**, **direct verified uploads**, and **1,000-key batch deletes**.

## Deploy

1. Update `bucket_name` in `wrangler.toml` to match your Cloudflare R2 bucket.
2. Generate a 32-byte shared secret:
   ```bash
   openssl rand -base64 32
   ```
3. Set the secret on the Worker and deploy:
   ```bash
   cd workers/blobs
   npx wrangler secret put EDGE_BLOB_SECRET
   npx wrangler deploy
   ```
   *(Recommended: attach a custom domain like `blobs.yourdomain.com` in Cloudflare Dashboard → Workers → Domains & Routes to enable Cloudflare Edge Caching and avoid `*.workers.dev` limits.)*
4. Set the matching env vars on your Convex deployment:
   ```bash
   pnpm exec convex env set --prod EDGE_BLOB_URL https://blobs.yourdomain.com
   pnpm exec convex env set --prod EDGE_BLOB_SECRET "<same-secret>"
   ```
5. Add your Worker host to `MAIN_VITE_STORAGE_HOSTS` (and `RENDERER_VITE_EDGE_BLOB_HOST` if using a custom domain) before cutting the desktop release.

## Images in mail (`GET /i`)

The phone app can load a message's remote images through this Worker: the sender sees Cloudflare instead of the
reader's address. Deploy the Worker first, then turn it on for your Convex deployment:

```bash
pnpm exec convex env set --prod EDGE_IMAGE_PROXY 1
```

To also resize them to the phone's screen, uncomment `[images]` in `wrangler.toml` and deploy again.
