const { expo } = require('./app.json')

// Native credentials belong to the owner's build, never to the public repository.
module.exports = () => ({ ...expo,
  extra: { ...expo.extra, ...(process.env.EXPO_PUBLIC_EAS_PROJECT_ID ? { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } } : {}) },
  android: { ...expo.android, ...(process.env.RUNWEFT_GOOGLE_SERVICES_FILE ? { googleServicesFile: process.env.RUNWEFT_GOOGLE_SERVICES_FILE } : {}) },
})
