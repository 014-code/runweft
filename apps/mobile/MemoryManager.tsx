import React, { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { Button, Card, Chip, Dialog, Portal, SegmentedButtons, Text, TextInput } from 'react-native-paper'
import { api, type Connection } from './api'
import { Empty, useAppStyles } from './components'
import { useAppearance } from './theme'

type Fact = { id: string; text: string; state: string; scope: string; created_at: string; evidence?: string[];
  assessment?: { support?: { record_id: string; quote: string }[] } }
export default function MemoryManager({ connection, compose, fail }: { connection: Connection; compose(prompt: string): Promise<void>; fail(error: unknown): void }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const [facts, setFacts] = useState<Fact[]>([]), [enabled, setEnabled] = useState(true), [state, setState] = useState('active')
  const [loading, setLoading] = useState(false), [selected, setSelected] = useState<Fact>(), [text, setText] = useState(''), [forget, setForget] = useState(false)
  const generation = useRef(0)
  async function refresh() {
    const request = ++generation.current
    setLoading(true)
    try { const result = await api<{ enabled: boolean; results: Fact[] }>(connection, `memory?state=${state}`, undefined, 'GET', 60000)
      if (request === generation.current) { setEnabled(result.enabled); setFacts(result.results) }
    } catch (error) { if (request === generation.current) fail(error) }
    finally { if (request === generation.current) setLoading(false) }
  }
  useEffect(() => { void refresh(); return () => { generation.current++ } }, [connection.url, connection.token, state])
  async function prepare() {
    if (!selected || (!forget && !text.trim())) return
    try {
      await compose(forget ? `请忘记长期记忆 ${selected.id}：“${selected.text}”。请核对真实遗忘回执后告知结果。` :
        `请更新长期记忆 ${selected.id}。原内容：“${selected.text}”。我明确更正为：“${text.trim()}”。这是长期信息，请核对实际保存回执后告知结果。`)
      setSelected(undefined)
    } catch (error) { fail(error) }
  }
  return <View style={{ gap: 16 }}>
    <Text variant="titleLarge">我的记忆</Text><Text style={styles.muted}>查看实际保存的长期信息及来源。修改与遗忘会准备一条对话，由你确认发送。</Text>
    <SegmentedButtons value={state} onValueChange={setState} buttons={[{ value: 'active', label: '当前有效' }, { value: 'all', label: '包含历史' }]} />
    <Button icon="refresh" loading={loading} onPress={refresh}>刷新记忆</Button>
    {!enabled ? <Empty icon="brain" title="记忆未启用" detail="请在服务端配置中启用记忆。" /> : !loading && !facts.length && <Empty icon="brain" title="还没有长期记忆" detail="在对话中明确告诉 Agent 需要记住什么；以实际保存回执为准。" />}
    {facts.map(fact => <Card key={fact.id} mode="contained" style={{ backgroundColor: colors.surface }}><Card.Content style={{ gap: 10 }}>
      <View style={styles.row}><Chip compact>{({ active: '有效', forgotten: '已遗忘', superseded: '已替代', unresolved: '待核对' } as Record<string, string>)[fact.state] ?? fact.state}</Chip><Text style={styles.muted}>{fact.scope === 'personal' ? '个人偏好' : '项目记忆'}</Text></View>
      <Text selectable>{fact.text}</Text>
      {fact.assessment?.support?.map((source, index) => <Text key={index} selectable style={styles.muted}>来源 {source.record_id}：{source.quote}</Text>)}
      {!fact.assessment?.support?.length && <Text selectable style={styles.muted}>来源记录：{fact.evidence?.join('、') || '原记录未提供原文'}</Text>}
      <Text selectable style={styles.muted}>{fact.id}</Text>
      {fact.state === 'active' && <View style={styles.row}><Button onPress={() => { setSelected(fact); setText(fact.text); setForget(false) }}>修改</Button><Button textColor={colors.error} onPress={() => { setSelected(fact); setForget(true) }}>遗忘</Button></View>}
    </Card.Content></Card>)}
    <Portal><Dialog visible={!!selected} onDismiss={() => setSelected(undefined)}><Dialog.Title>{forget ? '准备遗忘请求' : '更正记忆'}</Dialog.Title><Dialog.Content>
      {forget ? <Text>{selected?.text}</Text> : <TextInput label="新的长期信息" multiline value={text} onChangeText={setText} />}
      <Text style={[styles.muted, { marginTop: 12 }]}>下一步打开对话草稿，不会直接修改记忆。执行结果以 Agent 的真实回执为准。</Text>
    </Dialog.Content><Dialog.Actions><Button onPress={() => setSelected(undefined)}>取消</Button><Button disabled={loading || (!forget && !text.trim())} onPress={prepare}>在对话中继续</Button></Dialog.Actions></Dialog></Portal>
  </View>
}
