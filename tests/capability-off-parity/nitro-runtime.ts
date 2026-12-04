import { currentTrace, enter } from './convex-test-adapter'

export function markNitroHandler(id: string, handler: (event: unknown) => unknown) {
  if (typeof handler !== 'function') throw new Error(`Nitro registration has no callable handler: ${id}`)
  return async (event: unknown) => {
    enter(id)
    try {
      return await handler(event)
    } catch (error) {
      if (error instanceof ReferenceError || error instanceof SyntaxError) currentTrace()?.unsupported.push(`${id}: ${error.message}`)
      throw error
    }
  }
}

export function unsupportedRenderer(): never {
  currentTrace()?.unsupported.push('Nuxt page rendering requires a compiled client and server application')
  throw new Error('Nuxt page rendering is outside the server parity harness')
}
