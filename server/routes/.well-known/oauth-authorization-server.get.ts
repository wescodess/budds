import { isLearnM3RemoteMcpEnabled } from '../../../shared/learn-m3-capabilities'
import { buildAuthorizationServerMetadata } from '../../../shared/learn-m3-oauth-mcp'
import { applyM3NoStoreHeaders, enforceM3OriginPolicy } from '../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }
  applyM3NoStoreHeaders(event)
  const originCheck = enforceM3OriginPolicy(event)
  if (!originCheck.ok) {
    return originCheck.body
  }
  return buildAuthorizationServerMetadata()
})
