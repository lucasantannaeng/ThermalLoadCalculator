export type AiProvider = 'openai' | 'anthropic' | 'gemini' | 'groq' | 'openrouter';

export interface AiProviderConfig {
  provider: AiProvider;
  apiKey: string;
  model: string;
  active: boolean;
  baseUrl?: string;
  customModel?: string;
}

interface StoredAiProviderMetadata {
  provider: AiProvider;
  model: string;
  active: boolean;
  baseUrl?: string;
  customModel?: string;
}

interface ElectronSecretsBridge {
  aiSecretsStatus?: () => Promise<{ available: boolean; providers: AiProvider[] }>;
  aiSecretsGet?: (provider: AiProvider) => Promise<string | null>;
  aiSecretsSet?: (provider: AiProvider, apiKey: string) => Promise<{ success: boolean }>;
  aiSecretsDelete?: (provider: AiProvider) => Promise<{ success: boolean }>;
}

const ALL_PROVIDERS: AiProvider[] = ['openai', 'anthropic', 'gemini', 'groq', 'openrouter'];

export const PROVIDER_DISPLAY_NAMES: Record<AiProvider, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
  gemini: 'Google Gemini',
  groq: 'Groq Cloud',
  openrouter: 'OpenRouter'
};

export const DEFAULT_PROVIDER_MODELS: Record<AiProvider, string[]> = {
  openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-3.5-turbo', 'o3-mini'],
  anthropic: ['claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022', 'claude-3-haiku-20240307'],
  gemini: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
  openrouter: [
    'anthropic/claude-3.5-sonnet',
    'openai/gpt-4o',
    'meta-llama/llama-3.3-70b-instruct',
    'google/gemini-2.0-flash-001'
  ]
};

export const DEFAULT_BASE_URLS: Record<AiProvider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions'
};

const STORAGE_KEY_CONFIGS = 'hvac_ai_provider_configs';
const STORAGE_KEY_ACTIVE = 'hvac_ai_active_provider';

// Strictly in-memory store for API keys on web (and hydrated cache on Electron)
const inMemoryApiKeys: Partial<Record<AiProvider, string>> = {};
// Non-secret metadata fallback when localStorage is unavailable (e.g., node test environment)
const inMemoryConfigs: Partial<Record<AiProvider, StoredAiProviderMetadata>> = {};
let inMemoryActiveProvider: AiProvider | null = null;

function isLocalStorageAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function getElectronSecretsBridge(): ElectronSecretsBridge | null {
  try {
    if (typeof window !== 'undefined' && (window as any).electronAPI) {
      return (window as any).electronAPI as ElectronSecretsBridge;
    }
  } catch {
    // Ignore access errors in restricted contexts
  }
  return null;
}

/**
 * Validates that a custom baseUrl uses https:// or local http://localhost / http://127.0.0.1.
 */
export function validateBaseUrl(baseUrl?: string): string | undefined {
  if (baseUrl === undefined) return undefined;
  const trimmed = baseUrl.trim();
  if (!trimmed) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL base inválida: informe uma URL válida (https:// ou http://localhost / http://127.0.0.1).');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URL base inválida: credenciais embutidas na URL não são permitidas.');
  }

  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

  if (!isHttps && !isLocalHttp) {
    throw new Error('URL base inválida: apenas https:// ou http://localhost / http://127.0.0.1 são permitidos.');
  }

  return trimmed.replace(/\/+$/, '');
}

function toStoredMetadata(
  raw: Record<string, any>,
  provider: AiProvider
): StoredAiProviderMetadata {
  let safeBaseUrl: string | undefined;
  if (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) {
    try {
      safeBaseUrl = validateBaseUrl(raw.baseUrl);
    } catch {
      safeBaseUrl = undefined;
    }
  }

  const metadata: StoredAiProviderMetadata = {
    provider,
    model:
      typeof raw.model === 'string' && raw.model.trim()
        ? raw.model.trim()
        : DEFAULT_PROVIDER_MODELS[provider][0],
    active: Boolean(raw.active)
  };

  if (safeBaseUrl) {
    metadata.baseUrl = safeBaseUrl;
  }
  if (typeof raw.customModel === 'string' && raw.customModel.trim()) {
    metadata.customModel = raw.customModel.trim();
  }

  return metadata;
}

