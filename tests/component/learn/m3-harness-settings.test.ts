import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createRouter, createWebHistory, RouterView, useRoute as useVueRouterRoute, useRouter as useVueRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { api } from '#convex/api'
import {
  m3ByokOpenRouterCallbackRequestSchema,
  m3ByokOpenRouterStartRequestSchema,
  m3ByokRevokeCredentialRequestSchema,
  m3ByokSaveCredentialRequestSchema,
} from '~~/shared/learn-m3-byok-vault'
import {
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_REMOTE_MCP_ENDPOINT_URL,
} from '~~/shared/learn-m3-harness-mcp'
import HarnessByokPane from '~/components/learn/harness/HarnessByokPane.vue'
import { useLearnM3HarnessSettings } from '~/composables/useLearnM3HarnessSettings'
import HarnessSettingsPage from '~/pages/app/settings/harness.vue'
import {
  computeOpenRouterReturnDedupeKey,
  findForbiddenHarnessCopyMatches,
  isFallbackEligibleNetworkOrBridgeError,
  isValidOpenRouterAuthorizationUrl,
  validateDirectApiKeyInput,
  type HarnessCredentialMetadataDto,
  type HarnessOAuthGrantDto,
  type HarnessPreferencesDto,
} from '~/utils/learn-m3-harness-settings'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

const capabilityState = vi.hoisted(() => ({
  harnessPreferences: true,
  remoteMcp: true,
  byokVault: true,
}))

vi.mock('~~/shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() {
      return capabilityState.harnessPreferences || capabilityState.remoteMcp || capabilityState.byokVault
    },
    isLearnM3HarnessEnabled: () => capabilityState.harnessPreferences,
    isLearnM3RemoteMcpEnabled: () => capabilityState.remoteMcp,
    isLearnM3ByokVaultEnabled: () => capabilityState.byokVault,
  }
})

const authState = {
  loggedIn: ref(true),
  ready: ref(true),
  user: ref<{ id?: string, name?: string | null, email?: string | null } | null>({
    id: 'user_harness_test',
    name: 'Test Learner',
    email: 'learner@budds.test',
  }),
}

const learnAccessState = {
  allowed: ref(true),
  checkingAccess: ref(false),
  treatmentContract: ref(null),
}

const byokVaultQueryData = ref<unknown>(null)
const harnessPrefsQueryData = ref<unknown>(null)
const credentialMetaQueryData = ref<unknown>(null)
const oauthGrantsQueryData = ref<unknown>(null)

const convexQueryCalls: Array<{ name: string, args: unknown }> = []
const mutationHandlers = {
  updateByokPreferences: vi.fn(),
  updateHarnessPreferences: vi.fn(),
  revokeByokCredential: vi.fn(),
  revokeHarnessOAuthGrant: vi.fn(),
}

const convexClientQuerySpy = vi.fn(async () => null)
const convexClientMutationSpy = vi.fn(async (mutationRef: unknown, args: unknown) => {
  const name = safeFunctionName(mutationRef)
  if (name === getFunctionName(api.learnM3Byok.updateByokPreferences)) {
    return await mutationHandlers.updateByokPreferences(args)
  }
  if (name === getFunctionName(api.learnM3HarnessFoundation.updateHarnessPreferences)) {
    return await mutationHandlers.updateHarnessPreferences(args)
  }
  if (name === getFunctionName(api.learnM3Byok.revokeByokCredential)) {
    return await mutationHandlers.revokeByokCredential(args)
  }
  if (name === getFunctionName(api.learnM3OAuth.revokeHarnessOAuthGrant)) {
    return await mutationHandlers.revokeHarnessOAuthGrant(args)
  }
  return undefined
})
const convexMutationTransportMode = {
  // 'direct_client': mirrors production `useConvex().mutation(...)` throwing client
  // 'convex_vue_swallow_wrapper': mirrors real `@convex-vue/core` `useConvexMutation().mutate()`
  //   which catches errors, populates `error.value`, calls `onError`, and resolves `undefined`
  // 'convex_vue_error_ref_only': catches errors, populates `error.value` without calling `onError`, resolves `undefined`
  mode: 'direct_client' as 'direct_client' | 'convex_vue_swallow_wrapper' | 'convex_vue_error_ref_only',
}
const byokFetchSpy = vi.fn(async (_url: string, _init?: Record<string, unknown>) => ({ enabled: true }) as unknown)

function safeFunctionName(refObj: unknown): string {
  try {
    return getFunctionName(refObj as FunctionReference<'query' | 'mutation'>)
  }
  catch {
    return String(refObj)
  }
}

mockNuxtImport('$fetch', () => (request: Parameters<typeof $fetch>[0], options?: Parameters<typeof $fetch>[1]) =>
  String(request).startsWith('/api/learn/m3/byok')
    ? byokFetchSpy(String(request), options as Record<string, unknown> | undefined)
    : globalThis.$fetch(request, options),
)

mockNuxtImport('useUserSession', () => () => authState)
mockNuxtImport('useLearnV2Access', () => () => learnAccessState)

mockNuxtImport('useConvexQuery', () => (queryRef: unknown, args: unknown) => {
  const name = safeFunctionName(queryRef)
  if (name.startsWith('learnM3')) {
    convexQueryCalls.push({ name, args })
  }
  if (name === getFunctionName(api.learnM3Byok.getByokVaultSummary)) {
    return { data: byokVaultQueryData, pending: ref(false), error: ref(null) }
  }
  if (name === getFunctionName(api.learnM3HarnessFoundation.getHarnessPreferences)) {
    return { data: harnessPrefsQueryData, pending: ref(false), error: ref(null) }
  }
  if (name === getFunctionName(api.learnM3HarnessFoundation.listHarnessCredentialMetadata)) {
    return { data: credentialMetaQueryData, pending: ref(false), error: ref(null) }
  }
  if (name === getFunctionName(api.learnM3OAuth.listHarnessOAuthGrants)) {
    return { data: oauthGrantsQueryData, pending: ref(false), error: ref(null) }
  }
  return { data: ref(null), pending: ref(false), error: ref(null) }
})

mockNuxtImport('useConvexMutation', () => (
  mutationRef: unknown,
  options?: { onSuccess?: (data: unknown) => void, onError?: (err: unknown) => void },
) => {
  const name = safeFunctionName(mutationRef)
  const isLoading = ref(false)
  const error = ref<unknown>(undefined)

  const dispatch = async (args: unknown) => {
    if (name === getFunctionName(api.learnM3Byok.updateByokPreferences)) {
      return await mutationHandlers.updateByokPreferences(args)
    }
    if (name === getFunctionName(api.learnM3HarnessFoundation.updateHarnessPreferences)) {
      return await mutationHandlers.updateHarnessPreferences(args)
    }
    if (name === getFunctionName(api.learnM3Byok.revokeByokCredential)) {
      return await mutationHandlers.revokeByokCredential(args)
    }
    if (name === getFunctionName(api.learnM3OAuth.revokeHarnessOAuthGrant)) {
      return await mutationHandlers.revokeHarnessOAuthGrant(args)
    }
    return undefined
  }

  return {
    isLoading,
    error,
    // Mirrors `node_modules/@convex-vue/core/dist/convex-vue.js` (~line 124) when swallow mode is active:
    // catches rejections internally, sets `error.value`, optionally triggers `onError`, and resolves `undefined`.
    mutate: async (args: unknown) => {
      if (convexMutationTransportMode.mode === 'direct_client') {
        return await dispatch(args)
      }
      try {
        isLoading.value = true
        const result = await dispatch(args)
        options?.onSuccess?.(result)
        return result
      }
      catch (err) {
        error.value = err
        if (convexMutationTransportMode.mode === 'convex_vue_swallow_wrapper') {
          options?.onError?.(err)
        }
        return undefined
      }
      finally {
        isLoading.value = false
      }
    },
  }
})

mockNuxtImport('useConvex', () => () => ({
  query: convexClientQuerySpy,
  ...(convexMutationTransportMode.mode === 'direct_client'
    ? { mutation: convexClientMutationSpy }
    : {}),
  onUpdate: () => () => {},
}))

