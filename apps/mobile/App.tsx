import React, { useCallback, useEffect, useState } from 'react'
import { AppState, Platform, ScrollView, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Provider as PaperProvider, Button, Card, Chip, Dialog, Divider, Icon, IconButton, Portal, SegmentedButtons, Snackbar, Text, TextInput, TouchableRipple } from 'react-native-paper'
import { api, forgetConnection, loadConnection, normalizeUrl, saveConnection, uuid, pendingSchedule, submitSchedule, type Connection, type Session, type Snapshot } from './api'
import { AppearanceProvider, useAppearance, type AppearanceMode } from './theme'
import { Empty, Mark, useAppStyles, statusText } from './components'
import Chat from './Chat'
import PersonalTodos from './PersonalTodos'
import NotificationCenter from './NotificationCenter'
import MemoryManager from './MemoryManager'
import { registerPush, unregisterPush } from './push'
import * as Notifications from 'expo-notifications'
import { enableNotifications, useTaskNotifications } from './notifications'
import { clearReminderNotifications } from './reminder-notifications'
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons'
import AsyncStorage from '@react-native-async-storage/async-storage'

function Shell() {
  const { colors, dark, mode, setMode } = useAppearance(), styles = useAppStyles()
  const [connection, setConnection] = useState<Connection | null>(null), [ready, setReady] = useState(false)
  const [url, setUrl] = useState(''), [token, setToken] = useState(''), [busy, setBusy] = useState(false)
  const [sessions, setSessions] = useState<Session[]>([]), [selected, setSelected] = useState<Session & { draft?: string }>()
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [tab, setTab] = useState<'home' | 'tasks' | 'inbox' | 'settings'>('home'), [error, setError] = useState('')
  const [newDialog, setNewDialog] = useState(false), [title, setTitle] = useState('')
  const [seen, setSeen] = useState<Record<string, number>>({})
  const openNotification = useCallback((id: string) => setSelected(sessions.find(s => s.id === id) ?? { id, created_at: new Date().toISOString() }), [sessions])
  const notifications = useTaskNotifications(connection, openNotification)
  const fail = (error: unknown) => setError(error instanceof Error ? error.message : String(error))
  useEffect(() => { loadConnection().then(value => { setConnection(value); if (value) setUrl(value.url) }).catch(fail).finally(() => setReady(true)) }, [])
  async function refresh(value = connection) {
    if (!value) return
    try { setSessions((await api<{ sessions: Session[] }>(value, 'sessions')).sessions) } catch (error) { fail(error) }
  }
  useEffect(() => { if (connection) void refresh() }, [connection, selected, notifications.notice?.id])
  useEffect(() => {
    if (!connection || selected) return
    // The service may still be starting when the app reopens. Retry the home
    // list while visible so a failed first fetch does not look like empty data.
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh() }, 5000)
    return () => clearInterval(timer)
  }, [connection, selected])
  useEffect(() => {
    const listener = AppState.addEventListener('change', state => { if (state === 'active' && connection && !selected) void refresh() })
    return () => listener.remove()
  }, [connection, selected])
  useEffect(() => { if (connection) void AsyncStorage.getItem(`runweft.seen:${connection.url}`).then(value => setSeen(value ? JSON.parse(value) : {})).catch(fail) }, [connection?.url])
  function markSeen(session: string, cursor: number) {
    if (!connection) return
    setSeen(previous => {
      if ((previous[session] ?? 0) >= cursor) return previous
      const next = { ...previous, [session]: cursor }
      void AsyncStorage.setItem(`runweft.seen:${connection.url}`, JSON.stringify(next)).catch(fail)
      return next
    })
  }
  async function connect() {
    setBusy(true)
    try {
      const value = { url: normalizeUrl(url), token: token.trim() }
      await api(value, 'sessions'); await saveConnection(value); setConnection(value); setToken(''); setTab('home')
    } catch (error) { fail(error) } finally { setBusy(false) }
  }
  async function create() {
    if (!connection) return
    setBusy(true)
    try {
      const name = title.trim() || '新的开始', id = uuid()
      await api(connection, 'sessions', { id, title: name })
      const session = { id, name, created_at: new Date().toISOString() }
      setNewDialog(false); setTitle(''); setSelected(session)
    } catch (error) { fail(error) } finally { setBusy(false) }
  }
  const connectionForm = <View style={{ gap: 18 }}>
    <View style={{ marginTop: 20 }}><Mark size={60} /></View>
    <Text style={styles.eyebrow}>YOUR PERSONAL AGENT</Text>
    <Text style={styles.heading}>你的想法，{"\n"}随时继续。</Text>
    <Text style={{ color: colors.muted, lineHeight: 24 }}>连接自己的 Runweft 云主机。任务留在云端，进度随你同行。</Text>
    <TextInput label="云主机地址" placeholder="https://agent.example.com" mode="outlined" value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
    <TextInput label="个人访问凭据" mode="outlined" value={token} onChangeText={setToken} secureTextEntry autoCapitalize="none" autoCorrect={false} />
    <Button mode="contained" icon="arrow-right" contentStyle={{ height: 50, flexDirection: 'row-reverse' }} loading={busy} disabled={busy || !url || !token} onPress={connect}>连接我的 Runweft</Button>
    <View style={[styles.row, { alignItems: 'flex-start', paddingTop: 8 }]}><Icon source="shield-lock-outline" size={18} color={colors.muted} />
      <Text style={[styles.muted, { flex: 1 }]}>模型 Key 仅保存在服务端。{Platform.OS === 'web' ? '网页预览不保存访问凭据。' : '访问凭据保存在设备安全存储中。'}</Text></View>
  </View>
  return <SafeAreaView style={[styles.screen, { width: '100%', maxWidth: 620, alignSelf: 'center' }]} edges={['top', 'bottom']}>
    <StatusBar style={dark ? 'light' : 'dark'} />
    {!ready ? <View /> : selected && connection ? <Chat key={`${connection.url}:${selected.id}`} connection={connection} session={selected} initialText={selected.draft} back={() => setSelected(undefined)} fail={fail} seen={cursor => markSeen(selected.id, cursor)} /> : <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {!connection ? connectionForm : tab === 'settings' && memoryOpen ? <>
          <Button icon="arrow-left" onPress={() => setMemoryOpen(false)}>返回设置</Button>
          <MemoryManager connection={connection} fail={fail} compose={async prompt => {
            const id = uuid(), name = '记忆管理'
            await api(connection, 'sessions', { id, title: name })
            setSelected({ id, name, created_at: new Date().toISOString(), draft: prompt })
          }} />
        </> : tab === 'settings' ? <>
          <Text style={styles.eyebrow}>CONNECTION</Text><Text style={styles.heading}>只属于你的空间</Text>
          <Text variant="titleMedium">外观</Text>
          <SegmentedButtons value={mode} onValueChange={value => { void setMode(value as AppearanceMode).catch(fail) }} buttons={[{ value: 'system', label: '跟随系统' }, { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }]} />
          <Card mode="contained" style={{ backgroundColor: colors.surface }}><Card.Content style={{ gap: 12 }}><Icon source="brain" size={30} color={colors.teal} /><Text variant="titleMedium">记住重要的事</Text><Text style={styles.muted}>查看长期记忆及来源，通过对话更正或遗忘。</Text><Button mode="outlined" onPress={() => setMemoryOpen(true)}>管理我的记忆</Button></Card.Content></Card>
          <Card mode="contained" style={{ backgroundColor: colors.surface }}><Card.Content style={{ gap: 12 }}><Icon source="cloud-check-outline" size={30} color={colors.teal} />
            <Text variant="titleMedium">已连接个人服务</Text><Text selectable style={styles.muted}>{connection.url}</Text>
            <Divider /><Text style={styles.muted}>服务端运行任务。已同步的提醒由手机系统预约；后台任务推送需要安装包配置自己的推送项目，并在此注册设备。</Text>
            <Text style={styles.muted}>{notifications.reminderSync ? `手机已预约 ${notifications.reminderSync.scheduled} / ${notifications.reminderSync.total} 条待提醒（最多 48 条）。` : '正在同步手机提醒…'} 请保持通知权限开启。离线期间在其他设备取消的提醒，需本机重连同步后才会撤销。</Text>
            <Button mode="outlined" onPress={() => refresh()}>检查连接</Button>
            {Platform.OS === 'android' && <Button icon="alarm-check" mode="outlined" onPress={async () => { try { const result = await Notifications.requestExactAlarmPermissionsAsync(); setError(result.granted ? '准点提醒权限已开启，预约将在同步后更新' : '未授权准点提醒，将使用可能延迟的普通通知') } catch (e) { fail(e) } }}>授权准点提醒</Button>}
            {Platform.OS === 'android' && <Text style={styles.muted}>{notifications.reminderSync?.exact ? '准点提醒权限已开启' : '未开启准点提醒；普通通知可能延迟'}</Text>}
            <Button icon="bell-outline" mode="outlined" onPress={async () => { try { setError(await enableNotifications() ? '系统通知已启用；提醒将在下次同步后预约到手机' : '通知权限未开启，可在系统设置中允许') } catch (e) { fail(e) } }}>启用系统通知</Button>
            <Button icon="bell-badge-outline" mode="outlined" onPress={async () => { try { await registerPush(connection); setError('设备已注册。推送接收仍取决于平台配置与系统权限。') } catch (e) { fail(e) } }}>注册后台任务推送</Button>
            <Button onPress={async () => { try { await unregisterPush(connection); setError('已撤销本机后台推送') } catch (e) { fail(e) } }}>撤销本机推送</Button>
            <Button textColor={colors.error} onPress={async () => { try { await unregisterPush(connection); await clearReminderNotifications(connection.url); await forgetConnection(); setConnection(null); setSessions([]); setToken(''); setMemoryOpen(false) } catch (e) { fail(e) } }}>断开并清除设备凭据</Button>
          </Card.Content></Card>
        </> : tab === 'inbox' ? <NotificationCenter items={notifications.items} refresh={notifications.refresh} read={notifications.markRead} open={openNotification} fail={fail} /> : tab === 'tasks' ? <Tasks connection={connection} sessions={sessions} open={setSelected} fail={fail} /> : <>
          <View style={[styles.row, { justifyContent: 'space-between' }]}><View style={styles.row}><Mark size={34} /><Text style={{ fontSize: 19, fontWeight: '600', letterSpacing: -.4 }}>Runweft</Text></View><IconButton icon="refresh" onPress={() => refresh()} /></View>
          <View style={{ gap: 9, marginVertical: 12 }}><Text style={styles.eyebrow}>A LITTLE LESS TO DO</Text><Text style={styles.heading}>交给它，{"\n"}去过你的生活。</Text><Text style={{ color: colors.muted, lineHeight: 23 }}>处理文件、合成视频、完成琐事。{"\n"}你的个人 Agent，在云端接着做。</Text></View>
          <Card mode="contained" style={{ backgroundColor: colors.hero }} onPress={() => setNewDialog(true)}><Card.Content style={{ gap: 16 }}>
            <View style={[styles.row, { justifyContent: 'space-between' }]}><Icon source="creation-outline" size={30} color={colors.accent} /><Icon source="arrow-top-right" size={24} color={colors.accent} /></View>
            <Text variant="titleLarge">开始一件新事情</Text><Text style={{ color: colors.heroText, lineHeight: 21 }}>一句话描述目标，也可以带上你的素材。</Text>
          </Card.Content></Card>
          {notifications.items.length > 0 && <Card mode="contained" style={{ backgroundColor: colors.surface }} onPress={() => setTab('inbox')}><Card.Content style={styles.row}><Icon source="bell-outline" size={20} color={colors.teal} /><View style={{ flex: 1 }}><Text variant="titleSmall">通知中心 · {notifications.items.filter(item => !item.read).length} 条未读</Text><Text numberOfLines={1} style={styles.muted}>{notifications.items[0]!.title} · {notifications.items[0]!.sessionName}</Text></View><Icon source="chevron-right" size={18} color={colors.muted} /></Card.Content></Card>}
          <View style={[styles.row, { justifyContent: 'space-between', marginTop: 10 }]}><Text variant="titleMedium">最近的对话</Text><Text style={styles.muted}>{sessions.length} 个空间</Text></View>
          {!sessions.length && <Empty icon="chat-processing-outline" title="从第一句开始" detail="你的对话、任务和结果会保存在这里。" />}
          {sessions.map(session => <Card key={session.id} onPress={() => setSelected(session)} mode="contained" style={{ backgroundColor: colors.surface }}>
            <Card.Content style={styles.row}><View style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' }}><Icon source="forum-outline" size={20} color={colors.teal} /></View>
              <View style={{ flex: 1 }}><Text variant="titleSmall" numberOfLines={1}>{session.name ?? '未命名对话'}</Text><Text style={styles.muted}>{new Date(session.created_at).toLocaleDateString()} · {statusText[session.status ?? ''] ?? '云端会话'}</Text></View>
              {(session.activity ?? 0) > (seen[session.id] ?? 0) && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }} />}
              <Icon source="chevron-right" size={20} color={colors.muted} /></Card.Content>
          </Card>)}
        </>}
      </ScrollView>
      {connection && <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: 6 }}>
        {([{ id: 'home', icon: 'chat-outline', text: '对话' }, { id: 'tasks', icon: 'clock-outline', text: '任务' }, { id: 'inbox', icon: 'bell-outline', text: `通知${notifications.items.some(item => !item.read) ? ' ·' : ''}` }, { id: 'settings', icon: 'tune-variant', text: '连接' }] as const).map(item =>
          <TouchableRipple key={item.id} onPress={() => setTab(item.id)} accessibilityRole="tab" accessibilityLabel={item.text} accessibilityState={{ selected: tab === item.id }} style={{ flex: 1 }}>
            <View style={{ alignItems: 'center', paddingVertical: 4, gap: 3 }}><View style={{ width: 42, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: tab === item.id ? colors.user : 'transparent' }}><Icon source={item.icon} size={23} color={tab === item.id ? colors.accent : colors.muted} /></View><Text style={{ fontSize: 10, color: tab === item.id ? colors.accent : colors.muted }}>{item.text}</Text></View>
          </TouchableRipple>)}
      </View>}
    </>}
    <Portal><Dialog visible={newDialog} onDismiss={() => setNewDialog(false)}><Dialog.Title>开始新对话</Dialog.Title><Dialog.Content><TextInput label="给这件事起个名字" mode="outlined" value={title} onChangeText={setTitle} autoFocus /></Dialog.Content><Dialog.Actions><Button onPress={() => setNewDialog(false)}>取消</Button><Button onPress={create} loading={busy} disabled={busy}>开始</Button></Dialog.Actions></Dialog></Portal>
    <Snackbar visible={!!notifications.notice && !error} onDismiss={notifications.dismiss} duration={6000} action={{ label: '查看', onPress: () => { if (notifications.notice) openNotification(notifications.notice.session); notifications.dismiss() } }}>{notifications.notice?.title} · {notifications.notice?.sessionName}</Snackbar>
    <Snackbar visible={!!error} onDismiss={() => setError('')} duration={7000} action={{ label: '知道了', onPress: () => setError('') }}>{error}</Snackbar>
  </SafeAreaView>
}

