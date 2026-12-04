/**
 * 预览服务库入口（`openprint-native-renderer/server`）。
 *
 * 宿主（BFF）可直接内嵌：createPreviewServer + signHeaders（或自行实现 HMAC）。
 */
export * from '../index'
export { createPreviewServer } from './http'
export type { PreviewServer, PreviewServerOptions, RenderChannelOptions } from './http'
export {
  AUTH_HEADER_NONCE,
  AUTH_HEADER_SIGNATURE,
  AUTH_HEADER_TIMESTAMP,
  RequestAuthenticator,
  assertSecret,
  bodyHashHex,
  computeSignature,
  signHeaders,
} from './auth'
export type { AuthFailureCode, AuthOptions, AuthResult } from './auth'
export {
  PreviewRequestError,
  PreviewService,
  previewCacheKey,
  stableStringify,
} from './preview-service'
export type {
  PreviewRenderInput,
  PreviewRenderOutput,
  PreviewRenderer,
  PreviewRequestErrorCode,
  PreviewServiceOptions,
  PreviewSubmission,
} from './preview-service'
export { TtlLruCache } from './cache'
