import React, { useEffect, useState } from 'react'
import { AppState, View } from 'react-native'
import { Button, Card, Icon, Text } from 'react-native-paper'
import { api, type Connection, type Reminder, type Session, type Todo } from './api'
import { Empty } from './components'
import { useAppearance } from './theme'

const time = (value: number) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
export default function PersonalTodos({ connection, sessions, open, fail }: { connection: Connection; sessions: Session[]; open(s: Session): void; fail(e: unknown): void }) {
  const { colors } = useAppearance(), [todos, setTodos] = useState<Todo[]>([]), [reminders, setReminders] = useState<Reminder[]>([]), [closed, setClosed] = useState(false)
  async function refresh() {
    try {
      const [todoFeed, reminderFeed] = await Promise.all([api<{ todos: Todo[] }>(connection, `todos?closed=${closed}`), api<{ reminders: Reminder[] }>(connection, 'reminders')])
      setTodos(todoFeed.todos); setReminders(reminderFeed.reminders)
    } catch (e) { fail(e) }
  }
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh() }, 4000)
    return () => clearInterval(timer)
  }, [connection.url, closed])
  function source(id: string) { open(sessions.find(s => s.id === id) ?? { id, created_at: '' }) }
  const linked = new Set(todos.map(t => t.reminder).filter(Boolean))
  return <>
    <Text variant="headlineMedium">留给自己的事</Text>
    <Text style={{ color: colors.muted, lineHeight: 23 }}>在对话里说“记个待办”或“明天下午三点提醒我”。截止时间和提醒分开保存，提醒过也不会自动完成。</Text>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Button onPress={refresh}>刷新</Button><Button onPress={() => setClosed(!closed)}>{closed ? '只看未完成' : '查看全部'}</Button></View>
    {todos.map(todo => <Card key={todo.id} mode="contained" onPress={() => source(todo.session)}><Card.Content style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 9 }}><Icon source={todo.status === 'done' ? 'checkbox-marked-circle-outline' : 'checkbox-blank-circle-outline'} color={colors.teal} size={23} /><Text variant="titleMedium" style={{ flex: 1 }}>{todo.title}</Text></View>
      <Text style={{ color: colors.muted }}>{todo.due ? `截止：${time(todo.due)} 北京时间` : '未设置截止时间'}</Text>
      {todo.remind_at !== null && <Text style={{ color: colors.muted }}>提醒：{time(todo.remind_at)} · {todo.reminder_status === 'active' ? '待提醒' : todo.reminder_status === 'fired' ? '已提醒，待办仍未完成' : '已结束'}</Text>}
      <Button compact onPress={() => source(todo.session)}>打开来源对话 · 修改时间或内容</Button>
      <View style={{ flexDirection: 'row' }}>{(todo.status === 'open' ? ['done', 'cancelled'] : ['open']).map(status => <Button key={status} onPress={async () => { try { await api(connection, `sessions/${todo.session}/todos/${todo.id}`, { status }); await refresh() } catch (e) { fail(e) } }}>{({ done: '完成', cancelled: '取消', open: '重新打开' } as Record<string, string>)[status]}</Button>)}</View>
    </Card.Content></Card>)}
    {reminders.filter(r => !linked.has(r.id) && ['active', 'fired'].includes(r.status)).map(r => <Card key={r.id} mode="contained" onPress={() => source(r.session)}><Card.Content style={{ gap: 10 }}>
      <Text variant="titleMedium">{r.text}</Text><Text style={{ color: colors.muted }}>{time(r.due)} 北京时间 · {r.status === 'active' ? '待提醒' : '已提醒'}</Text>
      <View style={{ flexDirection: 'row' }}>{(['done', 'cancelled'] as const).map(status => <Button key={status} onPress={async () => { try { await api(connection, `sessions/${r.session}/reminders/${r.id}`, { status }); await refresh() } catch (e) { fail(e) } }}>{status === 'done' ? '标记完成' : '取消提醒'}</Button>)}</View>
    </Card.Content></Card>)}
    {!todos.length && !reminders.some(r => ['active', 'fired'].includes(r.status)) && <Empty icon="checkbox-marked-circle-outline" title="现在没有待办" detail="从对话记下下一件事。" />}
  </>
}
