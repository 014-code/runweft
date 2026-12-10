import React, { useEffect, useRef, useState } from 'react'
import { AppState, Platform, ScrollView, View } from 'react-native'
import { Button, Chip, IconButton, Text, TextInput } from 'react-native-paper'
import * as DocumentPicker from 'expo-document-picker'
import * as FileSystem from 'expo-file-system/legacy'
import { api, pendingOperation, submit, uuid, type Connection, type Pending, type Session, type Snapshot } from './api'
import { DeliveryCard, Empty, MessageBubble, statusText, useAppStyles } from './components'
import { useAppearance } from './theme'
import RunActivity from './RunActivity'
import { conversationRounds } from './runtime-view'
import KeyboardFrame from './KeyboardFrame'
import CalendarCard from './CalendarCard'
import { watchOutput, type Draft, type LiveLog } from './live'
import { draftText } from './stream-text'
import useVoiceInput from './useVoiceInput'
import { appendDictation } from './voice-text'

export default function Chat({ connection, session, initialText, back, fail, seen }: { connection: Connection; session: Session; initialText?: string; back(): void; fail(error: unknown): void; seen(cursor: number): void }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const [snapshot, setSnapshot] = useState<Snapshot>(), [text, setText] = useState(initialText ?? ''), [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(false), [pending, setPending] = useState<Pending | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [draft, setDraft] = useState<Draft>(null), [streaming, setStreaming] = useState(false)
  const [liveLog, setLiveLog] = useState<LiveLog>(null)
  const voice = useVoiceInput(connection, session.id, spoken => setText(previous => appendDictation(previous, spoken)), fail)
  const follow = useRef(true)
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null), cursor = useRef(0), loading = useRef(false), mounted = useRef(true)
  async function refresh() {
    if (loading.current || AppState.currentState === 'background') return
    loading.current = true
    try {
      const next = await api<Snapshot>(connection, `sessions/${session.id}/snapshot?after=${cursor.current}`)
      if (!mounted.current) return
      cursor.current = next.cursor; setSnapshot(next); setOnline(true)
      seen(next.cursor)
    } catch { if (mounted.current) setOnline(false) } finally { loading.current = false }
  }
  useEffect(() => {
    mounted.current = true; void refresh(); void pendingOperation().then(setPending)
    const timer = setInterval(() => { void refresh() }, 2000)
    const listener = AppState.addEventListener('change', state => { if (state === 'active') void refresh() })
    return () => { mounted.current = false; clearInterval(timer); listener.remove() }
  }, [session.id, connection.url])
  useEffect(() => {
    let disposed = false, controller: AbortController | undefined, reconnect: ReturnType<typeof setTimeout> | undefined
    function connectLive() {
      if (disposed || AppState.currentState === 'background') return
      const current = new AbortController(); controller = current
      void watchOutput(connection, session.id, current.signal, (value, log) => {
        if (!disposed && controller === current) { setDraft(value); setLiveLog(log); setStreaming(true) }
      }).catch(() => {}).finally(() => {
        if (!disposed && controller === current) { setStreaming(false); setDraft(null); reconnect = setTimeout(connectLive, 1000) }
      })
    }
    connectLive()
    const listener = AppState.addEventListener('change', state => {
      clearTimeout(reconnect)
      const previous = controller; controller = undefined; previous?.abort()
      setStreaming(false); setDraft(null)
      if (state === 'active') reconnect = setTimeout(connectLive, 200)
    })
    return () => { disposed = true; clearTimeout(reconnect); controller?.abort(); listener.remove() }
  }, [session.id, connection.url, connection.token])
  const preview = draft ? draftText(draft.text) : ''
  const active = snapshot?.requests.find(row => row.status === 'running') ?? snapshot?.requests.find(row => row.status === 'queued')
  const last = snapshot?.requests.find(row => row.task) ?? snapshot?.requests[0]
  async function send(mode: 'message' | 'resume' = 'message') {
    setBusy(true)
    try {
      const previous = await pendingOperation()
      const operation: Pending = previous ?? { server: connection.url, session: session.id, id: uuid(),
        prompt: mode === 'resume' ? '' : `${text.trim()}${files.length ? `\n\n用户上传的工作区文件：\n${files.join('\n')}` : ''}`, mode }
      if (operation.session !== session.id) throw new Error('另一会话有待确认发送结果，请回到原会话重试')
      if (operation.mode === 'message' && !operation.prompt.trim()) return
      await submit(connection, operation)
      setPending(null); setText(''); setFiles([]); await refresh()
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 150)
    } catch (error) { setPending(await pendingOperation()); fail(error) } finally { setBusy(false) }
  }
  async function attach() {
    setBusy(true)
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true })
      if (result.canceled) return
      const file = result.assets[0]!
      if ((file.size ?? 0) > 50 * 1024 * 1024) throw new Error('首版单文件上限为 50 MB')
      const url = `${connection.url}/v1/sessions/${session.id}/uploads/${uuid()}`
      const headers = { Authorization: `Bearer ${connection.token}`, 'x-file-name': encodeURIComponent(file.name) }
      let data: { path?: string; error?: string }
      if (Platform.OS === 'web') {
        const source = await fetch(file.uri), response = await fetch(url, { method: 'POST', headers, body: await source.blob() })
        data = await response.json(); if (!response.ok) throw new Error(data.error ?? '上传失败')
      } else {
        const response = await FileSystem.uploadAsync(url, file.uri, { httpMethod: 'POST', uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT, headers })
        data = JSON.parse(response.body); if (response.status !== 200) throw new Error(data.error ?? '上传失败')
      }
      setFiles(previous => [...previous, data.path!])
    } catch (error) { fail(error) } finally { setBusy(false) }
  }
  return <KeyboardFrame>
    <View style={[styles.row, { paddingRight: 16, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line }]}>
      <IconButton icon="arrow-left" accessibilityLabel="返回会话列表" onPress={back} /><View style={{ flex: 1 }}><Text variant="titleMedium" numberOfLines={1}>{session.name ?? '新对话'}</Text>
        <Text style={styles.muted}>{online ? streaming ? '● 云端已连接 · 实时输出' : '● 云端已连接 · 实时通道重连中' : '○ 正在重连 · 云端任务独立运行'}</Text></View>
      <IconButton icon="refresh" accessibilityLabel="刷新对话" onPress={refresh} />
    </View>
    <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ padding: 22, paddingBottom: 30 }} keyboardShouldPersistTaps="handled"
      scrollEventThrottle={100} onScroll={({ nativeEvent: event }) => { follow.current = event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y < 100 }}
      onContentSizeChange={() => { if (follow.current) scroll.current?.scrollToEnd({ animated: false }) }}>
      {!snapshot?.messages.length && <Empty icon="creation" title="把事情交给 Runweft" detail="描述你的目标，添加素材。你离开后，任务仍在云端继续。" />}
      {snapshot && conversationRounds(snapshot).map(round => <View key={round.id}>
        {round.messages.map((message, index) => <MessageBubble key={message.id ?? index} {...message} />)}
        {!!preview && draft?.taskId === round.id && <Text selectable style={{ color: colors.teal, lineHeight: 24, marginVertical: 12 }}>{preview} ▍</Text>}
        <RunActivity calls={round.calls} events={round.events} status={active?.task === round.id ? active.status : round.status}
          liveLog={liveLog} onInspect={() => { follow.current = false }} />
        {snapshot.calendarRequests?.filter(action => action.task === round.id).map(action => <CalendarCard key={action.id} action={action} connection={connection} refresh={refresh} fail={fail} />)}
      </View>)}
      {snapshot?.requests.filter(row => row.status === 'queued').slice().reverse().map(row => <View key={row.id}>
        <MessageBubble role="user" content={row.prompt || '继续原任务'} />
        <View style={[styles.row, { justifyContent: 'flex-end', marginBottom: 10 }]}><Text style={styles.muted}>已排队，当前任务完成后执行</Text>
          <Button compact textColor={colors.muted} onPress={async () => { try { await api(connection, `requests/${row.id}/stop`, {}); await refresh() } catch (error) { fail(error) } }}>取消排队</Button></View>
      </View>)}
      {active && <View style={[styles.row, { justifyContent: 'flex-end' }]}>
        {!active.task && <Text style={styles.muted}>{statusText[active.status]}</Text>}
        <Button compact textColor={colors.muted} onPress={async () => { try { await api(connection, `requests/${active.id}/stop`, {}); await refresh() } catch (e) { fail(e) } }}>停止</Button>
      </View>}
      {last?.error && <Text selectable style={{ color: colors.error }}>{last.error}</Text>}
      {snapshot?.deliveries.map(item => <DeliveryCard key={item.id} item={item} connection={connection} session={session.id} refresh={refresh} fail={fail} />)}
      {!active && last?.task && ['failed', 'stopped', 'blocked', 'interrupted'].includes(last.status) && <Button mode="outlined" icon="play-outline" disabled={busy} onPress={() => send('resume')} style={{ marginTop: 15 }}>检查并继续原任务</Button>}
    </ScrollView>
    <View style={{ padding: 14, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.line }}>
      {voice.active && <View style={{ padding: 12, marginBottom: 8, borderRadius: 16, backgroundColor: colors.surface, gap: 6 }}>
        <Text style={{ color: colors.teal }}>{voice.phase === 'starting' ? '正在准备麦克风…' : voice.phase === 'stopping' ? '正在你的服务端转写…' : `正在录音 · ${voice.seconds} 秒 / 120 秒`}</Text>
        <Text style={styles.muted}>{voice.phase === 'stopping' ? '文字返回后可编辑，不会自动发送。' : '说完点停止。录音交给自己的服务转文字，不依赖 Google。'}</Text>
        <Button compact onPress={voice.cancel} textColor={colors.muted}>取消本次语音</Button>
      </View>}
      {voice.retryable && <View style={styles.row}><Button compact onPress={voice.retry}>重试上次录音转写</Button><Button compact textColor={colors.muted} onPress={voice.cancel}>丢弃录音</Button></View>}
      {pending && <Button textColor={colors.teal} onPress={() => send()} disabled={busy}>有一条待确认消息 · 使用原编号重试</Button>}
      {!!files.length && <ScrollView horizontal style={{ marginBottom: 8 }}>{files.map(file => <Chip key={file} icon="paperclip" onClose={() => setFiles(previous => previous.filter(item => item !== file))} style={{ marginRight: 8 }}>{file.slice(37)}</Chip>)}</ScrollView>}
      <View style={[styles.row, { alignItems: 'flex-end' }]}><IconButton icon="plus" accessibilityLabel="添加附件" mode="contained-tonal" disabled={busy || !!pending || voice.active} onPress={attach} style={{ margin: 0, marginBottom: 4 }} />
        <TextInput mode="outlined" placeholder="说说你想完成什么…" value={text} onChangeText={setText} multiline disabled={!!pending || voice.active}
          style={{ flex: 1, maxHeight: 140, backgroundColor: colors.surface }} outlineStyle={{ borderRadius: 22 }} dense />
        <IconButton icon={voice.active ? 'stop-circle-outline' : 'microphone-outline'} accessibilityLabel={voice.active ? '停止语音输入' : '语音转文字'} iconColor={voice.active ? colors.error : colors.teal} disabled={busy || !!pending || voice.phase === 'stopping'} onPress={voice.toggle} style={{ margin: 0, marginBottom: 4 }} />
        <IconButton icon="arrow-up" accessibilityLabel="发送消息" mode="contained" iconColor={colors.onAccent} containerColor={colors.accent} loading={busy} disabled={busy || voice.active || (!text.trim() && !files.length && !pending)} onPress={() => send()} style={{ margin: 0, marginBottom: 4 }} />
      </View><Text style={{ ...styles.muted, textAlign: 'center', marginTop: 10, fontSize: 10 }}>运行在你的云主机 · 连接断开不会终止任务</Text>
    </View>
  </KeyboardFrame>
}