function readStoredMetadataMap(): Partial<Record<AiProvider, StoredAiProviderMetadata>> {
  const metadataMap: Partial<Record<AiProvider, StoredAiProviderMetadata>> = {};

  if (isLocalStorageAvailable()) {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY_CONFIGS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          let hadLegacySecret = false;
          const parsedKeys = Object.keys(parsed);

          for (const provider of ALL_PROVIDERS) {
            if (parsedKeys.includes(provider) && parsed[provider] && typeof parsed[provider] === 'object') {
              const entry = parsed[provider] as Record<string, any>;
              if (Object.keys(entry).includes('apiKey')) {
                hadLegacySecret = true;
              }
              metadataMap[provider] = toStoredMetadata(entry, provider);
            }
          }

          if (hadLegacySecret) {
            window.localStorage.setItem(STORAGE_KEY_CONFIGS, JSON.stringify(metadataMap));
          }
        }
      }
    } catch (e) {
      console.error('Erro ao ler configurações de API do localStorage:', e);
    }
  } else {
    for (const provider of ALL_PROVIDERS) {
      const entry = inMemoryConfigs[provider];
      if (entry) {
        metadataMap[provider] = toStoredMetadata(entry, provider);
      }
    }
  }

  return metadataMap;
}

function writeStoredMetadataMap(
  metadataMap: Partial<Record<AiProvider, StoredAiProviderMetadata>>
): void {
  const sanitizedMap: Partial<Record<AiProvider, StoredAiProviderMetadata>> = {};
  for (const provider of ALL_PROVIDERS) {
    const entry = metadataMap[provider];
    if (entry) {
      sanitizedMap[provider] = toStoredMetadata(entry, provider);
    }
  }

  if (isLocalStorageAvailable()) {
    try {
      window.localStorage.setItem(STORAGE_KEY_CONFIGS, JSON.stringify(sanitizedMap));
    } catch (e) {
      console.error('Erro ao salvar configuração de API no localStorage:', e);
    }
  } else {
    for (const provider of ALL_PROVIDERS) {
      if (sanitizedMap[provider]) {
        inMemoryConfigs[provider] = sanitizedMap[provider];
      } else {
        delete inMemoryConfigs[provider];
      }
    }
  }
}

/**
 * Carrega as chaves de API armazenadas de forma criptografada via Electron safeStorage para a memória.
 */
export async function hydrateSecretsFromElectron(): Promise<Partial<Record<AiProvider, string>>> {
  const bridge = getElectronSecretsBridge();
  if (!bridge?.aiSecretsStatus || !bridge?.aiSecretsGet) {
    return {};
  }

  const hydrated: Partial<Record<AiProvider, string>> = {};
  try {
    const status = await bridge.aiSecretsStatus();
    if (!status?.available) {
      return {};
    }

    const providersToFetch = Array.isArray(status.providers) && status.providers.length > 0
      ? status.providers
      : ALL_PROVIDERS;

    for (const provider of providersToFetch) {
      if (!ALL_PROVIDERS.includes(provider)) continue;
      const secret = await bridge.aiSecretsGet(provider);
      if (typeof secret === 'string' && secret.trim().length > 0) {
        inMemoryApiKeys[provider] = secret.trim();
        hydrated[provider] = secret.trim();
      }
    }
  } catch (e) {
    console.error('Erro ao hidratar chaves de API do Electron safeStorage:', e);
  }

  return hydrated;
}

/**
 * Obtém todas as configurações de provedores AI armazenadas (metadados + chave em memória/safeStorage).
 */
export function getProviderConfigs(): Record<AiProvider, AiProviderConfig | null> {
  const result: Record<AiProvider, AiProviderConfig | null> = {
    openai: null,
    anthropic: null,
    gemini: null,
    groq: null,
    openrouter: null
  };

  const metadataMap = readStoredMetadataMap();
  for (const provider of ALL_PROVIDERS) {
    const meta = metadataMap[provider];
    if (meta) {
      result[provider] = {
        ...meta,
        apiKey: inMemoryApiKeys[provider] || ''
      };
    }
  }

  return result;
}

/**
 * Obtém a configuração de um provedor específico.
 */
export function getProviderConfig(provider: AiProvider): AiProviderConfig | null {
  const configs = getProviderConfigs();
  return configs[provider] || null;
}

/**
 * Salva metadados não secretos no localStorage e mantém a apiKey estritamente em memória / Electron safeStorage.
 */
