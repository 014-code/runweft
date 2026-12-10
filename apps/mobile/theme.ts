import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useColorScheme } from 'react-native'
import { MD3DarkTheme, MD3LightTheme } from 'react-native-paper'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SystemUI from 'expo-system-ui'

export const palettes = {
  dark: { background: '#111416', surface: '#1a1f22', elevated: '#242b2d', line: '#303b3c',
    text: '#edf3ef', muted: '#9baca6', accent: '#b7e7a0', onAccent: '#20351b', teal: '#85d5ca', error: '#ffb4ab',
    user: '#2c3c32', hero: '#24382f', heroText: '#bdd0c3' },
  light: { background: '#f7f9f6', surface: '#ffffff', elevated: '#eaf0e9', line: '#d3ded5',
    text: '#202d26', muted: '#56695e', accent: '#376d47', onAccent: '#ffffff', teal: '#23796f', error: '#b3261e',
    user: '#e0eee2', hero: '#dfeddf', heroText: '#48644e' },
}
export type AppColors = typeof palettes.dark
export type AppearanceMode = 'system' | 'light' | 'dark'
type Appearance = { colors: AppColors; mode: AppearanceMode; dark: boolean; theme: typeof MD3DarkTheme; setMode(mode: AppearanceMode): Promise<void> }
const AppearanceContext = createContext<Appearance | null>(null)

export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const system = useColorScheme(), [mode, setPreference] = useState<AppearanceMode>('system')
  useEffect(() => { void AsyncStorage.getItem('runweft.appearance').then(value => {
    if (value === 'light' || value === 'dark' || value === 'system') setPreference(value)
  }).catch(() => {}) }, [])
  const dark = mode === 'dark' || mode === 'system' && system === 'dark'
  const value = useMemo<Appearance>(() => {
    const colors = dark ? palettes.dark : palettes.light, base = dark ? MD3DarkTheme : MD3LightTheme
    return { colors, mode, dark, theme: { ...base, roundness: 5, colors: { ...base.colors,
      primary: colors.accent, onPrimary: colors.onAccent, primaryContainer: colors.user,
      secondary: colors.teal, secondaryContainer: colors.elevated, onSecondaryContainer: colors.teal,
      background: colors.background, surface: colors.surface, surfaceVariant: colors.elevated,
      onSurface: colors.text, onSurfaceVariant: colors.muted, outline: colors.line, error: colors.error } },
    async setMode(next) { await AsyncStorage.setItem('runweft.appearance', next); setPreference(next) } }
  }, [mode, dark])
  useEffect(() => { void SystemUI.setBackgroundColorAsync(value.colors.background).catch(() => {}) }, [value.colors.background])
  return React.createElement(AppearanceContext.Provider, { value }, children)
}
export function useAppearance() {
  const value = useContext(AppearanceContext)
  if (!value) throw new Error('AppearanceProvider missing')
  return value
}
