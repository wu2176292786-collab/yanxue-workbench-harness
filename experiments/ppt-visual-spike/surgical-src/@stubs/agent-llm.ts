// spike 桩：按移植设计，LLM 层不移植——补丁由 agent 直接生成
export type LLMRuntimeConfig = any;
export async function callLLMJson(): Promise<never> {
  throw new Error("spike：LLM 层不移植，补丁必须由调用方直接提供");
}
export function resolveLLMConfig(): { enabled: boolean } {
  return { enabled: false };
}
