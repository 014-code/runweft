# Runweft mobile

An Android-first native client built with Expo 58, React Native and React Native
Paper. Connect to your own Runweft service; model API keys stay on the server.

## Build and run

From this directory:

```sh
npm ci
npx expo run:android --variant release
```

Use JDK 17 and the Android SDK selected by Expo. Generate native projects with
`npx expo prebuild --platform android`; `android/` and `ios/` are ignored by Git.
The Windows config plugin limits CMake object-path length without changing the
Windows registry. Local development can use the generated debug signing key;
configure your own production signing before distributing a release.

`npm start` runs Metro. `npm run web` is a UI preview and does not replace native
testing of secure storage, recording, calendar, uploads or notifications. Use a
native build for full device capabilities. `eas.json` provides optional preview
and production profiles for the owner's Expo account.

## Connect

Enter the server's HTTPS origin and personal access credential. The credential
is stored with SecureStore; the URL is stored with AsyncStorage. Web previews do
not persist credentials. The Android emulator can reach the host service through
`http://10.0.2.2:8787`. Public connections require HTTPS.

Settings provide a connection check, theme selection, system-notification and
precise-alarm permissions, remote-push registration/revocation, and memory management.
The inbox retains task results and confirmations with server-side read state.

## Conversations and device actions

Model drafts stream over authenticated SSE. Committed events are synchronized
separately; a collapsible activity row displays commands, tools and compaction.
Stopping work requests cancellation on the server. Closing the app does not
cancel a task. Saved request IDs support reconnect without resubmitting a task.

Attachments upload to the selected workspace (50 MiB maximum). Approved image and
video deliveries can be previewed; other files use the native sharing flow.
Calendar queries/changes require device permission and explicit confirmation,
then return actual native readback to the original conversation.

The microphone records up to 120 seconds and sends audio to the connected server
for CPU Whisper transcription. Text is appended to the editable draft, never
automatically sent. Cancel and retry are available. The server needs its standard
worker image; no Google speech service or additional speech API key is required.

## Notifications and memory

Already-synchronized reminders are scheduled by the OS. Task notifications can
use the owner's Expo/FCM/APNs setup; see [push configuration](../../docs/push.md).
Without that setup, task results synchronize while the app is open or on reconnect.
Permissions, system force-stop and platform availability affect delivery.

The memory page reads actual SDK facts and sources. Correction/forgetting opens
an editable conversational request; only sending and receiving a successful SDK
receipt changes memory. See [memory management](../../docs/memory-management.md).

## Development checks

`npm run typecheck` checks the client. Build a native app when changing native
modules, config plugins or platform permissions. Calendar contracts, activity
grouping and voice-draft helpers have focused tests in the root `tests/` directory.
Android emulator checks do not establish physical Android or iOS support.
