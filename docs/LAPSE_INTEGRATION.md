# Lapse delegated access

JARVIS uses the existing [delegated integration](https://github.com/andrewcastello168/Lapse/blob/dead7dcd293f9a50fe59a0d3ce4fc05323723df6/docs/JARVIS_INTEGRATION.md) reviewed on Lapse main at `dead7dc`. No Lapse source changes are needed for the read-only flow. Source review and isolated transport tests do not establish whether a particular Lapse deployment has enabled it.

## Operator setup

1. In the Lapse deployment, confirm that `202611300001_jarvis_integration_v1.cjs` and `202612010001_integration_item_crud.cjs` have been applied. Set `LAPSE_INTEGRATION_ISSUER` to the public HTTPS API origin, with no path or trailing slash. Set `LAPSE_INTEGRATION_PRIVATE_KEY` to a separate base64-encoded RSA PEM of at least 2,048 bits. Use the existing issuer key if one is provisioned. For a self-hosted reverse proxy configure the trusted immediate TLS proxy IP as specified by Lapse.
2. Decide the public JARVIS API HTTPS origin. Register its exact `/plugins/lapse/callback` path. Exclude the query string from access logs at the proxy. This endpoint must accept external GET requests. Do not register an Expo URL or a browser app URL.
3. In the Lapse operator environment, supply `LAPSE_INTEGRATION_CLIENT_ID`, `LAPSE_INTEGRATION_CLIENT_NAME=JARVIS`, `LAPSE_INTEGRATION_CLIENT_SCOPES=items:read`, `LAPSE_INTEGRATION_REDIRECT_URI` and `LAPSE_INTEGRATION_CLIENT_SECRET`. The secret must be 32 independent random bytes, encoded as unpadded base64url (43 characters). Generate it with a secret manager. Keep it out of client bundles, shell history and logs. From the deployed Lapse checkout run the following with the intended Lapse environment selected.

```sh
cd lapse-api
pnpm build
node --env-file=.env scripts/integration-admin.mjs register
```

4. Provision separate stable 64-hex `JARVIS_CREDENTIAL_KEY` and `JARVIS_PLUGIN_KEY` secrets in the JARVIS API. On migration 17 the restricted runtime role needs the column grant for `lapse_config` in the [deployment runbook](PRODUCTION_V1.md). With both keys present, leave the optional environment fallback `JARVIS_LAPSE_MODE=disabled`.
5. As JARVIS owner, open **Integrations → Configure Lapse**, enter the exact issuer origin, registered client ID, client secret and exact redirect URI. Save, enable Lapse and run **Test connection**. This checks issuer metadata, endpoints, scope and S256 support. A successful user grant and read are still required. Disconnect active accounts before changing issuer, callback or client ID.

## Account authorization

In Mobile open **Settings → Lapse → Connect Lapse**. Review read access, choose **Allow access**, authenticate and approve at the Lapse issuer. Use **Return to JARVIS** on the callback page or return manually and tap **Check connection**. The screen reloads authenticated connection state. The deep link carries no token and cannot confer access.

Use **View expirations** or ask Assistant “Show my Lapse items” or “Which subscriptions renew this month?” Category names resolve against the current delegated catalog. Unmatched or ambiguous categories are never expanded to all items. Choose **Include in daily briefing** separately. **Manage permissions** pauses reads. **Disconnect Lapse** attempts remote revocation and clears local access. If remote revocation cannot be confirmed, revoke the grant in Lapse as well.

## API boundary

- The mobile app starts a link with authenticated `POST /plugins/lapse/connect` and `{"mode":"live"}`. The API creates five-minute single-use state bound to the account and seals the PKCE verifier. The browser visits `/oauth/authorize` with S256, `items:read` and audience `urn:lapse:integrations:v1`.
- The callback consumes state, checks issuer and exchanges the code using client-secret Basic authentication and the verifier. The server validates the opaque grant through `GET /integrations/v1/identity`. Refresh requires rotation and the same pairwise subject. A lost rotation response requires reauthorization.
- Reads use `GET /integrations/v1/items`, `/items/:id` and `/categories` under the same prefix. Item lists select `kind=EXPIRATION`, the profile timezone and optional inclusive date window. Paging is bounded at eight upstream pages per request. The mobile overview returns the first 12 items. Briefing limits the selection to three upcoming items. Notes, events and write scopes are excluded. Signed application logs contain no provider secrets or Lapse item bodies.
- Read permission and briefing consent are checked per user. Disabled or unconfigured linking, expired authorization and unavailable upstream reads have separate states. Local test fixtures are available to isolated tests only. Production refuses mock mode.
