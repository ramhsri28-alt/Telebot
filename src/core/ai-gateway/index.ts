/**
 * `core/ai-gateway` public surface.
 *
 * Feature code imports the `AiGateway` type and (in production) the factory; it
 * never imports a provider module, reads `AI_API_KEY`, or branches on whether AI
 * is available.
 */

export {
  AI_ERROR_CODES,
  type AiErrorCode,
  type AiFallback,
  type AiFallbackReason,
  type AiGateway,
  type AiGenerateRequest,
  type AiGeneration,
  type AiProvider,
  type AiProviderFailure,
  type AiProviderRequest,
  type AiProviderResult,
  type AiProviderSuccess,
  type AiSuccess,
} from "./types";

export {
  createAiGateway,
  createAiGatewayFromConfig,
  extractJsonText,
  type AiGatewayFromEnvOptions,
  type AiGatewayOptions,
} from "./gateway";

export {
  createOpenAiCompatibleProvider,
  type FetchLike,
  type OpenAiCompatibleOptions,
} from "./providers/openai-compatible";
