import { createAuthClient } from 'better-auth/react'
import { inferAdditionalFields, magicLinkClient } from 'better-auth/client/plugins'

export const authClient = createAuthClient({
  baseURL: '/api/auth',
  plugins: [
    magicLinkClient(),
    // mirrors worker/auth/auth.ts additionalFields
    inferAdditionalFields({
      user: {
        labId: { type: 'string', required: false },
        lang: { type: 'string' },
        notifyEmail: { type: 'boolean' },
      },
    }),
  ],
})

export const { signIn, signOut, useSession } = authClient
