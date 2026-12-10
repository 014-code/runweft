import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Connection, Reminder } from './api'

const identifier = (server: string, occurrence: string) => `reminder:${server}:${occurrence}`
const key = (server: string) => `runweft.scheduled-reminders:${server}`
type Scheduled = Record<string, { due: number; text: string; notification: string; exact?: boolean }>

// Reconcile only this server's reminders. OS alarms are a cache, not the source
// of truth. Retain fired occurrence IDs so catch-up does not notify twice.
export async function syncReminderNotifications(connection: Connection, reminders: Reminder[]) {
  if (Platform.OS === 'web') return { exact: false, scheduled: 0, total: reminders.filter(r => r.status === 'active').length }
  const saved: Scheduled = JSON.parse(await AsyncStorage.getItem(key(connection.url)) ?? '{}')
  const permitted = (await Notifications.getPermissionsAsync()).granted
  const exact = Platform.OS === 'android' && (await Notifications.getExactAlarmPermissionsAsync()).granted
  const pending = await Notifications.getAllScheduledNotificationsAsync()
  const next = { ...saved }, active = reminders.filter(r => r.status === 'active' && r.due > Date.now()).slice(0, 48)
  for (const [id, old] of Object.entries(saved)) {
    const row = reminders.find(r => r.id === id)
    if (!row || ['cancelled', 'done'].includes(row.status)) {
      await Notifications.cancelScheduledNotificationAsync(old.notification)
      delete next[id]
    }
  }
  if (permitted) for (const row of active) {
    const notification = identifier(connection.url, `${row.id}:${row.due}`), old = saved[row.id]
    if (old?.notification === notification && old.text === row.text && old.exact === exact && pending.some(p => p.identifier === notification)) continue
    if (old) await Notifications.cancelScheduledNotificationAsync(old.notification)
    await Notifications.scheduleNotificationAsync({ identifier: notification,
      content: { title: '提醒到时间了', body: row.text, data: { server: connection.url, session: row.session, occurrence: `${row.id}:${row.due}` } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: row.due, channelId: 'tasks', delivery: exact ? 'alarmClock' : 'bestEffort' } })
    next[row.id] = { due: row.due, text: row.text, notification, exact }
  }
  await AsyncStorage.setItem(key(connection.url), JSON.stringify(next))
  return { exact, scheduled: permitted ? active.length : 0, total: reminders.filter(r => r.status === 'active').length }
}
export async function reminderAlreadyScheduled(server: string, occurrence?: string) {
  if (!occurrence || Platform.OS === 'web') return false
  const saved: Scheduled = JSON.parse(await AsyncStorage.getItem(key(server)) ?? '{}')
  return Object.values(saved).some(row => row.notification === identifier(server, occurrence))
}
export async function clearReminderNotifications(server: string) {
  if (Platform.OS === 'web') return
  const saved: Scheduled = JSON.parse(await AsyncStorage.getItem(key(server)) ?? '{}')
  for (const row of Object.values(saved)) await Notifications.cancelScheduledNotificationAsync(row.notification)
  await AsyncStorage.removeItem(key(server))
}
