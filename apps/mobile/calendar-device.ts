import * as Calendar from 'expo-calendar/legacy'
import { listEvents } from 'expo-calendar'
import * as Crypto from 'expo-crypto'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import type { CalendarAction } from './api'
import { calendarOverlap } from './calendar-values'

export { Calendar }
// The legacy Android getEventsAsync query includes only events fully contained
// in its range. The current API queries intersecting CalendarContract instances,
// which is necessary for enclosing/cross-boundary appointments.
async function nativeEvents(ids: string[], start: Date, end: Date): Promise<Calendar.Event[]> {
  return await listEvents(ids, start, end) as unknown as Calendar.Event[]
}
export type DeviceReceipt = { status: 'succeeded' | 'failed' | 'unknown' | 'denied'; output: Record<string, any> }
type Journal = { input: CalendarAction['input']; calendarId: string; original?: Calendar.Event; eventId?: string; result?: DeviceReceipt }
export async function calendarDeviceId() {
  const key = 'runweft.calendar-device', old = await AsyncStorage.getItem(key)
  if (old) return old
  const id = Crypto.randomUUID(); await AsyncStorage.setItem(key, id); return id
}
export async function allowCalendar() {
  if (Platform.OS === 'web') throw new Error('请使用 Android 或 iOS 客户端的系统日历')
  const permission = await Calendar.requestCalendarPermissionsAsync()
  if (!permission.granted) throw new Error('未授予日历权限；未执行日历操作')
  return Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT)
}
export async function createLocalCalendar() {
  const calendars = await allowCalendar()
  const existing = calendars.find(c => c.title === 'Runweft' && c.allowsModifications && c.source?.isLocalAccount)
  if (existing) return existing.id
  if (Platform.OS === 'ios') {
    const sources = await Calendar.getSourcesAsync(), source = sources.find(s => s.type === Calendar.SourceType.LOCAL)
    if (!source) throw new Error('没有可写的本地日历来源，请在系统日历中添加账户')
    return Calendar.createCalendarAsync({ title: 'Runweft', name: 'Runweft', color: '#376d47', entityType: Calendar.EntityTypes.EVENT, sourceId: source.id, accessLevel: Calendar.CalendarAccessLevel.OWNER })
  }
  return Calendar.createCalendarAsync({ title: 'Runweft', name: 'Runweft', color: '#376d47', entityType: Calendar.EntityTypes.EVENT,
    source: { isLocalAccount: true, name: 'Runweft', type: Calendar.SourceType.LOCAL }, ownerAccount: 'personal', accessLevel: Calendar.CalendarAccessLevel.OWNER, timeZone: 'Asia/Shanghai' })
}
async function eventRow(event: Calendar.Event) {
  const fields = { id: event.id, calendarId: event.calendarId, title: event.title ?? '', start: new Date(event.startDate).toISOString(),
    end: new Date(event.endDate).toISOString(), location: event.location ?? '', notes: event.notes ?? '', allDay: event.allDay, recurrence: event.recurrenceRule ?? null }
  const version = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify(fields))
  return { id: fields.id, calendarId: fields.calendarId, title: fields.title, start: fields.start, end: fields.end, location: fields.location,
    allDay: fields.allDay, recurring: !!fields.recurrence, version }
}
export type CalendarEventPreview = Awaited<ReturnType<typeof eventRow>>
export async function previewCalendarEvent(input: CalendarAction['input']): Promise<CalendarEventPreview> {
  await allowCalendar()
  const original = await Calendar.getEventAsync(input.eventId!)
  const preview = await eventRow(original)
  if (preview.version !== input.version) throw new Error('原日程已变化，请在对话中重新查询后再操作。')
  if (input.calendarId && original.calendarId !== input.calendarId) throw new Error('原日程不属于指定日历。')
  return preview
}
const same = (e: Calendar.Event, p: CalendarAction['input']) => e.title === p.title && new Date(e.startDate).getTime() === Date.parse(p.start!) &&
  new Date(e.endDate).getTime() === Date.parse(p.end!) && (e.location ?? '') === (p.location ?? '')

