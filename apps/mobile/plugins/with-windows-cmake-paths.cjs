const { withGradleProperties } = require('expo/config-plugins')

// Expo 58 defaults to 1024-character object paths. Windows SDK Ninja 1.10
// rejects them when OS long paths are disabled. Use CMake's existing path
// hashing for this build host; do not change the user's registry or SDK tools.
module.exports = function withWindowsCmakePaths(config) {
  if (process.platform !== 'win32') return config
  return withGradleProperties(config, result => {
    const key = 'expo.android.cmakeObjectPathMax'
    result.modResults = result.modResults.filter(item => item.key !== key)
    result.modResults.push({ type: 'property', key, value: '240' })
    return result
  })
}
