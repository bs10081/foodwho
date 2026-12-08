const ONBOARDING_STORAGE_KEY = 'foodwho.onboardingSeen'

export function hasSeenOnboardingLocal(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1'
    )
  } catch {
    return false
  }
}

export function markOnboardingSeenLocal() {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, '1')
  } catch {
    /* ignore */
  }
}
