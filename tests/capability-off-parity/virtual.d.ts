declare module '#parity-nitro-app' {
  export const nitroApp: {
    localFetch: (path: string, init: RequestInit & { context: { waitUntil: (work: Promise<unknown>) => void } }) => Promise<Response>
  }
}
declare module '#parity-nitro-registry' {
  const registrations: import('./nitro-config').NitroRegistration[]
  export const autoImports: import('./nitro-config').NitroAutoImport[] | null
  export const runtime: string | null
  export default registrations
}
