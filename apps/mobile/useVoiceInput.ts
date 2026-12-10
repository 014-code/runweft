import { useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import * as Files from 'expo-file-system/legacy'
import type { Connection } from './api'

type Phase = 'idle' | 'starting' | 'listening' | 'stopping'
type Recording = { phase: Phase; cancelled: boolean; uri?: string; upload?: ReturnType<typeof Files.createUploadTask> }
export default function useVoiceInput(connection: Connection, sessionId: string, accept: (text: string) => void, fail: (error: unknown) => void) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY), state = useAudioRecorderState(recorder, 250)
  const [phase, setPhase] = useState<Phase>('idle'), [retryable, setRetryable] = useState(false)
  const current = useRef<Recording | null>(null), retained = useRef<string | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), mounted = useRef(true)
  const handlers = useRef({ accept, fail }); handlers.current = { accept, fail }
  const erase = (uri?: string) => uri ? Files.deleteAsync(uri, { idempotent: true }).catch(() => {}) : Promise.resolve()
  async function cancel() {
    clearTimeout(timer.current)
    const recording = current.current; current.current = null
    if (recording) {
      recording.cancelled = true
      if (recording.phase === 'listening') await recorder.stop().catch(() => {})
      await recording.upload?.cancelAsync().catch(() => {})
      await erase(recording.uri ?? recorder.uri ?? undefined)
    }
    await erase(retained.current); retained.current = undefined
    if (mounted.current) { setPhase('idle'); setRetryable(false) }
    await setAudioModeAsync({ allowsRecording: false }).catch(() => {})
  }
  useEffect(() => {
    mounted.current = true
    const listener = AppState.addEventListener('change', value => {
      if (value !== 'active' && current.current?.phase === 'listening') void cancel()
    })
    return () => { mounted.current = false; listener.remove(); void cancel() }
  }, [])
  async function transcribe(recording: Recording, uri: string) {
    recording.phase = 'stopping'; recording.uri = uri; setPhase('stopping')
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      recording.upload = Files.createUploadTask(`${connection.url}/v1/sessions/${sessionId}/transcriptions`, uri, {
        httpMethod: 'POST', uploadType: Files.FileSystemUploadType.BINARY_CONTENT,
        headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'audio/mp4' },
      })
      timeout = setTimeout(() => { void recording.upload?.cancelAsync() }, 180000)
      const response = await recording.upload.uploadAsync()
      if (recording.cancelled || !mounted.current || current.current !== recording) return
      if (!response) throw new Error('转写连接中断，录音暂存本机，可重试。')
      const result = JSON.parse(response.body)
      if (response.status !== 200) throw new Error(result.error ?? '语音转写失败，可重试。')
      if (!result.text?.trim()) throw new Error('未检测到清晰语音，请重新录音。')
      handlers.current.accept(result.text)
      retained.current = undefined; await erase(uri)
    } catch (error) {
      if (!recording.cancelled && mounted.current && current.current === recording) {
        retained.current = uri; setRetryable(true); handlers.current.fail(error)
      }
    } finally {
      clearTimeout(timeout)
      if (current.current === recording) { current.current = null; if (mounted.current) setPhase('idle') }
    }
  }
  async function stop(recording: Recording) {
    if (recording.phase !== 'listening') return
    clearTimeout(timer.current); recording.phase = 'stopping'; setPhase('stopping')
    try {
      await recorder.stop(); await setAudioModeAsync({ allowsRecording: false })
      if (recording.cancelled || !mounted.current) { await erase(recorder.uri ?? undefined); return }
      if (!recorder.uri) throw new Error('没有取得录音文件，请重新录音。')
      await transcribe(recording, recorder.uri)
    } catch (error) {
      if (!recording.cancelled && mounted.current) { current.current = null; setPhase('idle'); handlers.current.fail(error) }
    }
  }
  async function toggle() {
    if (current.current) { if (current.current.phase === 'listening') await stop(current.current); else await cancel(); return }
    const recording: Recording = { phase: 'starting', cancelled: false }; current.current = recording
    setPhase('starting'); setRetryable(false)
    try {
      if (Platform.OS === 'web') throw new Error('录音转写请使用安装版 App。')
      const permission = await requestRecordingPermissionsAsync()
      if (current.current !== recording || recording.cancelled) return
      if (!permission.granted) throw new Error('请在系统设置中允许麦克风权限。')
      await erase(retained.current); retained.current = undefined
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      if (current.current !== recording || recording.cancelled) {
        await recorder.stop().catch(() => {}); await erase(recorder.uri ?? undefined)
        await setAudioModeAsync({ allowsRecording: false }).catch(() => {}); return
      }
      recorder.record(); recording.phase = 'listening'; setPhase('listening')
      timer.current = setTimeout(() => { void stop(recording) }, 120000)
    } catch (error) {
      if (current.current === recording) { current.current = null; setPhase('idle'); handlers.current.fail(error) }
    }
  }
  async function retry() {
    if (!retained.current || current.current) return
    const recording: Recording = { phase: 'stopping', cancelled: false }; current.current = recording; setRetryable(false)
    await transcribe(recording, retained.current)
  }
  return { phase, active: phase !== 'idle', retryable, seconds: Math.floor(state.durationMillis / 1000), toggle, cancel, retry }
}
