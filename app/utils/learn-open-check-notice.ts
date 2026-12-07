import {
  LEARN_TODAY_FALLBACK_HREF,
  normalizeOpenCheckDestination,
  type OpenCheckDestination,
} from '#shared/learn-open-check-destination'
import type { TeachingReadFailure } from '~/composables/useTeachingQuery'

export type OpenCheckNoticeDensity = 'page' | 'embedded' | 'compact'
export type OpenCheckNoticeActionVariant = 'primary' | 'secondary' | 'link' | 'link-sm'

export type OpenCheckNoticeAction = {
  label: string
  href: string
  variant: OpenCheckNoticeActionVariant
  kind: 'check' | 'today'
}

export type OpenCheckNoticeModel = {
  state: 'test_open_destination' | 'test_open_fallback' | 'disclosure_unknown' | 'anonymous_unavailable'
  icon: 'pause' | 'alert'
  headline: string
  topicLabel: string | null
  body: string | null
  action: OpenCheckNoticeAction | null
  destination: OpenCheckDestination | null
}

export function resolveOpenCheckNoticeModel(options: {
  failure: Pick<TeachingReadFailure, 'reason' | 'checkDestination'>
  density: OpenCheckNoticeDensity
  anonymousShare?: boolean
}): OpenCheckNoticeModel {
  const { failure, density, anonymousShare = false } = options

  if (anonymousShare) {
    return {
      state: 'anonymous_unavailable',
      icon: 'alert',
      headline: 'This audio overview isn’t available right now',
      topicLabel: null,
      body: 'Please check back in a moment.',
      action: null,
      destination: null,
    }
  }

  if (failure.reason === 'test_open') {
    const destination = normalizeOpenCheckDestination(failure.checkDestination)
    if (destination) {
      if (density === 'embedded') {
        return {
          state: 'test_open_destination',
          icon: 'pause',
          headline: 'Paused while your check is open',
          topicLabel: null,
          body: destination.topicLabel
            ? `${destination.topicLabel} · Reopens once you submit.`
            : 'Reopens once you submit.',
          action: {
            label: 'Go to your check',
            href: destination.href,
            variant: 'link-sm',
            kind: 'check',
          },
          destination,
        }
      }
      if (density === 'compact') {
        return {
          state: 'test_open_destination',
          icon: 'pause',
          headline: 'Paused for your check',
          topicLabel: destination.topicLabel ?? null,
          body: null,
          action: {
            label: 'Go to your check',
            href: destination.href,
            variant: 'link-sm',
            kind: 'check',
          },
          destination,
        }
      }
      return {
        state: 'test_open_destination',
        icon: 'pause',
        headline: 'Paused while your check is open',
        topicLabel: destination.topicLabel ?? null,
        body: 'Finish the open check, then come back here.',
        action: {
          label: 'Go to your check',
          href: destination.href,
          variant: 'primary',
          kind: 'check',
        },
        destination,
      }
    }

    if (density === 'embedded') {
      return {
        state: 'test_open_fallback',
        icon: 'pause',
        headline: 'Paused while your check is open',
        topicLabel: null,
        body: 'Finish your check from Today, then come back.',
        action: {
          label: 'Open Today',
          href: LEARN_TODAY_FALLBACK_HREF,
          variant: 'link-sm',
          kind: 'today',
        },
        destination: null,
      }
    }
    if (density === 'compact') {
      return {
        state: 'test_open_fallback',
        icon: 'pause',
        headline: 'Paused for your check',
        topicLabel: null,
        body: 'Finish it from Today, then come back.',
        action: {
          label: 'Open Today',
          href: LEARN_TODAY_FALLBACK_HREF,
          variant: 'link-sm',
          kind: 'today',
        },
        destination: null,
      }
    }
    return {
      state: 'test_open_fallback',
      icon: 'pause',
      headline: 'Paused while your check is open',
      topicLabel: null,
      body: 'Finish your open check, then come back here. You can find active checks from Today.',
      action: {
        label: 'Open Today',
        href: LEARN_TODAY_FALLBACK_HREF,
        variant: 'secondary',
        kind: 'today',
      },
      destination: null,
    }
  }

  if (density === 'embedded') {
    return {
      state: 'disclosure_unknown',
      icon: 'alert',
      headline: 'Check status couldn’t be confirmed',
      topicLabel: null,
      body: 'Paused for now. Come back in a moment.',
      action: null,
      destination: null,
    }
  }
  if (density === 'compact') {
    return {
      state: 'disclosure_unknown',
      icon: 'alert',
      headline: 'Check status unconfirmed',
      topicLabel: null,
      body: 'Paused for now.',
      action: {
        label: 'Open Today',
        href: LEARN_TODAY_FALLBACK_HREF,
        variant: 'link-sm',
        kind: 'today',
      },
      destination: null,
    }
  }
  return {
    state: 'disclosure_unknown',
    icon: 'alert',
    headline: 'Can’t confirm your check status right now',
    topicLabel: null,
    body: 'This stays paused until Budds can confirm no check is open. Come back in a moment, or check Today.',
    action: {
      label: 'Open Today',
      href: LEARN_TODAY_FALLBACK_HREF,
      variant: 'link',
      kind: 'today',
    },
    destination: null,
  }
}
