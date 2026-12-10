# Remote task notifications

Runweft supports the Expo Push Service for native Android and iOS clients. You
provide the EAS project and its FCM/APNs credentials. No shared Runweft account,
push project or credential is bundled. Notification history and scheduled local
reminders work independently of remote push.

## Configure your build

1. Create your EAS project and configure its Android FCM v1 credentials or iOS
   APNs credentials, following the [Expo setup guide](https://docs.expo.dev/push-notifications/push-notifications-setup/).
2. Set `EXPO_PUBLIC_EAS_PROJECT_ID` to its UUID when building the app. For Android,
   set `RUNWEFT_GOOGLE_SERVICES_FILE` to the absolute path of your
   `google-services.json` before `npx expo prebuild --platform android`.
3. Build and install your native app. Connect to your service, allow system
   notifications and select **注册后台任务推送** in connection settings.
4. If Expo push access-token security is enabled for your project, provide
   `RUNWEFT_EXPO_ACCESS_TOKEN` in the service's private environment file and restart
   the service. Otherwise no server-side Expo credential is required.

Credentials and native configuration files stay outside Git. Set these build
values before generating native projects; an existing generated project needs
to be regenerated with your credentials. iOS signing/APNs and store distribution
remain the owner's build responsibilities.

## What is sent and saved

The authenticated `POST /v1/push/devices` registers an installation UUID, Expo
token and the server origin used by that device. `DELETE /v1/push/devices/:id`
revokes it. Registration starts at the current event cursor so existing history
does not produce a burst of old notifications. Re-registering the same token
preserves the cursor. Settings also revoke registration before disconnecting.
If the server is unreachable, reconnect to revoke; a locally removed app cannot
immediately notify an unreachable server.

The server projects committed task results and confirmation events into remote
notifications. The payload contains a generic title/body, session ID, event ID
and server origin; it excludes task text, file contents and access credentials.
The opaque device token is stored in the private service database and its backup.
The Expo relay and platform push provider process the notification payload.

`service_push_devices` stores registrations/cursors; `service_push_deliveries`
stores one send result per device/event, its ticket and later provider receipt.
`GET /v1/push/devices` shows status without exposing tokens:

| Status | Meaning |
| --- | --- |
| `sending` | Intent saved before contacting the relay. |
| `accepted` | Relay returned a ticket; device delivery is not yet established. |
| `provider_delivered` | Expo's later receipt reports handoff to FCM/APNs. This does not prove the owner saw it. |
| `failed` | Relay/provider explicitly rejected it; invalid device registrations are removed. |
| `unknown` | Response was lost or send interrupted; notification is not blindly sent again. |
| `revoked` | Registration was removed or its token replaced before the result was finalized. |

Receipt queries are read-only and may repeat. An interrupted send is kept unknown
across service restarts. Read events are skipped; reminders remain scheduled by
the mobile OS, avoiding a second remote reminder. Registered clients use remote
task banners instead of also generating local banners for the same feed; the
in-app inbox always retains the original event. Revoking remote registration
restores the foreground local-notification path.

## Deployment and verification

Use [the service deployment guide](../deploy/README.md) for systemd, HTTPS,
credential rotation and backups. The server needs outbound HTTPS to
`exp.host`; notification tokens do not enter task containers. The app's server
origin must remain reachable for tapping a notification to open its conversation.

Without a configured project, the app displays a configuration message instead
of reporting registration success. Server registration, cursor persistence,
transport failure, receipt handling and authentication are covered by local
tests using a substitute push transport. They do not establish actual FCM/APNs
delivery. Verify background delivery with your configured native build/device;
OS force-stop, permissions and provider availability affect delivery.
