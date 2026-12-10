import { useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { api, type Connection, type TaskNotification, type Reminder } from './api'
import { reminderAlreadyScheduled, syncReminderNotifications } from './reminder-notifications'

Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }) })
export async function enableNotifications() {
  if (Platform.OS === 'web') throw new Error('系统通知请使用 Android 或 iOS 客户端')
  if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('tasks', { name: '任务状态', importance: Notifications.AndroidImportance.DEFAULT })
  const permission = await Notifications.requestPermissionsAsync()
  return permission.granted
}

export function useTaskNotifications(connection: Connection | null, open: (session: string) => void) {
  const [items, setItems] = useState<TaskNotification[]>([]), [notice, setNotice] = useState<TaskNotification>()
  const [reminderSync, setReminderSync] = useState<{ scheduled: number; total: number; exact: boolean }>()
  const refresh = useRef<(reload?: boolean) => Promise<void>>(async () => {})
  useEffect(() => {
    setItems([]); setNotice(undefined); setReminderSync(undefined)
    if (!connection) return
    let disposed = false, busy = false, cursor: number | undefined, loaded = false
    const key = `runweft.notifications:${connection.url}`
    async function poll(reload = false) {
      if (busy || disposed || AppState.currentState === 'background') return
      busy = true
      try {
        const saved = await AsyncStorage.getItem(key)
        if (cursor === undefined && saved !== null) cursor = Number(saved)
        const baseline = cursor === undefined
        if (!loaded || reload) {
          const history = await api<{ items: TaskNotification[]; cursor: number }>(connection!, 'notifications')
          if (disposed) return
          setItems(history.items.slice().reverse()); loaded = true
          if (baseline) cursor = history.cursor
        }
        const feed = await api<{ items: TaskNotification[]; cursor: number; pushDevices?: string[] }>(connection!, `notifications?after=${cursor}`)
        if (disposed) return
        const reminders = await api<{ reminders: Reminder[] }>(connection!, 'reminders')
        if (disposed) return
        const synced = await syncReminderNotifications(connection!, reminders.reminders)
        if (disposed) return
        setReminderSync(synced)
        setItems(previous => [...new Map([...previous, ...feed.items].map(item => [item.id, item])).values()].sort((a, b) => b.id - a.id).slice(0, 100))
        const fresh = feed.items.filter(item => !item.read)
        if (!baseline && fresh.length) {
          setNotice(fresh.at(-1))
          const deviceId = await AsyncStorage.getItem('runweft.pushDevice')
          const remote = !!deviceId && feed.pushDevices?.includes(deviceId)
          if (Platform.OS !== 'web' && !remote && (await Notifications.getPermissionsAsync()).granted) {
            const presented = await Notifications.getPresentedNotificationsAsync()
            for (const item of fresh) {
              if (disposed) return
              if (await reminderAlreadyScheduled(connection!.url, item.occurrence)) continue
              const identifier = `${connection!.url}:${item.id}`
              if (presented.some(row => row.request.identifier === identifier || (row.request.content.data?.server === connection!.url && row.request.content.data?.notificationId === item.id))) continue
              await Notifications.scheduleNotificationAsync({ identifier, content: {
                title: item.title, body: item.sessionName, data: { session: item.session, server: connection!.url, notificationId: item.id },
              }, trigger: Platform.OS === 'android' ? { channelId: 'tasks' } : null })
            }
          }
        }
        cursor = feed.cursor
        await AsyncStorage.setItem(key, String(cursor))
      } catch { /* Connection status is shown by the main screen; keep cursor for catch-up. */ }
      finally { busy = false }
    }
    refresh.current = poll
    void poll()
    const timer = setInterval(() => { void poll() }, 3000)
    const state = AppState.addEventListener('change', value => { if (value === 'active') void poll(true) })
    return () => { disposed = true; refresh.current = async () => {}; clearInterval(timer); state.remove() }
  }, [connection?.url, connection?.token])
  useEffect(() => {
    if (!connection || Platform.OS === 'web') return
    function respond(response: Notifications.NotificationResponse | null) {
      const data = response?.notification.request.content.data
      if (data && data.server === connection?.url && typeof data.session === 'string') {
        open(data.session)
        if (typeof data.notificationId === 'number') void api(connection!, 'notifications/read', { id: data.notificationId }).then(() => {
          setItems(previous => previous.map(item => item.id === data.notificationId ? { ...item, read: true } : item))
        }).catch(() => {})
        void Notifications.clearLastNotificationResponseAsync()
      }
    }
    const subscription = Notifications.addNotificationResponseReceivedListener(respond)
    void Notifications.getLastNotificationResponseAsync().then(respond)
    return () => subscription.remove()
  }, [connection, open])
  async function markRead(id?: number) {
    if (!connection || !items.length) return
    const through = Math.max(...items.map(item => item.id))
    await api(connection, 'notifications/read', id === undefined ? { through } : { id })
    setItems(previous => previous.map(item => id === undefined ? { ...item, read: item.id <= through || item.read } : item.id === id ? { ...item, read: true } : item))
    setNotice(previous => id === undefined || previous?.id === id ? undefined : previous)
  }
  return { items, notice, reminderSync, markRead, refresh: () => refresh.current(true), dismiss: () => setNotice(undefined) }
}
