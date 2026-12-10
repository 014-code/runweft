import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import Constants from 'expo-constants'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { api, uuid, type Connection } from './api'
import { enableNotifications } from './notifications'

const key = 'runweft.pushDevice'
export async function pushDeviceId() {
  let id = await AsyncStorage.getItem(key)
  if (!id) { id = uuid(); await AsyncStorage.setItem(key, id) }
  return id
}
export async function registerPush(connection: Connection) {
  if (Platform.OS === 'web') throw new Error('后台推送请使用原生安装版')
  const projectId = Constants.expoConfig?.extra?.eas?.projectId
  if (!projectId) throw new Error('此安装包未配置推送项目；请按部署文档配置自己的 EAS/FCM 或 APNs 后重新构建。通知中心和本地提醒仍可使用。')
  if (!await enableNotifications()) throw new Error('请先允许系统通知权限')
  const token = await Notifications.getExpoPushTokenAsync({ projectId })
  await api(connection, 'push/devices', { id: await pushDeviceId(), token: token.data, origin: connection.url })
}
export async function unregisterPush(connection: Connection) {
  const id = await AsyncStorage.getItem(key)
  if (id) await api(connection, `push/devices/${id}`, undefined, 'DELETE')
}
