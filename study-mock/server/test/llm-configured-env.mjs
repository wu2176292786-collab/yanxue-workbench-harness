/**
 * Opt-in test bootstrap for suites that stub the text-LLM HTTP transport.
 * Import before suite-env.mjs/config.ts. The key is fake; tests must stub fetch.
 */
process.env.ENHANCE_API_KEY ||= 'test-text-llm-key';
process.env.ENHANCE_BASE_URL ||= 'http://127.0.0.1:9';