export function saveProviderConfig(config: AiProviderConfig): void {
  const validatedBaseUrl = validateBaseUrl(config.baseUrl);
  const metadataMap = readStoredMetadataMap();

  const cleanApiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  if (cleanApiKey) {
    inMemoryApiKeys[config.provider] = cleanApiKey;
  } else {
    delete inMemoryApiKeys[config.provider];
  }

  const bridge = getElectronSecretsBridge();
  if (bridge) {
    if (cleanApiKey && bridge.aiSecretsSet) {
      void bridge.aiSecretsSet(config.provider, cleanApiKey).catch((e) => {
        console.error('Erro ao sincronizar chave de API no Electron safeStorage:', e);
      });
    } else if (!cleanApiKey && bridge.aiSecretsDelete) {
      void bridge.aiSecretsDelete(config.provider).catch((e) => {
        console.error('Erro ao remover chave de API do Electron safeStorage:', e);
      });
    }
  }

  metadataMap[config.provider] = {
    provider: config.provider,
    model: config.model || DEFAULT_PROVIDER_MODELS[config.provider][0],
    active: Boolean(config.active),
    ...(validatedBaseUrl ? { baseUrl: validatedBaseUrl } : {}),
    ...(config.customModel?.trim() ? { customModel: config.customModel.trim() } : {})
  };

  writeStoredMetadataMap(metadataMap);

  if (config.active) {
    setActiveProvider(config.provider);
  }
}

/**
 * Remove a chave/configuração de um provedor.
 */
export function removeProviderConfig(provider: AiProvider): void {
  delete inMemoryApiKeys[provider];

  const bridge = getElectronSecretsBridge();
  if (bridge?.aiSecretsDelete) {
    void bridge.aiSecretsDelete(provider).catch((e) => {
      console.error('Erro ao remover chave de API do Electron safeStorage:', e);
    });
  }

  const metadataMap = readStoredMetadataMap();
  delete metadataMap[provider];
  writeStoredMetadataMap(metadataMap);

  const active = getActiveProvider();
  if (active?.provider === provider) {
    if (isLocalStorageAvailable()) {
      window.localStorage.removeItem(STORAGE_KEY_ACTIVE);
    } else {
      inMemoryActiveProvider = null;
    }
  }
}

/**
 * Define qual provedor está atualmente ativo para requisições de IA.
 */
export function setActiveProvider(provider: AiProvider): void {
  const metadataMap = readStoredMetadataMap();

  for (const key of ALL_PROVIDERS) {
    if (metadataMap[key]) {
      metadataMap[key]!.active = key === provider;
    }
  }

  writeStoredMetadataMap(metadataMap);

  if (isLocalStorageAvailable()) {
    try {
      window.localStorage.setItem(STORAGE_KEY_ACTIVE, provider);
    } catch (e) {
      console.error('Erro ao definir provedor ativo no localStorage:', e);
    }
  } else {
    inMemoryActiveProvider = provider;
  }
}

/**
 * Obtém a configuração do provedor atualmente ativo.
 */
export function getActiveProvider(): AiProviderConfig | null {
  let activeProviderName: AiProvider | null = null;

  if (isLocalStorageAvailable()) {
    activeProviderName = (window.localStorage.getItem(STORAGE_KEY_ACTIVE) as AiProvider) || null;
  } else {
    activeProviderName = inMemoryActiveProvider;
  }

  if (!activeProviderName) {
    const configs = getProviderConfigs();
    const activeEntry = Object.values(configs).find((c) => c && c.active);
    return activeEntry || null;
  }

  return getProviderConfig(activeProviderName);
}

/**
 * Testa a conexão e autenticação da chave API com o provedor escolhido.
 */
