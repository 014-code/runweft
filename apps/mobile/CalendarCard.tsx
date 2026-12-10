import React, { useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { Button, Card, Chip, Icon, List, Text } from 'react-native-paper'
import { api, type CalendarAction, type Connection } from './api'
import { Calendar, allowCalendar, calendarDeviceId, createLocalCalendar, executePhoneCalendar, previewCalendarEvent, type CalendarEventPreview } from './calendar-device'
import { useAppearance } from './theme'

export default function CalendarCard({ action, connection, refresh, fail }: { action: CalendarAction; connection: Connection; refresh(): Promise<void>; fail(e: unknown): void }) {
  const { colors } = useAppearance(), [busy, setBusy] = useState(false), [calendars, setCalendars] = useState<Calendar.Calendar[]>([]), [selected, setSelected] = useState('')
  const [original, setOriginal] = useState<CalendarEventPreview>()
  const executing = useRef(false)
  const input = action.input, terminal = ['succeeded', 'failed', 'denied'].includes(action.status)
  const needsOriginal = ['update', 'delete'].includes(input.operation) && action.status === 'pending'
  const time = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  async function choose(create = false) {
    setBusy(true)
    try {
      if (create) { const id = await createLocalCalendar(); setSelected(id) }
      const choices = await allowCalendar(); setCalendars(choices)
      if (needsOriginal) { const event = await previewCalendarEvent(input); setOriginal(event); setSelected(event.calendarId) }
      else if (!create && !selected) setSelected(input.calendarId || choices.find(c => c.allowsModifications)?.id || '')
    } catch (e) { fail(e) } finally { setBusy(false) }
  }
  async function execute(denied = false) {
    if (executing.current) return
    executing.current = true
    setBusy(true)
    try {
      const device = await calendarDeviceId()
      await api(connection, `sessions/${action.session}/calendar/${action.id}/claim`, { device })
      const result = denied ? { status: 'denied', output: { reason: '主人在手机拒绝' } } : await executePhoneCalendar(connection.url, action, selected)
      await api(connection, `sessions/${action.session}/calendar/${action.id}`, { device, ...result, continue: !denied })
      await refresh()
    } catch (e) { fail(e) } finally { executing.current = false; setBusy(false) }
  }
  return <Card mode="contained" style={{ marginVertical: 12, backgroundColor: colors.surface }}><Card.Content style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', gap: 9 }}><Icon source="calendar-outline" size={23} color={colors.teal} /><Text variant="titleMedium">手机日历 · {({ calendars: '查看日历', list: '查询行程', create: '创建事件', update: '修改事件', delete: '删除事件' })[input.operation]}</Text></View>
    {original && <View style={{ gap: 5, padding: 12, borderRadius: 12, backgroundColor: colors.background }}>
      <Text style={{ color: colors.muted }}>{input.operation === 'delete' ? '即将删除的日程' : '修改前'}</Text><Text>{original.title}</Text>
      <Text>{time(original.start)} → {time(original.end)} 北京时间</Text>{!!original.location && <Text>{original.location}</Text>}
    </View>}
    {input.operation === 'update' && <Text style={{ color: colors.teal }}>修改后</Text>}
    {input.title && <Text>{input.title}</Text>}
    {input.start && <Text>{time(input.start)} → {time(input.end!)} 北京时间</Text>}
    {!!input.location && <Text>{input.location}</Text>}
    {input.allowConflict && <Text style={{ color: colors.error }}>本次请求允许时间重叠，请核对后执行。</Text>}
    <Text style={{ color: colors.muted }}>{terminal ? '已保存手机真实回执' : action.status === 'unknown' || action.status === 'running' ? '等待核对原操作；只检查实际结果，不重复写入。' : needsOriginal && !original ? '先读取本机原日程，核对名称和时间后再确认。' : '等待手机确认；尚未执行。操作后会把回执发送给你的服务并继续原对话。'}</Text>
    {!terminal && <>
      <Button compact disabled={busy} onPress={() => choose()}>{needsOriginal ? '读取原日程并核对' : '授权并选择手机日历'}</Button>
      <ScrollView horizontal>{calendars.filter(c => c.allowsModifications).map(c => <Chip key={c.id} disabled={busy || needsOriginal || !!input.calendarId} selected={(input.calendarId || selected) === c.id} onPress={() => setSelected(c.id)}>{c.title}</Chip>)}</ScrollView>
      {!needsOriginal && !calendars.some(c => c.allowsModifications) && <Button compact disabled={busy} onPress={() => choose(true)}>创建本地 Runweft 日历</Button>}
      <Button mode="contained" disabled={busy || (needsOriginal && !original)} loading={busy} onPress={() => execute()}>{action.status === 'unknown' || action.status === 'running' ? '检查原操作并继续' : input.operation === 'delete' ? '确认删除并继续' : input.operation === 'update' ? '确认修改并继续' : '在手机执行并继续'}</Button>
      {action.status === 'pending' && <Button disabled={busy} onPress={() => execute(true)}>拒绝</Button>}
    </>}
    {action.result && <>
      {action.result.output.reason && <Text style={{ color: colors.error }}>{String(action.result.output.reason)}</Text>}
      {action.result.output.event && <Text>{String(action.result.output.event.title)} · 已回读确认</Text>}
      {action.result.output.events && <Text>查询到 {action.result.output.events.length} 条安排{action.result.output.truncated ? '（结果已截断）' : ''}</Text>}
      {(action.result.output.conflicts ?? action.result.output.events ?? []).map((event: CalendarEventPreview, index: number) => <View key={`${event.id}-${index}`} style={{ padding: 10, borderLeftWidth: 2, borderLeftColor: action.result!.output.conflicts ? colors.error : colors.teal, gap: 4 }}>
        <Text>{event.title || '未命名日程'}</Text><Text style={ { color: colors.muted } }>{time(event.start)} → {time(event.end)} 北京时间</Text>
      </View>)}
      {action.result.output.deletedEventId && <Text>已检查原事件不再存在</Text>}
      <List.Accordion title="查看原始回执" style={{ backgroundColor: 'transparent' }} titleStyle={{ color: colors.muted, fontSize: 12 }}>
        <Text selectable style={{ color: colors.muted, fontSize: 12, lineHeight: 20 }}>{JSON.stringify(action.result.output, null, 2)}</Text>
      </List.Accordion>
    </>}
  </Card.Content></Card>
}
