import React, { useState } from 'react'
import { View } from 'react-native'
import { Button, Card, Chip, Icon, Text } from 'react-native-paper'
import type { TaskNotification } from './api'
import { useAppearance } from './theme'
import { Empty, useAppStyles } from './components'

export default function NotificationCenter({ items, refresh, read, open, fail }: {
  items: TaskNotification[]; refresh(): Promise<void>; read(id?: number): Promise<void>; open(session: string): void; fail(error: unknown): void
}) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const [filter, setFilter] = useState('all'), [busy, setBusy] = useState(false)
  const unread = items.filter(item => !item.read).length
  const visible = items.filter(item => filter === 'unread' ? !item.read : filter === 'attention' ? ['waiting', 'confirmation', 'blocked', 'interrupted', 'failed'].includes(item.status) : filter === 'reminders' ? item.status === 'reminder' : true)
  async function action(fn: () => Promise<void>) { setBusy(true); try { await fn() } catch (error) { fail(error) } finally { setBusy(false) } }
  return <>
    <Text style={styles.eyebrow}>YOUR INBOX</Text><Text style={styles.heading}>有结果了，{"\n"}随时回来看看。</Text>
    <Text style={styles.muted}>最近 100 条记录 · {unread} 条未读。任务结果、待确认事项和到期提醒都在这里。</Text>
    <View style={[styles.row, { flexWrap: 'wrap' }]}>{[{ id: 'all', text: '全部' }, { id: 'unread', text: '未读' }, { id: 'attention', text: '需要处理' }, { id: 'reminders', text: '提醒' }].map(choice =>
      <Chip key={choice.id} selected={choice.id === filter} onPress={() => setFilter(choice.id)}>{choice.text}</Chip>)}</View>
    <View style={styles.row}><Button compact icon="refresh" disabled={busy} onPress={() => action(refresh)}>刷新</Button><Button compact disabled={busy || !unread} onPress={() => action(() => read())}>全部标为已读</Button></View>
    {visible.map(item => <Card key={item.id} mode="contained" style={{ backgroundColor: colors.surface }} onPress={() => action(async () => { await read(item.id); open(item.session) })}>
      <Card.Content style={{ gap: 10 }}>
        <View style={styles.row}><Icon source={item.status === 'reminder' ? 'alarm-check' : ['failed', 'blocked', 'interrupted'].includes(item.status) ? 'alert-circle-outline' : ['waiting', 'confirmation'].includes(item.status) ? 'comment-question-outline' : 'check-circle-outline'} size={24} color={colors.teal} />
          <Text variant="titleSmall" style={{ flex: 1 }}>{item.title}</Text>{!item.read && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }} />}
        </View>
        <Text>{item.sessionName}</Text>{!!item.text && <Text style={styles.muted} numberOfLines={3}>{item.text}</Text>}
        <Text style={[styles.muted, { fontSize: 11 }]}>{new Date(item.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} · 点击回到原对话</Text>
      </Card.Content>
    </Card>)}
    {!visible.length && <Empty icon="bell-check-outline" title="这里已经看完了" detail="新的任务结果和提醒会出现在这里。" />}
    <Text style={styles.muted}>应用开启或重连后同步；应用关闭后的即时远程推送尚未接入。已预约提醒仍由手机系统定时通知。</Text>
  </>
}