function Tasks(props: { connection: Connection; sessions: Session[]; open(s: Session): void; fail(e: unknown): void }) {
  const [view, setView] = useState('personal')
  return <><SegmentedButtons value={view} onValueChange={setView} buttons={[{ value: 'personal', label: '个人待办' }, { value: 'agent', label: 'Agent 任务' }]} />
    {view === 'personal' ? <PersonalTodos {...props} /> : <AgentTasks {...props} />}</>
}

function AgentTasks({ connection, sessions, open, fail }: { connection: Connection; sessions: Session[]; open(session: Session): void; fail(error: unknown): void }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const [items, setItems] = useState<{ session: Session; snapshot: Snapshot }[]>([])
  const [dialog, setDialog] = useState(false), [prompt, setPrompt] = useState(''), [minutes, setMinutes] = useState('10'), [repeat, setRepeat] = useState('once'), [selected, setSelected] = useState(''), [busy, setBusy] = useState(false)
  const [hasPending, setHasPending] = useState(false)
  async function refresh() {
    try { setItems(await Promise.all(sessions.map(async session => ({ session, snapshot: await api<Snapshot>(connection, `sessions/${session.id}/snapshot`) })))) } catch (error) { fail(error) }
  }
  useEffect(() => { void refresh(); void pendingSchedule().then(value => setHasPending(!!value)) }, [connection.url, sessions])
  async function schedule() {
    setBusy(true)
    try {
      let operation = await pendingSchedule()
      if (!operation) {
        const value = Number(minutes)
        if (!Number.isInteger(value) || value < 1) throw new Error('请输入至少 1 分钟的整数')
        const session = selected || sessions[0]?.id
        if (!session) throw new Error('请先创建一个对话')
        operation = { server: connection.url, session, input: { id: uuid(), prompt: prompt.trim(), due: Date.now() + value * 60000, intervalMs: repeat === 'repeat' ? value * 60000 : null } }
      }
      await submitSchedule(connection, operation)
      setHasPending(false); setDialog(false); setPrompt(''); await refresh()
    } catch (error) { setHasPending(!!await pendingSchedule()); fail(error) } finally { setBusy(false) }
  }
  return <>
    <Text style={styles.eyebrow}>ON YOUR TIME</Text><Text style={styles.heading}>安排好，{"\n"}它会记得。</Text>
    <Text style={{ color: colors.muted, lineHeight: 23 }}>定时在云端执行，结果回到原对话。停机期间错过的周期任务合并补跑一次。</Text>
    <Button icon="plus" mode="contained" disabled={!sessions.length} onPress={() => setDialog(true)}>安排一个任务</Button>
    {hasPending && <Button icon="refresh" loading={busy} disabled={busy} onPress={schedule}>使用原编号重试待确认安排</Button>}
    <Button compact icon="refresh" onPress={refresh}>刷新执行结果</Button>
    {items.map(({ session, snapshot }) => <View key={session.id} style={{ gap: 12 }}>
      {(snapshot.requests.length > 0 || snapshot.schedules.length > 0) && <Text variant="titleSmall">{session.name ?? '未命名对话'}</Text>}
      {snapshot.requests.slice(0, 2).map(row => <Card key={row.id} mode="contained" onPress={() => open(session)}><Card.Content style={{ gap: 8 }}>
        <Text numberOfLines={2}>{row.prompt || '继续原任务'}</Text><View style={styles.row}><View style={{ height: 6, width: 6, borderRadius: 3, backgroundColor: row.status === 'completed' ? colors.accent : colors.teal }} /><Text style={styles.muted}>{({ completed: '已完成', running: '执行中', queued: '排队中', waiting: '等待回复', failed: '失败', stopped: '已停止', blocked: '需要核对' } as Record<string, string>)[row.status] ?? row.status} · 点击查看对话</Text></View>
      </Card.Content></Card>)}
      {snapshot.schedules.filter(row => row.enabled).map(row => <Card key={row.id} mode="contained"><Card.Content style={{ gap: 9 }}><Text numberOfLines={2}>{row.prompt}</Text><Text style={styles.muted}>{new Date(row.due).toLocaleString()} · {row.interval_ms ? `每 ${row.interval_ms / 60000} 分钟` : '一次性'}</Text>
        <Button compact textColor={colors.muted} onPress={async () => { try { await api(connection, `sessions/${session.id}/schedules/${row.id}`, undefined, 'DELETE'); await refresh() } catch (error) { fail(error) } }}>取消后续执行</Button></Card.Content></Card>)}
    </View>)}
    {!items.some(item => item.snapshot.requests.length || item.snapshot.schedules.length) && <Empty icon="calendar-blank-outline" title="还没有待办" detail="先创建对话，就能安排任务，或随时直接发送。" />}
    <Portal><Dialog visible={dialog} onDismiss={() => setDialog(false)}><Dialog.Title>安排云端任务</Dialog.Title><Dialog.ScrollArea><ScrollView contentContainerStyle={{ gap: 16, paddingVertical: 16 }}>
      <TextInput label="希望它做什么" mode="outlined" multiline value={prompt} onChangeText={setPrompt} />
      <ScrollView horizontal>{sessions.map(session => <Chip key={session.id} selected={(selected || sessions[0]?.id) === session.id} onPress={() => setSelected(session.id)} style={{ marginRight: 8 }}>{session.name ?? '未命名对话'}</Chip>)}</ScrollView>
      <SegmentedButtons value={repeat} onValueChange={setRepeat} buttons={[{ value: 'once', label: '一次执行' }, { value: 'repeat', label: '固定间隔' }]} />
      <TextInput label={repeat === 'repeat' ? '间隔（分钟）' : '多少分钟后执行'} mode="outlined" value={minutes} onChangeText={setMinutes} keyboardType="number-pad" />
    </ScrollView></Dialog.ScrollArea><Dialog.Actions><Button onPress={() => setDialog(false)}>取消</Button><Button loading={busy} disabled={busy || !prompt.trim()} onPress={schedule}>保存</Button></Dialog.Actions></Dialog></Portal>
  </>
}
function ThemedApp() { const { theme } = useAppearance(); return <PaperProvider theme={theme} settings={{ icon: props => <MaterialCommunityIcons {...props} /> }}><Shell /></PaperProvider> }
export default function App() { return <SafeAreaProvider><AppearanceProvider><ThemedApp /></AppearanceProvider></SafeAreaProvider> }
