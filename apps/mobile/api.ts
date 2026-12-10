import * as SecureStore from 'expo-secure-store'
import * as Crypto from 'expo-crypto'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'

export type Connection = { url: string; token: string }
export type Session = { id: string; name?: string; created_at: string; activity?: number; status?: string }
export type Request = { id: string; status: string; error?: string; prompt: string; task?: string | null }
export type Delivery = { id: string; name: string; bytes: number; sha256: string; status: string }
export type Reminder = { id: string; session: string; text: string; due: number; status: 'active' | 'fired' | 'cancelled' | 'done' }
export type Todo = { id: string; session: string; title: string; status: 'open' | 'done' | 'cancelled'; due: number | null; reminder: string | null; remind_at: number | null; reminder_status: string | null }
export type CalendarAction = { id: string; session: string; task: string; status: string; device: string | null; input: { operation: 'calendars' | 'list' | 'create' | 'update' | 'delete'; calendarId?: string; eventId?: string; version?: string; title?: string; start?: string; end?: string; location?: string; allowConflict: boolean }; result: { status: string; output: Record<string, any> } | null }
export type ToolCall = { id: string; taskId?: string; name: string; status: string; args: Record<string, unknown>; result: { ok?: boolean; unknown?: boolean; output?: unknown } | null; resolution?: { conclusion: string; [key: string]: unknown } | null }
export type RuntimeEvent = { id: number; taskId?: string; type: string; time: string; data: Record<string, any> }
export type ChatMessage = { id?: number; taskId?: string; role: string; content: string }
export type TaskNotification = { id: number; session: string; task: string; status: string; time: string; title: string; sessionName: string; text: string; occurrence?: string; read?: boolean }
export type Snapshot = { messages: ChatMessage[]; requests: Request[];
  tasks?: { id: string; status: string; created_at: string }[]; activityEvents?: RuntimeEvent[]; reminders?: Reminder[]; todos?: Todo[]; calendarRequests?: CalendarAction[];
  toolCalls?: ToolCall[];
  events: { id: number; type: string; data: Record<string, any> }[]; cursor: number; deliveries: Delivery[];
  schedules: { id: string; prompt: string; due: number; interval_ms: number | null; enabled: number }[] }
export const uuid = () => Crypto.randomUUID()
export function normalizeUrl(value: string) {
  const url = new URL(value.trim())
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('请输入不含路径或参数的服务地址')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '10.0.2.2'].includes(url.hostname))) throw new Error('远程连接需要 HTTPS；本机开发可用 localhost 或 10.0.2.2')
  return url.origin
}
export async function saveConnection(connection: Connection) {
  await AsyncStorage.setItem('runweft.url', connection.url)
  if (Platform.OS !== 'web') await SecureStore.setItemAsync('runweft.token', connection.token)
}
export async function loadConnection(): Promise<Connection | null> {
  const url = await AsyncStorage.getItem('runweft.url')
  const token = Platform.OS === 'web' ? null : await SecureStore.getItemAsync('runweft.token')
  return url && token ? { url, token } : null
}
export async function forgetConnection() {
  if (Platform.OS !== 'web') await SecureStore.deleteItemAsync('runweft.token')
  await AsyncStorage.removeItem('runweft.url')
}
export async function api<T>(connection: Connection, route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', timeoutMs = 20000): Promise<T> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${connection.url}/v1/${route}`, { method, signal: controller.signal,
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`)
    return data
  } finally { clearTimeout(timer) }
}
// One durable unsent operation. A timeout retains the exact ID and payload.
export type Pending = { server: string; session: string; id: string; prompt: string; mode: 'message' | 'resume' }
export async function pendingOperation(): Promise<Pending | null> {
  const value = await AsyncStorage.getItem('runweft.pending')
  return value ? JSON.parse(value) : null
}
export async function submit(connection: Connection, operation: Pending) {
  if (operation.server !== connection.url) throw new Error('待发送消息属于另一台服务，请连接原服务后重试')
  await AsyncStorage.setItem('runweft.pending', JSON.stringify(operation))
  const result = await api(connection, `sessions/${operation.session}/messages`, { id: operation.id, prompt: operation.prompt, mode: operation.mode })
  await AsyncStorage.removeItem('runweft.pending')
  return result
}
export type PendingSchedule = { server: string; session: string; input: { id: string; prompt: string; due: number; intervalMs: number | null } }
export async function pendingSchedule(): Promise<PendingSchedule | null> {
  const value = await AsyncStorage.getItem('runweft.pendingSchedule')
  return value ? JSON.parse(value) : null
}
export async function submitSchedule(connection: Connection, operation: PendingSchedule) {
  if (operation.server !== connection.url) throw new Error('待确认安排属于另一台服务，请连接原服务后重试')
  await AsyncStorage.setItem('runweft.pendingSchedule', JSON.stringify(operation))
  await api(connection, `sessions/${operation.session}/schedules`, operation.input)
  await AsyncStorage.removeItem('runweft.pendingSchedule')
}
