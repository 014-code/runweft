export function appendDictation(draft: string, transcript: string) {
  const spoken = transcript.trim()
  if (!spoken) return draft
  return draft ? `${draft}${/\s$/.test(draft) ? '' : '\n'}${spoken}` : spoken
}