function makePreferences(overrides: Partial<HarnessPreferencesDto> = {}): HarnessPreferencesDto {
  return {
    configured: true,
    activeLane: 'byok_openrouter',
    strictZeroDataRetention: false,
    fallbackToOpenWeight: true,
    generation: 2,
    updatedAt: 1_800_000_000_000,
    ...overrides,
  }
}

function makeCredential(overrides: Partial<HarnessCredentialMetadataDto> = {}): HarnessCredentialMetadataDto {
  return {
    credentialId: 'cred_doc_1',
    keyId: 'byok_dk_anthropic_key_0001',
    provider: 'anthropic',
    connectionSource: 'direct_api_key',
    status: 'active',
    envelopeVersion: 1,
    keyVersion: 'v1',
    maskedSuffix: '****4A9F',
    generation: 1,
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
    revokedAt: null,
    ...overrides,
  }
}

function makeGrant(overrides: Partial<HarnessOAuthGrantDto> = {}): HarnessOAuthGrantDto {
  const nowMs = Date.now()
  return {
    grantId: 'm3g_claude_desktop_00000001',
    clientId: 'm3cl_claude_desktop_00000001',
    lane: 'remote_mcp',
    audience: BUDDS_REMOTE_MCP_ENDPOINT_URL,
    scopes: ['budds.learn.read', 'budds.learn.write'],
    generation: 1,
    status: 'active',
    deviceLabel: 'Claude Desktop · macOS',
    lastUsedAt: nowMs - 60_000,
    expiresAt: nowMs + 30 * 86_400_000,
    createdAt: nowMs - 86_400_000,
    revokedAt: null,
    revocationReason: null,
    ...overrides,
  }
}

function listHarnessUiSourceFiles(): string[] {
  const dir = resolve(REPO_ROOT, 'app/components/learn/harness')
  const components = readdirSync(dir)
    .filter(name => name.endsWith('.vue') || name.endsWith('.ts'))
    .sort()
    .map(name => resolve(dir, name))
  return [
    resolve(REPO_ROOT, 'app/pages/app/settings/harness.vue'),
    resolve(REPO_ROOT, 'app/composables/useLearnM3HarnessSettings.ts'),
    resolve(REPO_ROOT, 'app/utils/learn-m3-harness-settings.ts'),
    ...components,
  ]
}