export async function testConnection(
  provider: AiProvider,
  apiKey: string,
  model: string,
  baseUrl?: string
): Promise<{ success: boolean; message: string; latencyMs?: number }> {
  if (!apiKey || apiKey.trim() === '') {
    return { success: false, message: 'Chave de API não informada.' };
  }

  let validatedBaseUrl: string | undefined;
  try {
    validatedBaseUrl = validateBaseUrl(baseUrl);
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'URL base inválida.'
    };
  }

  const startTime = Date.now();
  const effectiveModel = model || DEFAULT_PROVIDER_MODELS[provider][0];

  try {
    let response: Response;

    if (provider === 'openai' || provider === 'groq' || provider === 'openrouter') {
      const endpoint = validatedBaseUrl || DEFAULT_BASE_URLS[provider];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`
      };

      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = 'https://thermal-load-calculator.app';
        headers['X-Title'] = 'HVAC Thermal Load Calculator';
      }

      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: effectiveModel,
          messages: [{ role: 'user', content: 'Ping test. Responda APENAS com OK.' }],
          max_tokens: 5,
          temperature: 0.1
        })
      });
    } else if (provider === 'anthropic') {
      const endpoint = validatedBaseUrl || DEFAULT_BASE_URLS.anthropic;
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'dangerously-allow-browser': 'true'
        },
        body: JSON.stringify({
          model: effectiveModel,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Ping test. Responda APENAS com OK.' }]
        })
      });
    } else if (provider === 'gemini') {
      const baseEndpoint = validatedBaseUrl || DEFAULT_BASE_URLS.gemini;
      const url = `${baseEndpoint}/${effectiveModel}:generateContent`;
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey.trim()
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: 'Ping test. Responda APENAS com OK.' }]
            }
          ],
          generationConfig: effectiveModel.startsWith('gemini-4')
            ? { thinkingConfig: { thinkingLevel: 'MEDIUM' } }
            : { maxOutputTokens: 5 }
        })
      });
    } else {
      return { success: false, message: 'Provedor desconhecido.' };
    }

    const latencyMs = Date.now() - startTime;

    if (response.ok) {
      return {
        success: true,
        message: `Conexão bem-sucedida com ${PROVIDER_DISPLAY_NAMES[provider]}! (${latencyMs}ms)`,
        latencyMs
      };
    } else {
      const errorText = await response.text().catch(() => '');
      let detail = `Status HTTP ${response.status}`;
      try {
        const jsonErr = JSON.parse(errorText);
        if (jsonErr.error?.message) detail += `: ${jsonErr.error.message}`;
        else if (jsonErr.message) detail += `: ${jsonErr.message}`;
      } catch {
        if (errorText) detail += `: ${errorText.substring(0, 100)}`;
      }
      return { success: false, message: `Falha na autenticação. ${detail}` };
    }
  } catch (err: any) {
    return {
      success: false,
      message: `Erro ao conectar com ${PROVIDER_DISPLAY_NAMES[provider]}: ${err.message || 'Erro de rede ou CORS'}`
    };
  }
}

/**
 * Executa a geração de conclusão (prompt) via LLM para o provedor ativo ou especificado.
 */
export async function generateCompletion(
  prompt: string,
  systemPrompt?: string,
  configOverride?: AiProviderConfig
): Promise<string> {
  const config = configOverride || getActiveProvider();

  if (!config || !config.apiKey) {
    throw new Error('Nenhum provedor de IA configurado ou chave API ausente.');
  }

  const { provider, apiKey, model, baseUrl, customModel } = config;
  const validatedBaseUrl = validateBaseUrl(baseUrl);
  const effectiveModel = customModel || model || DEFAULT_PROVIDER_MODELS[provider][0];

  if (provider === 'openai' || provider === 'groq' || provider === 'openrouter') {
    const endpoint = validatedBaseUrl || DEFAULT_BASE_URLS[provider];
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`
    };

    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://thermal-load-calculator.app';
      headers['X-Title'] = 'HVAC Thermal Load Calculator';
    }

    const messages: Array<{ role: string; content: string }> = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: effectiveModel,
        messages,
        temperature: 0.2
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Erro na API (${provider}): HTTP ${response.status} - ${errText}`);
    }

    const data = await response.json();
    return data.choices?.[0]?.message?.content || '';
  }

  if (provider === 'anthropic') {
    const endpoint = validatedBaseUrl || DEFAULT_BASE_URLS.anthropic;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'dangerously-allow-browser': 'true'
      },
      body: JSON.stringify({
        model: effectiveModel,
        max_tokens: 2048,
        system: systemPrompt || undefined,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Erro na API (Anthropic): HTTP ${response.status} - ${errText}`);
    }

    const data = await response.json();
    return data.content?.[0]?.text || '';
  }

  if (provider === 'gemini') {
    const baseEndpoint = validatedBaseUrl || DEFAULT_BASE_URLS.gemini;
    const url = `${baseEndpoint}/${effectiveModel}:generateContent`;
    const fullText = systemPrompt ? `${systemPrompt}\n\nUser Input: ${prompt}` : prompt;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim()
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: fullText }]
          }
        ],
        generationConfig: effectiveModel.startsWith('gemini-4')
          ? { thinkingConfig: { thinkingLevel: 'MEDIUM' } }
          : { temperature: 0.2 }
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Erro na API (Gemini): HTTP ${response.status} - ${errText}`);
    }

    const data = await response.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  throw new Error(`Provedor de IA desconhecido: ${provider}`);
}
