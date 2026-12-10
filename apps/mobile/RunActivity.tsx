import React, { useState } from 'react'
import { View } from 'react-native'
import { ActivityIndicator, Icon, Text, TouchableRipple } from 'react-native-paper'
import type { RuntimeEvent, ToolCall } from './api'
import type { LiveLog } from './live'
import { useAppearance } from './theme'
import { activityHistory, activityLabel, toolLabel } from './runtime-view'
import ToolActivity from './ToolActivity'

export default function RunActivity({ calls, events, status, liveLog, onInspect }: {
  calls: ToolCall[]; events: RuntimeEvent[]; status?: string; liveLog: LiveLog; onInspect(): void
}) {
  const { colors } = useAppearance(), [expanded, setExpanded] = useState(false)
  const latest = events.at(-1), lastCall = calls.at(-1)
  const running = status === 'running' || status === 'active'
  const toolEvent = latest?.type === 'tool.started' || latest?.type === 'tool.finished'
  const call = calls.find(c => c.id === latest?.data.callId) ?? lastCall
  const label = latest && !toolEvent ? activityLabel(latest) : call ? toolLabel(call) : running ? '正在准备下一步' : ''
  if (!label) return null
  return <View style={{ marginVertical: 8 }}>
    <TouchableRipple onPress={() => { setExpanded(!expanded); onInspect() }} accessibilityRole="button" accessibilityLabel="运行记录" accessibilityState={{ expanded }} style={{ borderRadius: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 12, paddingHorizontal: 8 }}>
        {running ? <ActivityIndicator size={15} color={colors.muted} /> : <Icon source="console-line" size={17} color={colors.muted} />}
        <Text numberOfLines={1} style={{ flex: 1, color: colors.muted, fontSize: 12 }}>{label}</Text>
        <Icon source={expanded ? 'chevron-down' : 'chevron-right'} size={17} color={colors.muted} />
      </View>
    </TouchableRipple>
    {expanded && <View style={{ borderLeftWidth: 1, borderLeftColor: colors.line, paddingLeft: 12 }}>
      {activityHistory(calls, events).map(row => row.call ? <ToolActivity key={row.call.id} calls={[row.call]} compact liveLog={liveLog} onInspect={onInspect} /> : <View key={row.event.id} style={{ paddingVertical: 7, gap: 4 }}>
        <Text style={{ color: colors.muted, fontSize: 12 }}>{activityLabel(row.event)}</Text>
        <Text style={{ color: colors.muted, fontSize: 10 }}>{new Date(row.event.time).toLocaleTimeString()}</Text>
        {!!row.event.data.reason && <Text selectable style={{ color: colors.muted }}>{String(row.event.data.reason)}</Text>}
      </View>)}
    </View>}
  </View>
}