describe('M3-B AI Harness & Connections Settings Workbench (/app/settings/harness)', () => {
  const fetchSpy = byokFetchSpy
  let replaceStateSpy: ReturnType<typeof vi.spyOn>
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    capabilityState.harnessPreferences = true
    capabilityState.remoteMcp = true
    capabilityState.byokVault = true

    learnAccessState.allowed.value = true
    learnAccessState.checkingAccess.value = false

    convexQueryCalls.length = 0
    convexMutationTransportMode.mode = 'direct_client'
    convexClientQuerySpy.mockReset()
    convexClientQuerySpy.mockResolvedValue(null)
    convexClientMutationSpy.mockClear()

    mutationHandlers.updateByokPreferences.mockReset()
    mutationHandlers.updateHarnessPreferences.mockReset()
    mutationHandlers.revokeByokCredential.mockReset()
    mutationHandlers.revokeHarnessOAuthGrant.mockReset()

    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences(),
      credentials: [makeCredential()],
      hasActiveByokCredential: true,
      activeProviders: ['anthropic'],
    }
    harnessPrefsQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences(),
    }
    credentialMetaQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      credentials: [makeCredential()],
    }
    oauthGrantsQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-oauth.v1',
      grants: [
        makeGrant(),
        makeGrant({
          grantId: 'm3g_bridge_macbook_00000002',
          clientId: 'm3cl_bridge_macbook_00000002',
          lane: 'budds_bridge',
          deviceLabel: 'wesley-workstation-macbook-pro-16-m4-max-berkeley-cs294-distributed-labs.local',
        }),
      ],
    }

    fetchSpy.mockReset()
    fetchSpy.mockResolvedValue({ enabled: true })
    replaceStateSpy = vi.spyOn(window.history, 'replaceState')
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    window.localStorage.clear()
    window.sessionStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('renders all 4 lanes, Convex Authority Guarantee, mobile Browse lanes disclosure, focus retention, and zero Void Lab mentions', async () => {
    const wrapper = await mountSuspended(HarnessSettingsPage, {
      attachTo: document.body,
      route: '/app/settings/harness',
    })
    await flushPromises()

    const text = wrapper.text()
    expect(wrapper.get('[data-testid="harness-workbench-heading"]').text()).toBe('AI harness')
    expect(wrapper.find('[data-testid="harness-rail-lane-web_open_weight"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="harness-rail-lane-budds_bridge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="harness-rail-lane-remote_mcp"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="harness-rail-lane-byok_openrouter"]').exists()).toBe(true)

    // Pinned Convex Authority Guarantee callout
    const authorityText = wrapper.get('[data-testid="harness-convex-authority-callout"]').text()
    expect(authorityText).toContain('Convex authority guarantee')
    expect(authorityText).toContain('T0 evidence')
    expect(authorityText).toContain('rights-withdrawal')
    expect(authorityText).toContain('Learn Standard #20')

    // Zero Void Lab / sandbox.budds.app mentions
    expect(findForbiddenHarnessCopyMatches(text)).toEqual([])
    expect(text).not.toMatch(/void\s+lab|sandbox\.budds\.app|tier\s*3\s+sandbox/iu)

    // Mobile Browse lanes disclosure opens and moves focus cleanly to the selected pane heading on collapse
    const browseBtn = wrapper.get('[data-testid="harness-mobile-browse-lanes"]')
    expect(browseBtn.attributes('aria-expanded')).toBe('false')
    expect(browseBtn.text()).toContain('Browse lanes')
    await browseBtn.trigger('click')
    await nextTick()
    expect(browseBtn.attributes('aria-expanded')).toBe('true')
    expect(browseBtn.text()).toContain('Hide lanes')

    await wrapper.get('[data-testid="harness-rail-lane-web_open_weight"]').trigger('click')
    await nextTick()
    expect(browseBtn.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="harness-pane-web_open_weight"]').exists()).toBe(true)
    expect(document.activeElement?.textContent).toContain('Budds Open-Weight Default')

    // Switch through Local Bridge (including worst-case long workstation name) and Remote MCP
    await wrapper.get('[data-testid="harness-rail-lane-budds_bridge"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="harness-pane-budds_bridge"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('wesley-workstation-macbook-pro-16-m4-max-berkeley-cs294-distributed-labs.local')

    await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="harness-pane-remote_mcp"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="harness-remote-mcp-endpoint"]').text()).toBe(BUDDS_REMOTE_MCP_ENDPOINT_URL)

    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('disables all interactive mutation/connect/save/revoke controls while access is checking (G-06 / G-08)', async () => {
    learnAccessState.checkingAccess.value = true
    learnAccessState.allowed.value = false

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="harness-checking-access-banner"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="harness-default-lane-select"]').element as HTMLSelectElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="harness-open-weight-fallback-switch"]').element as HTMLButtonElement).disabled).toBe(true)

    // Open-Weight primary CTA must also be disabled & demoted to outline while checking (G-06 / G-08)
    const openExternalCta = wrapper.get('[data-testid="harness-open-external-lane-cta"]')
    expect((openExternalCta.element as HTMLButtonElement).disabled).toBe(true)
    expect(openExternalCta.classes()).not.toContain('bg-primary')
    expect(openExternalCta.classes()).toContain('border-input')

    // Switch to Local Bridge & Remote MCP lanes while checking — Set-as-default CTAs disabled & demoted
    await wrapper.get('[data-testid="harness-rail-lane-budds_bridge"]').trigger('click')
    await nextTick()
    const bridgeDefaultBtn = wrapper.get('[data-testid="harness-set-default-budds_bridge"]')
    expect((bridgeDefaultBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(bridgeDefaultBtn.classes()).not.toContain('bg-primary')

    await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()
    const mcpDefaultBtn = wrapper.get('[data-testid="harness-set-default-remote_mcp"]')
    expect((mcpDefaultBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(mcpDefaultBtn.classes()).not.toContain('bg-primary')

    // Switch to BYOK lane while checking — connect, save, ZDR, and fallback controls must ALL be disabled
    await wrapper.get('[data-testid="harness-rail-lane-byok_openrouter"]').trigger('click')
    await nextTick()
    const connectOpenRouterBtn = wrapper.get('[data-testid="harness-connect-openrouter-btn"]')
    expect((connectOpenRouterBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(connectOpenRouterBtn.classes()).not.toContain('bg-primary')
    expect((wrapper.get('[data-testid="harness-save-direct-key-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="harness-zdr-switch"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="harness-byok-fallback-switch"]').element as HTMLButtonElement).disabled).toBe(true)

    expect(convexQueryCalls).toHaveLength(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('renders fail-closed access-denied card with /app link and fires ZERO API/query/mutation calls when denied (even with OAuth query params)', async () => {
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = false

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness?code=or_denied_code_12345&state=denied_state_value_0123456789abcdef',
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="harness-access-denied"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="harness-workbench-shell"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="harness-denied-return-link"]').attributes('href')).toBe('/app')

    // Sensitive OAuth params stripped fail-closed and ZERO network/Convex calls executed!
    expect(convexQueryCalls).toHaveLength(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mutationHandlers.updateByokPreferences).not.toHaveBeenCalled()
    expect(mutationHandlers.revokeHarnessOAuthGrant).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('renders clean default-off read-only preview when capabilities are false and immediately wipes hydrated state if server flips to enabled: false (G-01)', async () => {
    capabilityState.harnessPreferences = false
    capabilityState.remoteMcp = false
    capabilityState.byokVault = false

    const wrapperOff = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    expect(wrapperOff.find('[data-testid="harness-capability-off-banner"]').exists()).toBe(true)
    expect(wrapperOff.get('[data-testid="harness-open-weight-status-pill"]').text()).toContain('Active default')
    expect((wrapperOff.get('[data-testid="harness-default-lane-select"]').element as HTMLSelectElement).disabled).toBe(true)
    expect(convexQueryCalls).toHaveLength(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapperOff.unmount()

    // Now test live -> server flips to `{ enabled: false }` wipes hydrated masked credentials immediately!
    capabilityState.harnessPreferences = true
    capabilityState.remoteMcp = true
    capabilityState.byokVault = true
    const wrapperLive = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    expect(wrapperLive.text()).toContain('••••4A9F')
    byokVaultQueryData.value = { enabled: false, policyVersion: 'learn-v2.m3-harness.v1', reason: 'm3_byok_vault_disabled' }
    harnessPrefsQueryData.value = { enabled: false, policyVersion: 'learn-v2.m3-harness.v1', reason: 'm3_harness_disabled' }
    oauthGrantsQueryData.value = { enabled: false, policyVersion: 'learn-v2.m3-harness.v1', reason: 'm3_remote_mcp_disabled' }
    await nextTick()
    await flushPromises()

    expect(wrapperLive.text()).not.toContain('••••4A9F')
    expect(wrapperLive.find('[data-testid="harness-capability-off-banner"]').exists()).toBe(true)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapperLive.unmount()
  })

  it('encrypts & saves a write-only direct API key matching server Zod schema, clears input immediately, displays masked suffix only, and never persists plaintext in storage', async () => {
    const secretKey = 'sk-ant-test-write-only-secret-value-9911'
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    fetchSpy.mockImplementation(async (url: string, init: { body?: Record<string, unknown> }) => {
      expect(url).toBe('/api/learn/m3/byok/credentials')
      const parsed = m3ByokSaveCredentialRequestSchema.safeParse(init.body)
      expect(parsed.success, 'Direct key POST payload must strictly match m3ByokSaveCredentialRequestSchema').toBe(true)
      return {
        enabled: true,
        policyVersion: 'learn-v2.m3-harness.v1',
        credential: {
          keyId: 'byok_dk_saved_0000000001',
          provider: 'openai',
          providerLabel: 'OpenAI',
          maskedSuffix: '****9911',
          keyVersion: 1,
          credentialGeneration: 1,
          status: 'active',
          connectionSource: 'direct_api_key',
          createdAt: 1_800_000_000_000,
          updatedAt: 1_800_000_000_000,
        },
        rotatedCount: 0,
        preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
      }
    })

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    await wrapper.get('[data-testid="harness-rail-lane-byok_openrouter"]').trigger('click')
    await nextTick()

    // Invalid short key rejected client-side BEFORE calling server
    const keyInput = wrapper.get('[data-testid="harness-byok-key-input"]')
    expect(keyInput.attributes('type')).toBe('password')
    expect(keyInput.attributes('autocomplete')).toBe('off')
    expect(keyInput.attributes('spellcheck')).toBe('false')
    await keyInput.setValue('short')
    await wrapper.get('[data-testid="harness-direct-key-form"]').trigger('submit')
    await nextTick()
    expect(wrapper.get('[data-testid="harness-byok-key-error"]').text()).toContain('at least 8 characters')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Valid OpenAI key submits, clears reactive input IMMEDIATELY, and never persists plaintext
    await wrapper.get('[data-testid="harness-byok-provider-select"]').setValue('openai')
    await keyInput.setValue(secretKey)
    await wrapper.get('[data-testid="harness-direct-key-form"]').trigger('submit')
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect((keyInput.element as HTMLInputElement).value).toBe('')
    expect(wrapper.text()).toContain('••••9911')
    expect(wrapper.text()).not.toContain(secretKey)
    expect(wrapper.html()).not.toContain(secretKey)
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    wrapper.unmount()
  })

  it('starts OpenRouter PKCE strictly matching server schema and rejects untrusted authorization URLs fail-closed', async () => {
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    // 1. Validate URL verifier rejects open redirects / non-S256 / non-OpenRouter URLs
    expect(isValidOpenRouterAuthorizationUrl('https://evil.example/auth?code_challenge=abc&code_challenge_method=S256')).toBe(false)
    expect(isValidOpenRouterAuthorizationUrl('javascript:alert(1)')).toBe(false)
    expect(isValidOpenRouterAuthorizationUrl('https://openrouter.ai/auth?callback_url=https%3A%2F%2Fbudds.app%2Fapp%2Fsettings%2Fharness%3Fstate%3D0123456789abcdef0123456789abcdef&code_challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&code_challenge_method=S256')).toBe(true)

    // 2. Untrusted URL returned from start endpoint fails closed without navigating
    fetchSpy.mockResolvedValueOnce({
      enabled: true,
      authorizationUrl: 'https://evil.example/phish',
      expiresAt: 1_800_000_600_000,
    })

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    await wrapper.get('[data-testid="harness-rail-lane-byok_openrouter"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="harness-connect-openrouter-btn"]').trigger('click')
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [startUrl, startInit] = fetchSpy.mock.calls[0]! as [string, { body: Record<string, unknown> }]
    expect(startUrl).toBe('/api/learn/m3/byok/openrouter/start')
    expect(m3ByokOpenRouterStartRequestSchema.safeParse(startInit.body).success).toBe(true)
    expect(startInit.body).toEqual({ callbackUrl: '/app/settings/harness' })
    expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('could not be verified')
    wrapper.unmount()
  })

  it('completes OpenRouter browser return handoff: strips code/state via replaceState, POSTs callback once, updates masked UI, and handles expired/cancelled recovery', async () => {
    const pkceCode = 'or_pkce_auth_code_secret_8822'
    const pkceState = 'pkce_state_token_0123456789abcdef012345'

    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    fetchSpy.mockImplementation(async (url: string, init: { body?: Record<string, unknown> }) => {
      expect(url).toBe('/api/learn/m3/byok/openrouter/callback')
      const parsed = m3ByokOpenRouterCallbackRequestSchema.safeParse(init.body)
      expect(parsed.success, 'OpenRouter callback POST payload must strictly match m3ByokOpenRouterCallbackRequestSchema').toBe(true)
      expect(init.body).toEqual({
        code: pkceCode,
        state: pkceState,
        callbackUrl: '/app/settings/harness',
        activateLane: true,
      })
      return {
        enabled: true,
        policyVersion: 'learn-v2.m3-harness.v1',
        credential: {
          keyId: 'byok_or_connected_00000001',
          provider: 'openrouter',
          providerLabel: 'OpenRouter',
          maskedSuffix: '****9Q2M',
          keyVersion: 1,
          credentialGeneration: 1,
          status: 'active',
          connectionSource: 'openrouter_pkce',
          createdAt: 1_800_000_000_000,
          updatedAt: 1_800_000_000_000,
        },
        rotatedCount: 0,
        preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
      }
    })

    window.history.replaceState({}, '', `/app/settings/harness?code=${pkceCode}&state=${pkceState}`)
    replaceStateSpy.mockClear()

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${pkceCode}&state=${pkceState}`,
    })
    await flushPromises()

    // Code and state stripped from URL via history.replaceState
    expect(replaceStateSpy).toHaveBeenCalled()
    expect(window.location.search).toBe('')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('OpenRouter connected · ••••9Q2M')
    expect(wrapper.find('[data-testid="harness-openrouter-connected-details"]').text()).toContain('••••9Q2M')
    expect(wrapper.text()).not.toContain(pkceCode)
    expect(wrapper.text()).not.toContain(pkceState)
    wrapper.unmount()

    // Expired/replayed state error shows sanitized recovery banner with Try connecting again CTA
    fetchSpy.mockReset()
    fetchSpy.mockRejectedValueOnce(new Error(`OpenRouter authorization state is invalid or expired (${pkceCode})`))
    const expiredCode = 'or_pkce_expired_7744'
    const expiredState = 'pkce_expired_state_0123456789abcdef0123'
    window.history.replaceState({}, '', `/app/settings/harness?code=${expiredCode}&state=${expiredState}`)
    const wrapperExpired = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${expiredCode}&state=${expiredState}`,
    })
    await flushPromises()

    expect(wrapperExpired.get('[data-testid="harness-action-banner"]').attributes('role')).toBe('alert')
    expect(wrapperExpired.get('[data-testid="harness-action-banner-detail"]').text()).toContain('expired or was already used')
    expect(wrapperExpired.get('[data-testid="harness-action-banner-retry"]').text()).toContain('Try connecting again')
    expect(wrapperExpired.text()).not.toContain(expiredCode)
    expect(wrapperExpired.text()).not.toContain(expiredState)
    wrapperExpired.unmount()

    // Provider cancellation (?error=access_denied) strips URL and fires ZERO callback POSTs
    fetchSpy.mockReset()
    window.history.replaceState({}, '', '/app/settings/harness?error=access_denied')
    const wrapperCancelled = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness?error=access_denied',
    })
    await flushPromises()

    expect(window.location.search).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(wrapperCancelled.get('[data-testid="harness-action-banner-headline"]').text()).toContain('OpenRouter connection cancelled')
    wrapperCancelled.unmount()
  })

  it('handles ZDR toggle, expectedGeneration conflict recovery, and instant fail-closed revoke with automatic fallback to web_open_weight', async () => {
    // 1. ZDR toggle succeeds with expectedGeneration
    mutationHandlers.updateByokPreferences.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ strictZeroDataRetention: true, generation: 3 }),
    })

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      attachTo: document.body,
      route: '/app/settings/harness',
    })
    await flushPromises()

    await wrapper.get('[data-testid="harness-zdr-switch"]').trigger('click')
    await flushPromises()

    expect(mutationHandlers.updateByokPreferences).toHaveBeenCalledWith({
      strictZeroDataRetention: true,
      expectedGeneration: 2,
    })
    expect(wrapper.get('[data-testid="harness-zdr-switch"]').attributes('aria-checked')).toBe('true')

    // 2. Conflict error triggers server reload and clear conflict recovery banner
    mutationHandlers.updateByokPreferences.mockRejectedValueOnce(
      new Error('generation_conflict: BYOK preferences generation mismatch'),
    )
    convexClientQuerySpy.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ strictZeroDataRetention: false, generation: 5 }),
      credentials: [makeCredential()],
      hasActiveByokCredential: true,
      activeProviders: ['anthropic'],
    })

    await wrapper.get('[data-testid="harness-zdr-switch"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('Preferences updated elsewhere')
    expect(convexClientQuerySpy).toHaveBeenCalledWith(api.learnM3Byok.getByokVaultSummary, {})

    // 3. Instant fail-closed revoke with Nitro bridge 503 fallback to api.learnM3Byok.revokeByokCredential
    fetchSpy.mockRejectedValueOnce(Object.assign(new Error('Bridge unavailable'), { statusCode: 503 }))
    mutationHandlers.revokeByokCredential.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      revokedCount: 1,
      revokedCredentials: [makeCredential({ status: 'revoked', revokedAt: 1_800_000_100_000, generation: 2 })],
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 6 }),
      hasActiveByokCredential: false,
      activeProviders: [],
      laneResetToOpenWeight: true,
    })

    await wrapper.get('[data-testid="harness-revoke-credential-byok_dk_anthropic_key_0001"]').trigger('click')
    await nextTick()

    const confirmStrip = wrapper.get('[data-testid="harness-revoke-confirm-strip"]')
    expect(confirmStrip.text()).toContain('automatically fall back to Budds Open-Weight Default')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="harness-revoke-confirm-btn"]').element)

    await wrapper.get('[data-testid="harness-revoke-confirm-btn"]').trigger('click')
    await flushPromises()

    // Verified Nitro revoke payload against strict Zod schema AND fell back cleanly to Convex mutation on 503!
    const [revokeUrl, revokeInit] = fetchSpy.mock.calls[0]! as [string, { body: Record<string, unknown> }]
    expect(revokeUrl).toBe('/api/learn/m3/byok/credentials/revoke')
    expect(m3ByokRevokeCredentialRequestSchema.safeParse(revokeInit.body).success).toBe(true)
    expect(mutationHandlers.revokeByokCredential).toHaveBeenCalledWith({
      keyId: 'byok_dk_anthropic_key_0001',
      provider: 'anthropic',
    })

    expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('Switched back to Open-Weight Default')
    expect(wrapper.get('[data-testid="harness-rail-sub-web_open_weight"]').text()).toContain('Active default')
    expect(wrapper.find('[data-testid="harness-byok-credentials-empty"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('displays all 8 frozen Remote MCP tools with read/write scope badges and revokes OAuth grants fail-closed', async () => {
    mutationHandlers.revokeHarnessOAuthGrant.mockResolvedValueOnce({
      enabled: true,
      rollbackRevocationActive: false,
      policyVersion: 'learn-v2.m3-oauth.v1',
      revoked: true,
      alreadyRevoked: false,
      grantId: 'm3g_claude_desktop_00000001',
      revokedTokenCount: 2,
    })

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      attachTo: document.body,
      route: '/app/settings/harness',
    })
    await flushPromises()

    await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()

    // Exact 8 frozen tools from shared/learn-m3-harness-mcp.ts
    expect(BUDDS_HARNESS_MCP_TOOLS).toHaveLength(8)
    for (const toolName of BUDDS_HARNESS_MCP_TOOLS) {
      expect(wrapper.find(`[data-testid="harness-mcp-tool-${toolName}"]`).exists()).toBe(true)
    }
    expect(wrapper.get('[data-testid="harness-mcp-tool-scope-budds_start_day"]').text()).toBe('Read')
    expect(wrapper.get('[data-testid="harness-mcp-tool-scope-budds_submit_attempt"]').text()).toBe('Write')
    expect(wrapper.get('[data-testid="harness-mcp-tool-scope-budds_reflow_week"]').text()).toBe('Read / Write')

    // Revoke active Remote MCP OAuth grant via inline confirmation strip
    await wrapper.get('[data-testid="harness-revoke-mcp-grant-m3g_claude_desktop_00000001"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="harness-revoke-confirm-strip"]').text()).toContain('Claude Desktop · macOS')

    await wrapper.get('[data-testid="harness-revoke-confirm-btn"]').trigger('click')
    await flushPromises()

    expect(mutationHandlers.revokeHarnessOAuthGrant).toHaveBeenCalledWith({
      grantId: 'm3g_claude_desktop_00000001',
      reason: 'owner_revoked',
    })
    expect(wrapper.get('[data-testid="harness-action-banner-detail"]').text()).toContain('2 active tokens invalidated')
    expect(wrapper.find('[data-testid="harness-remote-mcp-grants-empty"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('prevents duplicate concurrent submissions during rapid double-clicks', async () => {
    let resolveMutation!: (val: unknown) => void
    mutationHandlers.updateByokPreferences.mockImplementationOnce(
      () => new Promise((resolve) => { resolveMutation = resolve }),
    )

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    const zdrSwitch = wrapper.get('[data-testid="harness-zdr-switch"]')
    await zdrSwitch.trigger('click')
    await zdrSwitch.trigger('click')
    await nextTick()

    expect(mutationHandlers.updateByokPreferences).toHaveBeenCalledTimes(1)
    expect((zdrSwitch.element as HTMLButtonElement).disabled).toBe(true)

    resolveMutation({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ strictZeroDataRetention: true, generation: 3 }),
    })
    await flushPromises()
    expect((zdrSwitch.element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })

  it('strips OpenRouter OAuth params immediately during checking, completes once on checking -> allowed, and never replays after denied -> allowed', async () => {
    // 1. checking -> allowed: strips URL IMMEDIATELY while checking (0 POSTs), then executes single POST on allowed
    const pkceCode = 'or_pkce_checking_code_4411'
    const pkceState = 'pkce_checking_state_0123456789abcdef012'
    learnAccessState.checkingAccess.value = true
    learnAccessState.allowed.value = false
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    fetchSpy.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      credential: {
        keyId: 'byok_or_checking_00000001',
        provider: 'openrouter',
        providerLabel: 'OpenRouter',
        maskedSuffix: '****7K3P',
        keyVersion: 1,
        credentialGeneration: 1,
        status: 'active',
        connectionSource: 'openrouter_pkce',
        createdAt: 1_800_000_000_000,
        updatedAt: 1_800_000_000_000,
      },
      rotatedCount: 0,
      preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
    })

    window.history.replaceState({}, '', `/app/settings/harness?code=${pkceCode}&state=${pkceState}`)
    replaceStateSpy.mockClear()

    const wrapperCheckingToAllowed = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${pkceCode}&state=${pkceState}`,
    })
    await flushPromises()

    // URL stripped IMMEDIATELY while checking, with ZERO callback POSTs yet
    expect(replaceStateSpy).toHaveBeenCalled()
    expect(window.location.search).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Resolve access -> allowed: completes the single callback POST cleanly
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = true
    await nextTick()
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/learn/m3/byok/openrouter/callback')
    expect(wrapperCheckingToAllowed.get('[data-testid="harness-action-banner-headline"]').text()).toContain('OpenRouter connected · ••••7K3P')
    wrapperCheckingToAllowed.unmount()

    // 2. checking -> denied -> allowed: strips immediately during checking, 0 POSTs on denied, 0 replayed POSTs if later allowed
    fetchSpy.mockReset()
    const deniedFlowCode = 'or_pkce_check_denied_5522'
    const deniedFlowState = 'pkce_check_denied_state_0123456789abcdef'
    learnAccessState.checkingAccess.value = true
    learnAccessState.allowed.value = false
    window.history.replaceState({}, '', `/app/settings/harness?code=${deniedFlowCode}&state=${deniedFlowState}`)
    replaceStateSpy.mockClear()

    const wrapperCheckingToDenied = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${deniedFlowCode}&state=${deniedFlowState}`,
    })
    await flushPromises()

    expect(window.location.search).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()

    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = false
    await nextTick()
    await flushPromises()
    expect(wrapperCheckingToDenied.find('[data-testid="harness-access-denied"]').exists()).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Flipping access later from denied -> allowed must NEVER replay the discarded OAuth callback
    learnAccessState.allowed.value = true
    await nextTick()
    await flushPromises()
    expect(fetchSpy).not.toHaveBeenCalled()
    wrapperCheckingToDenied.unmount()

    // 3. Initial denied -> allowed: strips immediately on mount, 0 POSTs on denied, 0 replayed POSTs if later allowed
    fetchSpy.mockReset()
    const initialDeniedCode = 'or_pkce_init_denied_6633'
    const initialDeniedState = 'pkce_init_denied_state_0123456789abcdef0'
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = false
    window.history.replaceState({}, '', `/app/settings/harness?code=${initialDeniedCode}&state=${initialDeniedState}`)
    replaceStateSpy.mockClear()

    const wrapperInitialDenied = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${initialDeniedCode}&state=${initialDeniedState}`,
    })
    await flushPromises()

    expect(window.location.search).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()

    learnAccessState.allowed.value = true
    await nextTick()
    await flushPromises()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapperInitialDenied.unmount()
  })

  it('prevents stale route.query lane yank or banner overwrite when byokVaultAvailable flips false after callback completion or 404', async () => {
    // 1. Post-completion byokVaultAvailable: true -> false does NOT yank selectedLane back to byok_openrouter or overwrite banner
    const pkceCode = 'or_pkce_post_flip_1122'
    const pkceState = 'pkce_post_flip_state_0123456789abcdef012'
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }
    fetchSpy.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      credential: {
        keyId: 'byok_or_postflip_00000001',
        provider: 'openrouter',
        providerLabel: 'OpenRouter',
        maskedSuffix: '****5N8R',
        keyVersion: 1,
        credentialGeneration: 1,
        status: 'active',
        connectionSource: 'openrouter_pkce',
        createdAt: 1_800_000_000_000,
        updatedAt: 1_800_000_000_000,
      },
      rotatedCount: 0,
      preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
    })

    window.history.replaceState({}, '', `/app/settings/harness?code=${pkceCode}&state=${pkceState}`)
    const wrapperPostFlip = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${pkceCode}&state=${pkceState}`,
    })
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(wrapperPostFlip.get('[data-testid="harness-action-banner-headline"]').text()).toContain('OpenRouter connected · ••••5N8R')

    // User switches away to Lane 1 (Open-Weight Default)
    await wrapperPostFlip.get('[data-testid="harness-rail-lane-web_open_weight"]').trigger('click')
    await nextTick()
    expect(wrapperPostFlip.find('[data-testid="harness-pane-web_open_weight"]').exists()).toBe(true)

    // Server flips BYOK vault to disabled (byokVaultAvailable: true -> false)
    byokVaultQueryData.value = {
      enabled: false,
      policyVersion: 'learn-v2.m3-harness.v1',
      reason: 'm3_byok_vault_disabled',
    }
    await nextTick()
    await flushPromises()

    // Must stay on Lane 1, keep original banner (not overwritten with "BYOK vault is currently disabled"), and never re-POST
    expect(wrapperPostFlip.find('[data-testid="harness-pane-web_open_weight"]').exists()).toBe(true)
    expect(wrapperPostFlip.find('[data-testid="harness-pane-byok_openrouter"]').exists()).toBe(false)
    expect(wrapperPostFlip.get('[data-testid="harness-action-banner-headline"]').text()).toContain('OpenRouter connected · ••••5N8R')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    wrapperPostFlip.unmount()

    // 2. Callback 404 (server disables BYOK mid-callback) must NOT overwrite error banner or yank lane on subsequent navigation
    fetchSpy.mockReset()
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }
    fetchSpy.mockRejectedValueOnce(Object.assign(new Error('m3_byok_vault_disabled'), { statusCode: 404 }))

    const code404 = 'or_pkce_404_code_3344'
    const state404 = 'pkce_404_state_token_0123456789abcdef012'
    window.history.replaceState({}, '', `/app/settings/harness?code=${code404}&state=${state404}`)

    const wrapper404 = await mountSuspended(HarnessSettingsPage, {
      route: `/app/settings/harness?code=${code404}&state=${state404}`,
    })
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(wrapper404.get('[data-testid="harness-action-banner-headline"]').text()).toBe('Could not complete OpenRouter connection')

    await wrapper404.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()
    expect(wrapper404.find('[data-testid="harness-pane-remote_mcp"]').exists()).toBe(true)
    expect(wrapper404.get('[data-testid="harness-action-banner-headline"]').text()).toBe('Could not complete OpenRouter connection')
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper404.unmount()
  })

  it('disables preference-mutating controls when remoteMcp is enabled standalone (harnessPreferencesAvailable === false) while keeping OAuth grant revocation enabled', async () => {
    capabilityState.harnessPreferences = false
    capabilityState.byokVault = false
    capabilityState.remoteMcp = true

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    // Standalone remoteMcp is active (not full capability-off preview)
    expect(wrapper.find('[data-testid="harness-capability-off-banner"]').exists()).toBe(false)

    // Rail default-lane select and Open-Weight fallback switch must be disabled
    expect((wrapper.get('[data-testid="harness-default-lane-select"]').element as HTMLSelectElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="harness-open-weight-fallback-switch"]').element as HTMLButtonElement).disabled).toBe(true)

    // Local Bridge "Make Local Bridge default" must be disabled & demoted while unpair remains enabled
    await wrapper.get('[data-testid="harness-rail-lane-budds_bridge"]').trigger('click')
    await nextTick()
    const bridgeDefaultBtn = wrapper.get('[data-testid="harness-set-default-budds_bridge"]')
    expect((bridgeDefaultBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(bridgeDefaultBtn.classes()).not.toContain('bg-primary')
    expect((wrapper.get('[data-testid="harness-revoke-bridge-grant-m3g_bridge_macbook_00000002"]').element as HTMLButtonElement).disabled).toBe(false)

    // Remote MCP "Make Remote MCP default" must be disabled & demoted while OAuth grant revoke remains enabled
    await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()
    const mcpDefaultBtn = wrapper.get('[data-testid="harness-set-default-remote_mcp"]')
    expect((mcpDefaultBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(mcpDefaultBtn.classes()).not.toContain('bg-primary')
    expect((wrapper.get('[data-testid="harness-revoke-mcp-grant-m3g_claude_desktop_00000001"]').element as HTMLButtonElement).disabled).toBe(false)

    expect(mutationHandlers.updateByokPreferences).not.toHaveBeenCalled()
    expect(mutationHandlers.updateHarnessPreferences).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('synchronizes OAuth parameter stripping with a real Vue Router instance across router.push and router.back, and never retains raw code/state in deduplication memory', async () => {
    const pkceCode = 'or_pkce_router_sync_code_918273'
    const pkceState = 'pkce_router_sync_state_0123456789abcdef01'
    const handledKeys = new Set<string>()

    // 1. Verify computeOpenRouterReturnDedupeKey produces exact one-way SHA-256 without raw secrets
    const expectedCbHash = createHash('sha256')
      .update(`budds:m3-openrouter-cb:v1\0${pkceCode}\0${pkceState}`)
      .digest('hex')
    const cbKey = computeOpenRouterReturnDedupeKey({
      kind: 'callback',
      code: pkceCode,
      state: pkceState,
      valid: true,
    })
    expect(cbKey).toBe(`cb:sha256:${expectedCbHash}`)
    expect(cbKey).not.toContain(pkceCode)
    expect(cbKey).not.toContain(pkceState)

    const errKey = computeOpenRouterReturnDedupeKey({
      kind: 'provider_error',
      errorCode: 'access_denied',
      errorDescription: 'User cancelled authorization',
    })
    expect(errKey).toMatch(/^err:sha256:[0-9a-f]{64}$/u)
    expect(errKey).not.toContain('access_denied')

    // 2. Mount with a REAL Vue Router (createWebHistory) on callback URL with unrelated query + hash
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }
    const localFetchPost = vi.fn(async () => ({
      enabled: true,
      credential: {
        keyId: 'byok_or_router_00000001',
        provider: 'openrouter' as const,
        maskedSuffix: '****8R1T',
        keyVersion: 1,
        credentialGeneration: 1,
        status: 'active' as const,
        connectionSource: 'openrouter_pkce' as const,
      },
      rotatedCount: 0,
      preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
    }))

    const HarnessStub = defineComponent({
      name: 'HarnessRouterSyncTestView',
      setup() {
        const activeRoute = useVueRouterRoute()
        const activeRouter = useVueRouter()
        const harness = useLearnM3HarnessSettings({
          route: activeRoute as unknown as {
            path: string
            fullPath: string
            hash: string
            query: Record<string, unknown>
          },
          router: activeRouter,
          fetchPost: localFetchPost as <TResponse>(url: string, body: Record<string, unknown>) => Promise<TResponse>,
          handledCallbackKeys: handledKeys,
        })
        return () => h('div', { 'data-testid': 'router-sync-banner' }, harness.actionBanner.value?.headline ?? '')
      },
    })
    const OtherStub = defineComponent({
      name: 'OtherView',
      setup() {
        return () => h('div', { 'data-testid': 'other-view' }, 'Other page')
      },
    })

    window.history.replaceState(null, '', '/app/settings/harness')
    const router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/app/settings/harness', component: HarnessStub },
        { path: '/app/other', component: OtherStub },
      ],
    })
    await router.push(`/app/settings/harness?tab=audit&code=${pkceCode}&state=${pkceState}#vault`)
    await router.isReady()

    const AppRoot = defineComponent({
      setup() {
        return () => h(RouterView)
      },
    })

    const wrapper = mount(AppRoot, {
      global: { plugins: [router] },
    })
    await flushPromises()
    await nextTick()

    // Callback fired once, unrelated query param & hash preserved, code/state stripped from URL + Vue Router + history.state
    expect(localFetchPost).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.fullPath).toBe('/app/settings/harness?tab=audit#vault')
    expect(router.currentRoute.value.query).toEqual({ tab: 'audit' })
    expect(window.location.search).toBe('?tab=audit')
    expect(window.location.hash).toBe('#vault')
    expect(JSON.stringify(window.history.state)).not.toContain(pkceCode)
    expect(JSON.stringify(window.history.state)).not.toContain(pkceState)
    expect(JSON.stringify(window.history.state)).not.toContain('code=')
    expect(JSON.stringify(window.history.state)).not.toContain('state=')

    // Deduplication Set contains ONLY the non-secret SHA-256 key, never raw code or state
    expect(handledKeys.size).toBe(1)
    expect(handledKeys.has(cbKey)).toBe(true)
    const serializedKeys = [...handledKeys].join('\n')
    expect(serializedKeys).not.toContain(pkceCode)
    expect(serializedKeys).not.toContain(pkceState)
    expect(serializedKeys).not.toContain(pkceCode.slice(0, 12))
    expect(serializedKeys).not.toContain(pkceState.slice(0, 12))

    // Subsequent router.push('/app/other') MUST NOT restore ?code=&state= into history.state.back or preceding entry
    await router.push('/app/other')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/app/other')
    expect(window.history.state?.back).toBe('/app/settings/harness?tab=audit#vault')
    expect(JSON.stringify(window.history.state)).not.toContain(pkceCode)
    expect(JSON.stringify(window.history.state)).not.toContain(pkceState)
    expect(JSON.stringify(window.history.state)).not.toContain('code=')
    expect(JSON.stringify(window.history.state)).not.toContain('state=')

    // Navigating Back MUST land on clean URL without ?code= or ?state= reappearing
    const backDone = new Promise<void>((resolveAfterBack) => {
      const removeGuard = router.afterEach(() => {
        removeGuard()
        resolveAfterBack()
      })
    })
    router.back()
    await backDone
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/app/settings/harness?tab=audit#vault')
    expect(window.location.search).toBe('?tab=audit')
    expect(window.location.href).not.toContain(pkceCode)
    expect(window.location.href).not.toContain(pkceState)
    expect(window.location.href).not.toContain('code=')
    expect(window.location.href).not.toContain('state=')
    expect(JSON.stringify(window.history.state)).not.toContain(pkceCode)
    expect(JSON.stringify(window.history.state)).not.toContain(pkceState)
    expect(localFetchPost).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('uses an uncontrolled BYOK password input that immediately clears plaintext on 503 failure and on allowed -> checking access transitions', async () => {
    const failedSecret = 'sk-ant-fail-503-must-clear-secret-4242'
    const checkingSecret = 'sk-ant-checking-transition-secret-7788'

    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    let rejectPendingSave!: (error: Error) => void
    fetchSpy.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectPendingSave = reject
      }),
    )

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    await wrapper.get('[data-testid="harness-rail-lane-byok_openrouter"]').trigger('click')
    await nextTick()

    const keyInput = wrapper.get('[data-testid="harness-byok-key-input"]')
    const saveBtn = wrapper.get('[data-testid="harness-save-direct-key-btn"]')
    const byokPane = wrapper.findComponent(HarnessByokPane)
    expect(byokPane.exists()).toBe(true)

    // Initially disabled while input is empty
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)

    // (a) Simulated 503 failure clears DOM input IMMEDIATELY before awaiting request and keeps zero plaintext in DOM/Vue state
    await keyInput.setValue(failedSecret)
    await nextTick()
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(false)

    // Confirm plaintext is NOT stored in any reactive Vue setup state of HarnessByokPane
    // (Vue auto-unwraps `ref<string>` to strings in `setupState`; only the uncontrolled DOM element holds `.value` while typing)
    const setupState = (byokPane.vm as { $?: { setupState?: Record<string, unknown> } }).$?.setupState ?? {}
    const reactiveStringSetupValues = Object.entries(setupState)
      .filter(([, value]) => typeof value === 'string')
    expect(JSON.stringify(reactiveStringSetupValues)).not.toContain(failedSecret)
    expect('apiKeyDraft' in setupState).toBe(false)

    await wrapper.get('[data-testid="harness-direct-key-form"]').trigger('submit')
    await nextTick()

    // Cleared IMMEDIATELY BEFORE the async 503 rejection settles!
    expect((keyInput.element as HTMLInputElement).value).toBe('')
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)

    rejectPendingSave(Object.assign(new Error('BYOK vault temporarily unavailable'), { statusCode: 503 }))
    await flushPromises()

    expect((keyInput.element as HTMLInputElement).value).toBe('')
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="harness-byok-key-error"]').text()).toContain('BYOK vault temporarily unavailable')
    expect(wrapper.text()).not.toContain(failedSecret)
    expect(wrapper.html()).not.toContain(failedSecret)

    // (b) allowed -> checking access transition immediately wipes any typed draft
    await keyInput.setValue(checkingSecret)
    await nextTick()
    expect((keyInput.element as HTMLInputElement).value).toBe(checkingSecret)
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(false)

    learnAccessState.checkingAccess.value = true
    await nextTick()
    expect((keyInput.element as HTMLInputElement).value).toBe('')
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.html()).not.toContain(checkingSecret)

    // (c) Recover to allowed, type another draft, then server disables BYOK vault -> clears immediately too
    learnAccessState.checkingAccess.value = false
    await nextTick()
    const vaultDisabledSecret = 'sk-ant-vault-disabled-secret-3399'
    await keyInput.setValue(vaultDisabledSecret)
    await nextTick()
    expect((keyInput.element as HTMLInputElement).value).toBe(vaultDisabledSecret)

    byokVaultQueryData.value = {
      enabled: false,
      policyVersion: 'learn-v2.m3-harness.v1',
      reason: 'm3_byok_vault_disabled',
    }
    await nextTick()
    expect((keyInput.element as HTMLInputElement).value).toBe('')
    expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.html()).not.toContain(vaultDisabledSecret)
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('surfaces Convex mutation rejections for generation_conflict and revocations under real @convex-vue/core resolve-undefined-plus-error.value semantics AND throwing client mode', async () => {
    for (const mode of ['convex_vue_swallow_wrapper', 'convex_vue_error_ref_only', 'direct_client'] as const) {
      convexMutationTransportMode.mode = mode
      convexClientQuerySpy.mockReset()
      convexClientQuerySpy.mockResolvedValue(null)
      mutationHandlers.updateByokPreferences.mockReset()
      mutationHandlers.revokeByokCredential.mockReset()
      mutationHandlers.revokeHarnessOAuthGrant.mockReset()
      fetchSpy.mockReset()

      byokVaultQueryData.value = {
        enabled: true,
        policyVersion: 'learn-v2.m3-harness.v1',
        preferences: makePreferences({ strictZeroDataRetention: false, generation: 2 }),
        credentials: [makeCredential()],
        hasActiveByokCredential: true,
        activeProviders: ['anthropic'],
      }

      const wrapper = await mountSuspended(HarnessSettingsPage, {
        route: '/app/settings/harness',
      })
      await flushPromises()

      // 1. generation_conflict MUST reload server state and show "Preferences updated elsewhere" recovery banner
      mutationHandlers.updateByokPreferences.mockRejectedValueOnce(
        new Error('generation_conflict: BYOK preferences generation mismatch'),
      )
      convexClientQuerySpy.mockResolvedValueOnce({
        enabled: true,
        policyVersion: 'learn-v2.m3-harness.v1',
        preferences: makePreferences({ strictZeroDataRetention: false, generation: 5 }),
        credentials: [makeCredential()],
        hasActiveByokCredential: true,
        activeProviders: ['anthropic'],
      })

      await wrapper.get('[data-testid="harness-zdr-switch"]').trigger('click')
      await flushPromises()

      expect(convexClientQuerySpy, `mode=${mode} must reload server state on generation_conflict`).toHaveBeenCalledWith(
        api.learnM3Byok.getByokVaultSummary,
        {},
      )
      expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('Preferences updated elsewhere')

      // 2. Subsequent retry succeeds cleanly (stale error.value from previous failure must not leak)
      mutationHandlers.updateByokPreferences.mockResolvedValueOnce({
        enabled: true,
        policyVersion: 'learn-v2.m3-harness.v1',
        preferences: makePreferences({ strictZeroDataRetention: true, generation: 6 }),
      })
      await wrapper.get('[data-testid="harness-zdr-switch"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="harness-zdr-switch"]').attributes('aria-checked')).toBe('true')
      expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toContain('Strict Zero Data Retention enabled')

      // 3. BYOK revocation Convex fallback failure MUST surface error banner instead of silent false
      fetchSpy.mockRejectedValueOnce(Object.assign(new Error('Gateway unavailable'), { statusCode: 503 }))
      mutationHandlers.revokeByokCredential.mockRejectedValueOnce(new Error('BYOK revocation mutation failed'))

      await wrapper.get('[data-testid="harness-revoke-credential-byok_dk_anthropic_key_0001"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="harness-revoke-confirm-btn"]').trigger('click')
      await flushPromises()

      expect(wrapper.get('[data-testid="harness-action-banner"]').attributes('role')).toBe('alert')
      expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toBe('Could not revoke credential')
      expect(wrapper.get('[data-testid="harness-action-banner-detail"]').text()).toContain('BYOK revocation mutation failed')
      await wrapper.get('[data-testid="harness-revoke-cancel-btn"]').trigger('click')
      await nextTick()

      // 4. Remote MCP OAuth grant revocation failure MUST surface error banner instead of silent false
      mutationHandlers.revokeHarnessOAuthGrant.mockRejectedValueOnce(new Error('OAuth revocation rejected'))
      await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="harness-revoke-mcp-grant-m3g_claude_desktop_00000001"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="harness-revoke-confirm-btn"]').trigger('click')
      await flushPromises()

      expect(wrapper.get('[data-testid="harness-action-banner"]').attributes('role')).toBe('alert')
      expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toBe('Could not revoke OAuth connection')
      expect(wrapper.get('[data-testid="harness-action-banner-detail"]').text()).toContain('OAuth revocation rejected')

      expect(consoleErrorSpy).not.toHaveBeenCalled()
      wrapper.unmount()
    }
  })

  it('supersedes cached local credential patches when a newer revoked server generation arrives, excludes expired OAuth grants, blocks 500 revoke fallback, and avoids fake Copied states on clipboard failure', async () => {
    // 1. Restrict BYOK revoke fallback strictly to network errors and 502/503/504 (NEVER 500)
    expect(isFallbackEligibleNetworkOrBridgeError(Object.assign(new Error('Bad gateway'), { statusCode: 502 }))).toBe(true)
    expect(isFallbackEligibleNetworkOrBridgeError(Object.assign(new Error('Service unavailable'), { statusCode: 503 }))).toBe(true)
    expect(isFallbackEligibleNetworkOrBridgeError(Object.assign(new Error('Gateway timeout'), { statusCode: 504 }))).toBe(true)
    expect(isFallbackEligibleNetworkOrBridgeError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isFallbackEligibleNetworkOrBridgeError(Object.assign(new Error('Internal server error'), { statusCode: 500 }))).toBe(false)
    expect(isFallbackEligibleNetworkOrBridgeError({ response: { status: 500 } })).toBe(false)
    expect(isFallbackEligibleNetworkOrBridgeError(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))).toBe(false)

    // 2. Expired OAuth grants (expiresAt <= now) excluded from active Remote MCP and Local Bridge counts
    const nowMs = Date.now()
    oauthGrantsQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-oauth.v1',
      grants: [
        makeGrant({
          grantId: 'm3g_expired_mcp_00000001',
          lane: 'remote_mcp',
          deviceLabel: 'Expired Claude Session',
          expiresAt: nowMs - 60_000,
        }),
        makeGrant({
          grantId: 'm3g_active_mcp_00000002',
          lane: 'remote_mcp',
          deviceLabel: 'Active Claude Session',
          expiresAt: nowMs + 600_000,
        }),
        makeGrant({
          grantId: 'm3g_expired_bridge_00000003',
          lane: 'budds_bridge',
          deviceLabel: 'Expired Bridge Laptop',
          expiresAt: nowMs - 1_000,
        }),
      ],
    }

    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 0 }),
      credentials: [],
      hasActiveByokCredential: false,
      activeProviders: [],
    }

    const wrapper = await mountSuspended(HarnessSettingsPage, {
      route: '/app/settings/harness',
    })
    await flushPromises()

    // Expired bridge grant excluded -> rail shows "Not paired"
    expect(wrapper.get('[data-testid="harness-rail-sub-budds_bridge"]').text()).toContain('Not paired')
    // Expired MCP grant excluded -> rail shows "1 active session" (not 2)
    expect(wrapper.get('[data-testid="harness-rail-sub-remote_mcp"]').text()).toContain('1 active session')

    // 3. Clipboard failure in Bridge & Remote MCP panes never displays "Copied" and shows calm fallback feedback
    const writeTextReject = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))
    vi.stubGlobal('navigator', {
      ...window.navigator,
      clipboard: { writeText: writeTextReject },
    })

    await wrapper.get('[data-testid="harness-rail-lane-budds_bridge"]').trigger('click')
    await nextTick()
    const bridgeCopyBtn = wrapper.get('[data-testid="harness-bridge-copy-command"]')
    await bridgeCopyBtn.trigger('click')
    await flushPromises()
    expect(bridgeCopyBtn.text()).not.toContain('Copied')
    expect(wrapper.get('[data-testid="harness-bridge-copy-feedback"]').text()).toContain('Clipboard unavailable')

    await wrapper.get('[data-testid="harness-rail-lane-remote_mcp"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="harness-mcp-grant-m3g_active_mcp_00000002"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="harness-mcp-grant-m3g_expired_mcp_00000001"]').exists()).toBe(false)
    const mcpCopyBtn = wrapper.get('[data-testid="harness-remote-mcp-copy-url"]')
    await mcpCopyBtn.trigger('click')
    await flushPromises()
    expect(mcpCopyBtn.text()).not.toContain('Copied')
    expect(wrapper.get('[data-testid="harness-remote-mcp-copy-feedback"]').text()).toContain('Clipboard unavailable')

    // 4. Local credential patch superseded when newer server generation arrives revoked from another tab
    await wrapper.get('[data-testid="harness-rail-lane-byok_openrouter"]').trigger('click')
    await nextTick()
    fetchSpy.mockResolvedValueOnce({
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      credential: {
        keyId: 'byok_dk_cross_tab_00000001',
        provider: 'anthropic',
        maskedSuffix: '****7Z3Q',
        keyVersion: 1,
        credentialGeneration: 1,
        status: 'active',
        connectionSource: 'direct_api_key',
      },
      rotatedCount: 0,
      preferences: makePreferences({ activeLane: 'byok_openrouter', generation: 1 }),
    })

    await wrapper.get('[data-testid="harness-byok-key-input"]').setValue('sk-ant-cross-tab-supersede-key-7733')
    await wrapper.get('[data-testid="harness-direct-key-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="harness-byok-credential-byok_dk_cross_tab_00000001"]').exists()).toBe(true)

    // Simulate HTTP 500 on revoke: MUST NOT trigger Convex fallback mutation
    fetchSpy.mockRejectedValueOnce(Object.assign(new Error('Internal vault error'), { statusCode: 500 }))
    await wrapper.get('[data-testid="harness-revoke-credential-byok_dk_cross_tab_00000001"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="harness-revoke-confirm-btn"]').trigger('click')
    await flushPromises()
    expect(mutationHandlers.revokeByokCredential).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="harness-action-banner-headline"]').text()).toBe('Could not revoke credential')

    // Another tab revokes the credential -> reactive query delivers gen 2 status='revoked'
    byokVaultQueryData.value = {
      enabled: true,
      policyVersion: 'learn-v2.m3-harness.v1',
      preferences: makePreferences({ activeLane: 'web_open_weight', generation: 2 }),
      credentials: [
        makeCredential({
          keyId: 'byok_dk_cross_tab_00000001',
          maskedSuffix: '****7Z3Q',
          status: 'revoked',
          generation: 2,
          revokedAt: nowMs,
        }),
      ],
      hasActiveByokCredential: false,
      activeProviders: [],
    }
    await nextTick()
    await flushPromises()

    // Cached active patch superseded immediately: active list is empty, revoked summary shows scrubbed credential
    expect(wrapper.find('[data-testid="harness-byok-credential-byok_dk_cross_tab_00000001"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="harness-byok-credentials-empty"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="harness-revoked-credentials-summary"]').text()).toContain('••••7Z3Q')
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('passes static source audit: zero raw hex, zero 100vh/100dvh, zero style blocks, zero Void Lab, zero localStorage/sessionStorage persistence', () => {
    const files = listHarnessUiSourceFiles()
    expect(files.length).toBeGreaterThanOrEqual(8)

    // Pre-validation helper contract sanity check
    expect(validateDirectApiKeyInput('   ').ok).toBe(false)
    expect(validateDirectApiKeyInput('has space in key').ok).toBe(false)
    expect(validateDirectApiKeyInput('sk-ant-valid-key-1234').ok).toBe(true)

    for (const filePath of files) {
      const source = readFileSync(filePath, 'utf8')
      expect(source, `${filePath} must not contain raw hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u)
      expect(source, `${filePath} must not contain 100vh/100dvh/h-screen/min-h-screen viewport traps`).not.toMatch(/100d?vh|\bh-screen\b|\bmin-h-screen\b/iu)
      expect(source, `${filePath} must not contain <style> blocks`).not.toMatch(/<style(?=[\s>])/iu)
      expect(source, `${filePath} must not use raw amber/orange/violet/indigo Tailwind utilities`).not.toMatch(/(?:bg|text|border|ring)-(?:amber|orange|violet|indigo)-\d/u)
      expect(source, `${filePath} must not use Sparkles icons`).not.toMatch(/\b(?:Lucide)?(?:Wand)?Sparkles?(?:Icon)?\b/u)
      expect(source, `${filePath} must not persist credentials in localStorage/sessionStorage`).not.toMatch(/\b(?:localStorage|sessionStorage)\b/u)

      if (filePath.endsWith('HarnessByokPane.vue')) {
        expect(source, 'HarnessByokPane must not store plaintext BYOK key in reactive Vue ref').not.toMatch(/\bapiKeyDraft\b/u)
      }
      if (filePath.endsWith('useLearnM3HarnessSettings.ts')) {
        expect(source, 'useLearnM3HarnessSettings must not retain raw code:state strings as callback dedupe keys').not.toMatch(/cb:\$\{[^}]*\.code\}/u)
      }

      // Only the guard regex definition file itself mentions forbidden Void Lab patterns; no UI/copy may contain them
      if (!filePath.endsWith('learn-m3-harness-settings.ts')) {
        expect(source, `${filePath} must not mention Void Lab or sandbox.budds.app`).not.toMatch(/void\s+lab|sandbox\.budds\.app|tier\s*3\s+sandbox/iu)
      }
    }
  })
})
