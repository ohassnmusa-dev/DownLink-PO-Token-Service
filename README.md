# DownLink PO Token Gateway

A small protected HTTP gateway built on the official `brainicism/bgutil-ytdlp-pot-provider:2.0.2` image. It starts the upstream provider on loopback (`127.0.0.1:4416`); the public Render port exposes only `/health` and the authenticated `/api/get_pot` route.

## Deploy on Render (free)

1. Extract this ZIP. Create a separate GitHub repository named `DownLink-PO-Token-Service`.
2. Upload the **contents** of this folder to the repository root: `Dockerfile`, `start.mjs`, `render.yaml`, `.dockerignore`, and `THIRD_PARTY_LICENSES.md`.
3. In Render, choose **New → Blueprint**, connect that repository, and apply the Blueprint. It creates a free Docker web service and generates a random `API_KEY` automatically.
4. Wait for the first deploy to finish. In the service's **Environment** page, copy the generated `API_KEY` value. Do not publish it, place it in GitHub, or send it to anyone.
5. Copy the service's public HTTPS URL (for example `https://downlink-po-token.onrender.com`). Open `<service-url>/health`; a successful response contains `"status":"ok"` and the bgutil version.
6. In DownLink → Settings → YouTube PO Token, enter the HTTPS service URL and the `API_KEY`, then save and test the connection.

## API contract used by DownLink

`POST /api/get_pot`

Headers:

- `Authorization: Bearer <API_KEY>`
- `Content-Type: application/json`

Body:

```json
{"video_id":"VIDEO_ID_11"}
```

The gateway validates the 11-character YouTube ID and forwards only `content_binding` to the loopback-only upstream `/get_pot` route. It does not accept caller-supplied proxies, URLs, or arbitrary server options. The response is the provider response containing `poToken`, `contentBinding`, and `expiresAt`.

## Security and free-plan behavior

- The upstream generator is not exposed directly. Its own API is unauthenticated, so bypassing this gateway would be unsafe.
- The gateway requires a 32+ character API key, compares it in constant time, limits request frequency and concurrency, rejects browser-originated requests, and accepts only a video ID.
- Render free web services may spin down after inactivity and restart on demand. The first request after idle may be slow; DownLink uses extended timeouts for this reason.
- Render's free service has no persistent disk. This gateway stores no account cookies or user data; the provider's in-memory token cache resets on restarts.
- The PO token does not guarantee that every YouTube 403 or bot check will be resolved. Some restrictions are tied to network IP, account, client behavior, or TLS fingerprint.

## Version pinning

The Dockerfile pins the bgutil generator server to tag `2.0.2`. Its server API is explicitly documented as unstable, so keep this image and API wrapper versioned together when upgrading.
