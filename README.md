# Schedule Alarm

Schedule Alarm turns school schedules and appointments into automatic alarms. Upload a photo, screenshot, PDF, or text — the app reads the date and time, creates recurring events, and wakes you up 1–3 hours before, with custom ringtones, multiple alarms, and a calendar view. Offline-first, no account needed.

## Features

- Upload a photo, screenshot, PDF, or plain text; the app parses the date and time (manual edit always available)
- Recurring events (e.g. every Mon & Wed)
- Wake-up offset per event: 1h / 1.5h / 2h / 3h / custom, multiple alarms per event
- Custom ringtone (built-in + upload your own), snooze
- Calendar view of all schedules and appointments
- In-app alarm (local notification) + "Add to Clock" link on Android as a backup
- Offline-first, no account, no sync

## Honest limits

- The in-app alarm is a local notification, not the system Clock app. It does not appear in Clock.
- Android: the alarm channel requests DND bypass, but the app does not request Do Not Disturb access and declares no exact-alarm permission. On Android 12+, alarms are best-effort and can be delayed by Doze or battery optimization. Use "Add to Clock" on Android for a guaranteed Clock alarm.
- iPhone: weaker — iOS has no API to set Clock alarms, and notifications respect the silent switch. Do not rely on it as a sole wake-up on iPhone.
- Alarms cannot ring when the phone is fully powered off.

## Run

```bash
npm install
npx expo start
```

Scan the QR code in Expo Go (Android first).

## Stack

React Native + Expo (TypeScript), AsyncStorage, expo-notifications.

## Design

Figma: https://www.figma.com/design/39o9huqbVVxGDwcO85PRgE
