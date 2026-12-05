# Notification Engine

Private in-app notification events are independent of push. Daily briefing, Radar and insight events have one owner-scoped key, read time and expiration. Each delivery attempt refers to the notification and specific device revision. Device registration binds an installation to an active authenticated session family. Token rotation and account reassociation invalidate the old revision. Logout, logout from all devices, session reuse revocation and device opt-out clear stored token material. Old queued sends are cancelled during the change. A provider handoff that already completed cannot be recalled.

The API encrypts Expo push tokens under an independent AES-256-GCM key with a fresh nonce and owner and installation binding. A keyed digest enforces active token uniqueness. No API returns tokens or operational identifiers. A delivery transaction serializes the bounded handoff with account and device changes. Revocation or a changed device revision prevents any later handoff. If a process is interrupted after submitting, its durable sending lease expires to an ambiguous outcome rather than dispatching again.

Push payloads default to generic JARVIS text and an opaque, owner-checked notification ID. Optional previews are limited to public Radar headlines. Briefing summaries and personal information stay in the authenticated app. The mobile controller resolves a tap from an authenticated notification route before opening a briefing, article or goal. Web uses the in-app center with no permission prompt.

## Providers and operational states

- `JARVIS_PUSH_MODE=disabled` is the default. `mock` uses deterministic synthetic tickets and receipts. `expo` calls the fixed Expo Push Service endpoints with bounded request deadlines.
- A submitted ticket means Expo received the request. An accepted receipt means the downstream push service accepted it. Device display and user readership are independent. Read state changes when the app opens a notification or the user marks it read.
- Expo receipts are queried separately, beginning after 15 minutes. Missing receipts can be rechecked within the 24-hour provider window. Timeouts and uncertain submissions or receipts remain ambiguous and are never sent again automatically. An explicit rate-limit rejection can create up to two later attempts. A `DeviceNotRegistered` result revokes the matching token revision only. [Expo Push Service](https://docs.expo.dev/push-notifications/sending-notifications/)
- Each bounded worker pass claims delivery attempts with PostgreSQL leases and fencing. Quiet hours postpone handoff within the local day. Expired events, inactive sessions, stale device registrations and no-longer-eligible updates are cancelled. A completed receipt or ambiguous request remains in history without storing its payload.

## Setup and commands

1. Apply the Phase 5 migration against local PostgreSQL. For mock or Expo, generate an independent 32-byte hex value as `JARVIS_PUSH_KEY` in the ignored root environment. Restart the API after changing provider mode.
2. For native testing, configure a dedicated Expo project, application identifiers, Android FCM and iOS APNs credentials. Use a compatible development build with Expo SDK 58 and the included `expo-notifications` config plugin. Set `EXPO_PUBLIC_EAS_PROJECT_ID` only if the EAS project ID is absent from app config. Enable Enhanced Push Security with a server-side `JARVIS_EXPO_PUSH_ACCESS_TOKEN` if the Expo project requires it. [Expo SDK](https://docs.expo.dev/versions/v58.0.0/sdk/notifications/) · [Push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/)
3. Turn on push under the account's notification preferences and choose **Enable on this device**. Native permission, token acquisition and authenticated registration are separate steps. Re-register installations after rotating the server encryption key. The previous ciphertext cannot be decrypted with a new key.

```sh
pnpm --filter @jarvis/api proactive deliver
pnpm --filter @jarvis/api proactive receipts
pnpm --filter @jarvis/api proactive prune
```

| Operation | Endpoint |
| --- | --- |
| Event list, unread count and detail | `GET /notifications`, `GET /notifications/unread`, `GET /notifications/:id` |
| Mark read | `PATCH /notifications/:id/read`, `PATCH /notifications/read-all` |
| Owner-scoped summary of provider and delivery | `GET /notifications/delivery` |
| Register and revoke this installation | `POST /devices`, `DELETE /devices/:installation` |
| Update schedule, push, quiet hours and previews | `PATCH /preferences` |

Briefings expire after 30 days, and Radar or insight events after seven days. Delivery metadata is bounded by event retention and a 30-day upper limit. Revoked device rows without tokens can be pruned after 90 days. The scheduler and `prune` command delete expired rows in bounded batches. Local tests cover provider submission and receipts without real APNs, FCM, Expo or InferHub credentials. Native permission prompts, real lock-screen display and native tap handling require an actual configured device.

## Production V1

V1 runs submission and due receipt checks in the bounded notification Cron pass. Daily cleanup runs directly in PostgreSQL. [Production operation](PRODUCTION_V1.md)
