import React, { useEffect, useRef, useState } from 'react'
import { Keyboard, KeyboardAvoidingView, Platform, View } from 'react-native'

// Measure actual overlap: adjustResize may already have resized the Android
// window. Adding the full keyboard height again would lift the composer twice.
export default function KeyboardFrame({ children }: { children: React.ReactNode }) {
  const frame = useRef<React.ElementRef<typeof View>>(null), keyboardTop = useRef<number | null>(null), [overlap, setOverlap] = useState(0)
  function measure() {
    frame.current?.measureInWindow((_x, y, _width, height) => {
      setOverlap(keyboardTop.current === null ? 0 : Math.max(0, y + height - keyboardTop.current))
    })
  }
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', event => { keyboardTop.current = event.endCoordinates.screenY; measure() })
    const hidden = Keyboard.addListener('keyboardDidHide', () => { keyboardTop.current = null; setOverlap(0) })
    return () => { shown.remove(); hidden.remove() }
  }, [])
  return <View ref={frame} onLayout={measure} style={{ flex: 1 }}>
    <KeyboardAvoidingView style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? overlap : 0 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>{children}</KeyboardAvoidingView>
  </View>
}
