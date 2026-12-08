export default {
  title: 'Sign in with email',
  subtitle:
    'Enter your email and we will send a one-time magic link (valid 15 minutes). A new email auto-creates your account; an existing one signs you in.',
  schoolRegisterNote:
    'Using your school email (@ncnu.edu.tw) gives you more assurance, and you will be marked as an NCNU student.',
  emailLabel: 'Email',
  submit: 'Send sign-in link',
  sent: 'Request accepted. If the email is registered, check your inbox for the sign-in link; it may take a moment to arrive.',
  error: 'Could not send the sign-in link. Check the email or try again later.',
  networkError: 'Could not reach the server. Check your connection and try again.',
  notConfigured: 'Sign-in email is not enabled yet. Please contact an administrator and try again later.',
  telegram: {
    badge: 'Telegram Mini App',
    title: 'Connect or start with Foodwho',
    subtitle:
      'Browse freely anytime. To post, +1, or claim orders, bind your existing Foodwho email or start instantly with Telegram.',
    bindTitle: 'Already have a Foodwho account? Bind existing email',
    bindDesc:
      'Enter your existing Foodwho email to receive a 6-digit code and link your history and campus verification here—no duplicate accounts.',
    sendCode: 'Send 6-digit code',
    sendingCode: 'Sending…',
    codeSent: 'If that email is registered, we sent a 6-digit code (valid 10 minutes). Enter it below.',
    otpPlaceholder: 'Enter 6-digit code',
    confirmBind: 'Confirm binding & sign in',
    confirming: 'Verifying…',
    bindInvalid: 'Code is incorrect or expired. Please double-check.',
    orDivider: 'Or new to Foodwho',
    quickCreateBtn: 'Start instantly with Telegram',
    quickCreating: 'Setting up…',
    quickCreateHint:
      'Start right inside Telegram. Verify your school email anytime via 6-digit OTP to unlock campus-scoped posts.',
    fallbackEmailToggle: 'Use standard email magic link instead',
    failed: 'Telegram sign-in failed. Reopen the Mini App and try again.',
  },
} as const
