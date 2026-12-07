import * as Vue from 'vue'
import RichContent from '../../../../app/components/learn/RichContent.vue'
import {
  getLearnRichLibraryVersions,
  renderLearnMermaid,
  sanitizeLearnMermaidSvg,
  type LearnRichCitationSelectPayload,
  type LearnRichDeliveryReport,
} from '../../../../app/utils/render-learn-mermaid'

Object.assign(globalThis, {
  useRequestURL: () => new URL('https://budds-test.invalid'),
  useRuntimeConfig: () => ({ public: { siteUrl: 'https://budds-test.invalid' } }),
})

let app: Vue.App | undefined
let reactiveProps: Record<string, unknown> | undefined
let selectedCitations: Array<{
  surfaceId: string | null
  segmentIndex: number | null
  claimOrder: number
  displayNumber: number
  isButton: boolean
}> = []
let deliveryReports: LearnRichDeliveryReport[] = []

function unmount() {
  app?.unmount()
  app = undefined
  reactiveProps = undefined
  document.querySelector('#host')?.remove()
}

function mount(props: Record<string, unknown>, options: { widthPx?: number } = {}) {
  unmount()
  selectedCitations = []
  deliveryReports = []
  const host = document.createElement('main')
  host.id = 'host'
  if (options.widthPx) {
    host.style.width = `${options.widthPx}px`
  }
  document.body.append(host)
  reactiveProps = Vue.reactive({ ...props })
  app = Vue.createApp({
    render: () => Vue.h(RichContent, {
      ...(reactiveProps as Parameters<typeof Vue.h>[1]),
      onCitationSelect: (payload: LearnRichCitationSelectPayload) => {
        selectedCitations.push({
          surfaceId: payload.surfaceId,
          segmentIndex: payload.segmentIndex,
          claimOrder: payload.claimOrder,
          displayNumber: payload.displayNumber,
          isButton: payload.trigger instanceof HTMLButtonElement,
        })
      },
      onDeliveryChange: (report: LearnRichDeliveryReport) => {
        deliveryReports.push(report)
      },
    }),
  })
  app.mount(host)
}

function update(nextProps: Record<string, unknown>) {
  if (!reactiveProps) return
  Object.assign(reactiveProps, nextProps)
}

const api = {
  renderLearnMermaid,
  sanitizeLearnMermaidSvg,
  getLearnRichLibraryVersions,
  mount,
  update,
  unmount,
  getSelectedCitations: () => selectedCitations,
  getDeliveryReports: () => deliveryReports,
}

Object.assign(globalThis, { __learnRichTest: api })
export type LearnRichBrowserHarnessApi = typeof api
