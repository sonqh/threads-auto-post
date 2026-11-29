import axios from "axios";

export interface SuggestionInput {
  brief: string;
  language: string;
}

export type SuggestionProvider = (
  input: SuggestionInput,
  signal: AbortSignal,
) => Promise<unknown>;

export class ContentSuggestionError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// REQ-DRAFT-001
export class ContentSuggestionService {
  constructor(
    private readonly provider?: SuggestionProvider,
    private readonly timeoutMs = 15_000,
  ) {}

  async generate({ brief, language }: Partial<SuggestionInput>) {
    if (typeof brief !== "string" || brief.trim().length < 10 || brief.length > 2_000) {
      throw new ContentSuggestionError(400, "Enter a brief between 10 and 2,000 characters.");
    }
    let locale: Intl.Locale;
    try {
      if (typeof language !== "string" || language.length > 40) throw new RangeError();
      locale = new Intl.Locale(language.trim());
    } catch {
      throw new ContentSuggestionError(400, "Choose a valid language.");
    }
    if (!this.provider) {
      throw new ContentSuggestionError(503, "Content generation is unavailable. Ask your administrator to configure a provider.");
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ContentSuggestionError(504, "Content generation timed out. Try again."));
        controller.abort();
      }, this.timeoutMs);
    });
    let generated: unknown;
    try {
      generated = await Promise.race([
        this.provider({ brief: brief.trim(), language: locale.baseName }, controller.signal),
        timeout,
      ]);
    } catch (error) {
      if (error instanceof ContentSuggestionError) throw error;
      throw new ContentSuggestionError(502, "The content provider could not generate a suggestion. Try again.");
    } finally {
      clearTimeout(timer);
    }
    if (typeof generated !== "string" || !generated.trim() || generated.trim().length > 500) {
      throw new ContentSuggestionError(502, "The provider returned an invalid suggestion. Try again.");
    }
    return { text: generated.trim() };
  }
}

export function configuredSuggestionProvider(
  env: NodeJS.ProcessEnv = process.env,
): SuggestionProvider | undefined {
  const endpoint = env.CONTENT_LLM_URL?.trim();
  const model = env.CONTENT_LLM_MODEL?.trim();
  if (!endpoint || !model) return undefined;
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return undefined;
  }
  const key = env.CONTENT_LLM_API_KEY?.trim();

  return async (input, signal) => {
    const response = await axios.post<{
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
    }>(url.href, {
      model,
      max_completion_tokens: 512,
      messages: [
        {
          role: "system",
          content: "Draft one Threads post in the requested language. Return only publishable plain text, up to 500 characters.",
        },
        { role: "user", content: JSON.stringify(input) },
      ],
    }, {
      signal,
      maxContentLength: 65_536,
      maxRedirects: 0,
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    });
    const choice = response.data?.choices?.[0];
    return choice?.finish_reason === "stop" ? choice.message?.content : undefined;
  };
}
