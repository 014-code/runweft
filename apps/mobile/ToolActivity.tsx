import React from 'react'
import { Platform, ScrollView, View } from 'react-native'
import { Icon, List, Text } from 'react-native-paper'
import type { ToolCall } from './api'
import { useAppearance } from './theme'
import { useAppStyles } from './components'
import type { LiveLog } from './live'

function Detail({ title, value }: { title: string; value: unknown }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (!text) return null
  return <View style={{ gap: 7, marginVertical: 8 }}><Text style={styles.muted}>{title}</Text>
    <ScrollView horizontal style={{ backgroundColor: colors.background, borderRadius: 12 }}>
      <Text selectable style={{ padding: 12, color: colors.muted, fontSize: 12, lineHeight: 19,
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>{text}</Text>
    </ScrollView></View>
}
export default function ToolActivity({ calls, liveLog, onInspect, compact }: { calls: ToolCall[]; liveLog?: LiveLog; onInspect?(): void; compact?: boolean }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  return <View style={{ gap: 10, marginVertical: 14 }}>
    {!compact && <Text style={styles.eyebrow}>工具执行 · {calls.length} 次调用</Text>}
    {calls.map(call => {
      const running = call.status === 'running' || call.status === 'pending'
      const unknown = !call.resolution && (call.status === 'unknown' || call.result?.unknown)
      const label = call.resolution ? call.resolution.conclusion === 'committed' ? '已核对 · 执行已提交' : '已核对 · 未提交' : unknown ? '结果待核对' : running ? '执行中' : call.status === 'succeeded' ? '已成功' : '失败'
      const command = call.args.program ? [call.args.program, ...(Array.isArray(call.args.args) ? call.args.args : [])].map(String).join(' ') : undefined
      return <List.Accordion key={call.id} title={call.name} onPress={onInspect} description={`${label}${command ? ` · ${String(call.args.program)}` : ''}`}
        titleStyle={{ color: colors.teal, fontSize: 14 }} descriptionStyle={{ color: unknown || label === '失败' ? colors.error : colors.muted }}
        style={{ backgroundColor: colors.surface, borderRadius: 16 }}
        left={() => <View style={{ justifyContent: 'center', paddingLeft: 12 }}><Icon source={command ? 'console' : 'wrench-outline'} size={23} color={colors.teal} /></View>}>
        <View style={{ padding: 12, backgroundColor: colors.surface, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 }}>
          {command && <Detail title="执行命令（实际参数见下方）" value={command} />}
          <Detail title="调用参数" value={call.args} />
          {liveLog?.callId === call.id && <Detail title={running ? '实时日志 · 执行中' : '执行日志'} value={liveLog.text} />}
          {call.result && <Detail title="真实返回结果" value={call.result} />}
          {call.resolution && <Detail title="后续核对结论与证据（保留原始回执）" value={call.resolution} />}
          {running && <Text style={styles.muted}>工具仍在执行，结果返回后在此更新。</Text>}
          <Text selectable style={[styles.muted, { fontSize: 10 }]}>调用编号 {call.id}</Text>
        </View>
      </List.Accordion>
    })}
  </View>
}