export async function executePhoneCalendar(server: string, action: CalendarAction, selected?: string): Promise<DeviceReceipt> {
  const key = `runweft.calendar-operation:${server}:${action.id}`, raw = await AsyncStorage.getItem(key)
  const previous: Journal | null = raw ? JSON.parse(raw) : null
  if (previous?.result && previous.result.status !== 'unknown') return previous.result
  const input = action.input, mutating = ['create', 'update', 'delete'].includes(input.operation)
  const marker = `[Runweft:${action.id}]`
  let journal: Journal | null = previous, dispatched = !!previous
  async function saveResult(result: DeviceReceipt) {
    await AsyncStorage.setItem(key, JSON.stringify({ ...(journal ?? { input, calendarId: selected ?? '' }), result })); return result
  }
  try {
    const calendars = await allowCalendar()
    const writable = calendars.filter(c => c.allowsModifications)
    const calendarId = previous?.calendarId || input.calendarId || selected || writable[0]?.id
    if (input.operation === 'calendars') return saveResult({ status: 'succeeded', output: { calendars: calendars.map(c => ({ id: c.id, title: c.title, writable: c.allowsModifications })) } })
    if (input.operation === 'list') {
      const ids = input.calendarId ? [input.calendarId] : calendars.map(c => c.id)
      if (input.calendarId && !calendars.some(c => c.id === input.calendarId)) throw new Error('指定日历不在本机授权列表中')
      const events = ids.length ? await nativeEvents(ids, new Date(input.start!), new Date(input.end!)) : []
      return saveResult({ status: 'succeeded', output: { events: await Promise.all(events.slice(0, 80).map(eventRow)), truncated: events.length > 80, timeZone: 'Asia/Shanghai' } })
    }
    if (!calendarId || !writable.some(c => c.id === calendarId)) throw new Error('请选择本机允许修改的日历')
    // Existing intent is inspected, never executed again, including a crash
    // between the native write and saving its returned event ID.
    if (previous) {
      if (input.operation === 'create') {
        const events = await nativeEvents([calendarId], new Date(Date.parse(input.start!) - 86400000), new Date(Date.parse(input.end!) + 86400000))
        const matches = events.filter(e => e.notes?.includes(marker))
        if (matches.length === 1) return saveResult({ status: 'succeeded', output: { event: await eventRow(matches[0]!), recovered: true } })
      } else if (input.operation === 'update') {
        const event = await Calendar.getEventAsync(input.eventId!)
        if (same(event, input)) return saveResult({ status: 'succeeded', output: { event: await eventRow(event), recovered: true } })
      } else if (previous.original) {
        const events = await nativeEvents([previous.original.calendarId], new Date(previous.original.startDate), new Date(previous.original.endDate))
        if (!events.some(e => e.id === input.eventId)) return saveResult({ status: 'succeeded', output: { deletedEventId: input.eventId, originalAbsent: true, recovered: true } })
      }
      return saveResult({ status: 'unknown', output: { reason: '原操作结果无法确定；已保留记录，没有重复执行。请在系统日历核对。' } })
    }
    let original: Calendar.Event | undefined
    if (input.operation !== 'create') {
      original = await Calendar.getEventAsync(input.eventId!)
      if (original.calendarId !== calendarId) throw new Error('原事件不属于所选日历')
      if ((await eventRow(original)).version !== input.version) throw new Error('事件已变化，请重新查询后再修改')
      if (original.recurrenceRule || original.isDetached || original.allDay) throw new Error('本版不修改全天、重复事件或其例外，请在系统日历中处理')
    }
    if (input.operation !== 'delete' && !input.allowConflict) {
      const overlaps = (await nativeEvents(calendars.map(c => c.id), new Date(input.start!), new Date(input.end!)))
        .filter(e => calendarOverlap(e, input.start!, input.end!, input.eventId))
      if (overlaps.length) return saveResult({ status: 'failed', output: { reason: '时间冲突，未写入。请换时间或明确允许重叠后发起新请求。', conflicts: await Promise.all(overlaps.slice(0, 20).map(eventRow)) } })
    }
    journal = { input, calendarId, original }
    await AsyncStorage.setItem(key, JSON.stringify(journal)); dispatched = true
    if (input.operation === 'delete') {
      await Calendar.deleteEventAsync(input.eventId!)
      const events = await nativeEvents([calendarId], new Date(original!.startDate), new Date(original!.endDate))
      if (events.some(e => e.id === input.eventId)) throw new Error('删除后原事件仍存在')
      return saveResult({ status: 'succeeded', output: { deletedEventId: input.eventId, originalAbsent: true } })
    }
    const fields = { title: input.title!, startDate: new Date(input.start!), endDate: new Date(input.end!), timeZone: 'Asia/Shanghai',
      location: input.location ?? '', notes: input.operation === 'create' ? marker : original!.notes ?? '' }
    const eventId = input.operation === 'create' ? await Calendar.createEventAsync(calendarId, fields) : input.eventId!
    if (input.operation === 'update') await Calendar.updateEventAsync(eventId, fields)
    journal.eventId = eventId; await AsyncStorage.setItem(key, JSON.stringify(journal))
    const event = await Calendar.getEventAsync(eventId)
    if (!same(event, input)) throw new Error('日历写入后的回读与请求不一致')
    return saveResult({ status: 'succeeded', output: { event: await eventRow(event) } })
  } catch (error) {
    return saveResult({ status: mutating && dispatched ? 'unknown' : 'failed', output: { reason: error instanceof Error ? error.message : String(error), replayed: false } })
  }
}
