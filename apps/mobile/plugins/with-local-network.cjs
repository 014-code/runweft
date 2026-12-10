const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')
const { mkdir, writeFile } = require('node:fs/promises')
const path = require('node:path')

// Match api.ts: remote connections require HTTPS; these hosts are local development.
module.exports = function withLocalNetwork(config) {
  config = withAndroidManifest(config, result => {
    result.modResults.manifest.application[0].$['android:networkSecurityConfig'] = '@xml/runweft_network_security'
    return result
  })
  return withDangerousMod(config, ['android', async result => {
    const directory = path.join(result.modRequest.platformProjectRoot, 'app/src/main/res/xml')
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'runweft_network_security.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`)
    return result
  }])
}
