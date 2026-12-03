import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CreateVoidDialog from '~/components/voids/CreateVoidDialog.vue'

describe('CreateVoidDialog — Learn (course) type', () => {
  const baseProps = {
    open: true,
    folderName: 'Biology 101',
  }

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('names the course type option Learn', async () => {
    const w = await mountSuspended(CreateVoidDialog, { props: baseProps, attachTo: document.body })
    const option = document.body.querySelector<HTMLButtonElement>('[data-testid="void-type-course"]')
    expect(option?.querySelector('p')?.textContent?.trim()).toBe('Learn')
    const html = document.body.innerHTML
    expect(html).toContain('Structured learning from your knowledge')
    w.unmount()
  })

  it('emits create with type course when selected and submitted', async () => {
    const w = await mountSuspended(CreateVoidDialog, { props: baseProps, attachTo: document.body })

    const courseBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="void-type-course"]')
    expect(courseBtn).not.toBeNull()
    courseBtn?.click()
    await w.vm.$nextTick()

    const submit = document.body.querySelector<HTMLButtonElement>('[data-testid="create-void-submit"]')
    expect(submit?.disabled).toBe(false)
    expect(submit?.textContent).toContain('Create Void')

    submit?.click()
    await w.vm.$nextTick()

    expect(w.emitted('create')).toBeTruthy()
    expect(w.emitted('create')?.[0]).toEqual([{ type: 'course', name: undefined }])
    w.unmount()
  })
})
