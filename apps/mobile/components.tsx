import React from 'react'
import { Image, Platform, StyleSheet, View } from 'react-native'
import { Button, Card, Chip, Icon, IconButton, Text } from 'react-native-paper'
import * as FileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'
import { useVideoPlayer, VideoView } from 'expo-video'
import { api, type Connection, type Delivery } from './api'
import { useAppearance, type AppColors } from './theme'

export const statusText: Record<string, string> = { queued: '排队中', running: '正在处理', completed: '已完成',
  waiting: '等待你的回复', stopped: '已停止', interrupted: '等待恢复', blocked: '需要核对', failed: '执行失败',
  pending: '等待确认', approved: '可查看', denied: '未发布' }
export function Mark({ size = 42 }: { size?: number }) {
  return <Image source={require('./assets/icon.png')} style={{ width: size, height: size, borderRadius: size * .32 }} accessibilityLabel="Runweft" />
}
export function Empty({ title, detail, icon }: { title: string; detail: string; icon: string }) {
  const { colors } = useAppearance()
  return <View style={{ padding: 30, alignItems: 'center', gap: 12 }}>
    <Icon source={icon} color={colors.teal} size={34} /><Text variant="titleMedium">{title}</Text>
    <Text style={{ color: colors.muted, textAlign: 'center', lineHeight: 23 }}>{detail}</Text>
  </View>
}
function VideoPreview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri)
  return <VideoView player={player} style={{ height: 220, borderRadius: 16 }} nativeControls contentFit="contain" />
}
export function DeliveryCard({ item, connection, session, refresh, fail }: { item: Delivery; connection: Connection;
  session: string; refresh(): void; fail(error: unknown): void }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  const [busy, setBusy] = React.useState(false), [local, setLocal] = React.useState<string>()
  const video = /\.(mp4|mov|webm)$/i.test(item.name), image = /\.(png|jpe?g|webp)$/i.test(item.name)
  const action = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); refresh() } catch (error) { fail(error) } finally { setBusy(false) } }
  async function download() {
    if (Platform.OS === 'web') throw new Error('原生下载与分享请在 Android/iOS 客户端使用')
    const file = `${FileSystem.cacheDirectory}${item.id}-${item.name.replace(/[^\p{L}\p{N}._-]/gu, '_')}`
    const result = await FileSystem.downloadAsync(`${connection.url}/v1/sessions/${session}/deliveries/${item.id}`, file,
      { headers: { Authorization: `Bearer ${connection.token}` } })
    if (result.status !== 200) throw new Error('下载失败，文件可能已改变，请刷新后检查')
    setLocal(result.uri)
    if (!video && !image && await Sharing.isAvailableAsync()) await Sharing.shareAsync(result.uri)
  }
  return <Card style={{ marginTop: 14, backgroundColor: colors.elevated }} mode="contained">
    <Card.Content style={{ gap: 12 }}>
      <View style={styles.row}><Icon source={video ? 'movie-open-outline' : image ? 'image-outline' : 'file-document-outline'} size={28} color={colors.teal} />
        <View style={{ flex: 1 }}><Text variant="titleSmall" numberOfLines={2}>{item.name}</Text><Text style={styles.muted}>{(item.bytes / 1024 / 1024).toFixed(2)} MB · {statusText[item.status]}</Text></View></View>
      {item.status === 'pending' && <><Text style={styles.muted}>确认后，此版本的文件可在你的客户端预览与下载。</Text>
        <Text selectable style={{ color: colors.muted, fontSize: 10 }}>SHA256 {item.sha256}</Text>
        <View style={styles.row}><Button mode="contained" disabled={busy} onPress={() => action(async () => { await api(connection, `sessions/${session}/deliveries/${item.id}`, { decision: 'approved' }) })}>确认交付</Button>
          <Button disabled={busy} textColor={colors.muted} onPress={() => action(async () => { await api(connection, `sessions/${session}/deliveries/${item.id}`, { decision: 'denied' }) })}>暂不发布</Button></View></>}
      {item.status === 'approved' && <View style={styles.row}><Button icon="download-outline" loading={busy} disabled={busy} mode="contained-tonal" onPress={() => action(download)}>{video || image ? '下载并预览' : '下载与分享'}</Button>
        {local && <IconButton icon="share-variant-outline" onPress={() => action(async () => { if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(local) })} />}</View>}
      {local && image && <Image source={{ uri: local }} style={{ height: 220, borderRadius: 16 }} resizeMode="contain" />}
      {local && video && <VideoPreview uri={local} />}
    </Card.Content>
  </Card>
}
export function MessageBubble({ role, content }: { role: string; content: string }) {
  const { colors } = useAppearance(), styles = useAppStyles()
  let text = content
  const uploadMarker = '\n\n用户上传的工作区文件：\n'
  const uploads = role === 'user' && content.includes(uploadMarker) ? content.split(uploadMarker).slice(1).join(uploadMarker).split('\n').filter(Boolean) : []
  if (uploads.length) text = content.split(uploadMarker)[0] ?? ''
  if (role === 'assistant') {
    try { const value = JSON.parse(content); text = value.text ?? (value.type === 'tool' ? value.commentary : undefined) ?? '' }
    catch { /* plain assistant text */ }
  }
  if (!text && !uploads.length) return null
  return <View style={[styles.message, role === 'user' ? styles.user : styles.assistant]}>
    {role !== 'user' && <Text style={{ color: colors.teal, fontSize: 11, letterSpacing: 1.8, marginBottom: 7 }}>RUNWEFT</Text>}
    {!!text && <Text selectable style={{ lineHeight: 24, fontSize: 15 }}>{text}</Text>}
    {uploads.map(file => <View key={file} style={[styles.row, { marginTop: text ? 7 : 0 }]}><Icon source="paperclip" size={15} color={colors.teal} /><Text style={[styles.muted, { flexShrink: 1 }]}>{file.replace(/^[a-f0-9-]{36}-/i, '')}</Text></View>)}
  </View>
}
const makeStyles = (colors: AppColors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background }, content: { padding: 22, gap: 18 }, row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  muted: { color: colors.muted, fontSize: 12, lineHeight: 19 }, heading: { fontSize: 32, fontWeight: '600', letterSpacing: -1.3, lineHeight: 40 },
  eyebrow: { color: colors.teal, fontSize: 11, letterSpacing: 2.4, fontWeight: '600' },
  message: { paddingVertical: 14, paddingHorizontal: 16, borderRadius: 20, marginBottom: 13, maxWidth: '96%' },
  user: { backgroundColor: colors.user, alignSelf: 'flex-end', borderBottomRightRadius: 5 },
  assistant: { paddingHorizontal: 2, alignSelf: 'flex-start' },
})
export function useAppStyles() {
  const { colors } = useAppearance()
  return React.useMemo(() => makeStyles(colors), [colors])
}
