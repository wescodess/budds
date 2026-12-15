<script setup lang="ts">
import { isLearnM3RemoteMcpEnabled } from '#shared/learn-m3-capabilities'
import {
  SIGN_IN_REDIRECT_QUERY,
  validateLearnStarterTrackSignInDestination,
  validateMcpOAuthAuthorizeSignInDestination,
} from '#shared/learn-sign-in-destination'
import { resolveVoidSignInDestination } from '~/utils/learn-void-routes'

definePageMeta({ layout: false })

const route = useRoute()
const router = useRouter()
const socialSignIn = useSignIn('social')
const { springGentle } = useMotionPresets()
const loginPending = computed(() => socialSignIn.status.value === 'pending')
const loginError = computed(() => socialSignIn.error.value?.message ?? '')

type GoogleSocialSignIn = (options: {
  provider: 'google'
  callbackURL: string
  errorCallbackURL?: string
}) => Promise<void>

async function loginWithGoogle() {
  const hashStart = route.fullPath.indexOf('#')
  const inheritedHash = hashStart === -1 ? '' : route.fullPath.slice(hashStart)
  const rawRedirect = route.query[SIGN_IN_REDIRECT_QUERY]
  const destination = resolveVoidSignInDestination(router, rawRedirect, inheritedHash)
    ?? validateLearnStarterTrackSignInDestination(rawRedirect)
    ?? (isLearnM3RemoteMcpEnabled() ? validateMcpOAuthAuthorizeSignInDestination(rawRedirect) : undefined)
  const loginQuery = destination ? new URLSearchParams({ [SIGN_IN_REDIRECT_QUERY]: destination }) : undefined
  await (socialSignIn.execute as GoogleSocialSignIn)({
    provider: 'google',
    callbackURL: destination ?? '/app',
    ...(loginQuery && { errorCallbackURL: `/login?${loginQuery}` }),
  })
}
</script>

<template>
  <div class="flex min-h-[var(--mobile-vh,100dvh)] items-center justify-center px-4 pb-[env(safe-area-inset-bottom)]">
    <div class="w-full max-w-sm space-y-6 p-4 sm:p-8">
      <Motion
        :initial="{ opacity: 0, y: 12 }"
        :animate="{ opacity: 1, y: 0 }"
        :transition="springGentle"
        as="h1"
        class="text-center text-2xl font-bold"
      >
        Sign in
      </Motion>
      <Motion
        :initial="{ opacity: 0, y: 12 }"
        :animate="{ opacity: 1, y: 0 }"
        :transition="{ ...springGentle, delay: 0.08 }"
        as="button"
        class="flex w-full items-center justify-center gap-2 rounded-lg border border-border px-4 py-3 font-medium transition-colors hover:bg-accent/10"
        :disabled="loginPending"
        :aria-busy="loginPending"
        @click="loginWithGoogle"
      >
        {{ loginPending ? 'Connecting…' : 'Continue with Google' }}
      </Motion>
      <p v-if="loginError" role="alert" class="text-center text-sm text-destructive">
        {{ loginError }}
      </p>
      <Motion
        :initial="{ opacity: 0 }"
        :animate="{ opacity: 1 }"
        :transition="{ duration: 0.3, delay: 0.18 }"
        class="flex items-center justify-center gap-4 text-xs text-muted-foreground"
      >
        <NuxtLink to="/terms" class="hover:text-foreground">Terms of Service</NuxtLink>
        <span aria-hidden="true">·</span>
        <NuxtLink to="/privacy" class="hover:text-foreground">Privacy Policy</NuxtLink>
      </Motion>
    </div>
  </div>
</template>
