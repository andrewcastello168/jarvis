# Lapse delegated access

JARVIS uses the existing [delegated integration](https://github.com/andrewcastello168/Lapse/blob/dead7dcd293f9a50fe59a0d3ce4fc05323723df6/docs/JARVIS_INTEGRATION.md) reviewed on Lapse main at `dead7dc`. This revision includes the integration CRUD endpoints required for V3. Source review and isolated transport tests do not establish whether a particular Lapse deployment has enabled it.

## Check the public issuer before setup

Run `pnpm lapse:check https://lapse-api.vercel.app` from the repository root if the Lapse repository homepage is your deployed issuer. Otherwise substitute your exact HTTPS origin. This reads public OAuth metadata through the same restricted client as Admin. It does not read user data or require credentials. Verify the issuer and deployment if the check fails. A pass still requires client registration and a live grant.

In Mobile, **Setup required** means the API lacks a usable integration configuration. **Lapse is turned off** means a configured integration is disabled in Admin. **Check setup** reads the workspace state again. Network errors have a separate retry action.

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

In Mobile open **Settings → Lapse → Connect Lapse**. Read access is selected by default. Optionally authorize create, update/renew or delete if the registered client supports these. Review the requested permissions, choose **Allow access**, authenticate and approve at the Lapse issuer. Use **Return to JARVIS** on the callback page or return manually and tap **Check connection**. The screen reloads authenticated connection state. The deep link carries no token and cannot confer access.

Use **View items** or ask Assistant “Show my Lapse items” or “Which subscriptions renew this month?” Category names resolve against the current delegated catalog. Unmatched or ambiguous categories are never expanded to all items. Choose **Include in daily briefing** separately. **Manage permissions** pauses reads. **Disconnect Lapse** attempts remote revocation and clears local access. If remote revocation cannot be confirmed, revoke the grant in Lapse as well.

## API boundary

- The mobile app starts a link with authenticated `POST /plugins/lapse/connect` and `{"mode":"live"}`. The API creates five-minute single-use state bound to the account and seals the PKCE verifier. The browser visits `/oauth/authorize` with S256, `items:read` and audience `urn:lapse:integrations:v1`.
- The callback consumes state, checks issuer and exchanges the code using client-secret Basic authentication and the verifier. The server validates the opaque grant through `GET /integrations/v1/identity`. Refresh requires rotation and the same pairwise subject. A lost rotation response requires reauthorization.
- Reads use `GET /integrations/v1/items`, `/items/:id` and `/categories` under the same prefix. Item lists use the grant’s default visibility for events and expirations, the profile timezone and optional inclusive date window. Paging is bounded at eight upstream pages per request. The mobile overview returns the first 12 items. Briefing limits the selection to three upcoming items. Legacy grants expose expirations only. Notes, meeting links and custom notification messages stay out of the projected results. Signed application logs contain no provider secrets or Lapse item bodies.
- Read permission and briefing consent are checked per user. Disabled or unconfigured linking, expired authorization and unavailable upstream reads have separate states. Local test fixtures are available to isolated tests only. Production refuses mock mode.

## Optional delegated changes in V3

For a new isolated write-capable client, the allowed Lapse registration scopes may include items:read items:create items:update items:delete. Register the minimum needed with LAPSE_INTEGRATION_CLIENT_SCOPES. Changing an existing client registration can revoke existing authorizations. Coordinate changes with its operator. Existing grants keep their old permissions. To upgrade, disconnect and give fresh consent. Do not send client secrets to the mobile app.

The authenticated connection request may add a scopes array containing any of items:create, items:update and items:delete. JARVIS always requests items:read. It seals the requested scopes with the PKCE verifier, rejects mismatched grants, checks the pairwise subject on rotation and never upgrades permissions through a local switch. Renewals use the upstream update grant and a separate local permission.

The actions endpoint accepts a fresh requestId UUID, a tool and strict args. lapse.categories reads the current EVENT or EXPIRATION catalog. lapse.events.create creates a one-time reminder using itemName, mcId and an event with startDate, allDay, timezone and startTime for timed events. lapse.items.create supports custom expirations. lapse.items.update supports renaming and rescheduling simple one-time events. lapse.items.renew needs the outstanding date and a later date. lapse.items.delete removes the selected item. All changes to an existing item require the current itemId, version and expectedName.

Every write is staged first. Review the target and confirm within five minutes or cancel. JARVIS rechecks the live grant, uses an execution UUID as the idempotency key and validates the current quoted ETag before edits. A successful write must return a matching receipt and authenticated readback. Deletion requires HTTP 204 and subsequent absence. After an ambiguous outcome, inspect the actual record in Lapse before making a new request. No automatic replay occurs.
