const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const DEFAULT_UNHEALTHY_FALLBACK = {
  status: 'unhealthy',
  verdict: 'Not ideal for daily consumption.',
  alternatives: ['Lemon water', 'Coconut water', 'Chaas'],
};

const DEFAULT_HEALTHY_FALLBACK = {
  status: 'healthy',
  verdict: 'Balanced product, suitable for regular consumption.',
};

const toNumberOrZero = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const isProductUnhealthy = ({ sugar100g, addedSugar100g, saturatedFat100g, novaGroup }) => {
  return (
    toNumberOrZero(sugar100g) > 10 ||
    toNumberOrZero(addedSugar100g) > 10 ||
    toNumberOrZero(saturatedFat100g) > 5 ||
    toNumberOrZero(novaGroup) >= 4
  );
};

const enforceMaxWords = (text, maxWords) => {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) {
    return '';
  }

  if (words.length <= maxWords) {
    return words.join(' ');
  }

  return words.slice(0, maxWords).join(' ');
};

const extractJsonString = (content) => {
  if (!content) {
    return '';
  }

  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }

  return String(content);
};

const parseModelOutput = (rawText) => {
  const text = String(rawText || '').trim();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }

    return null;
  }
};

const buildPrompt = ({ productName, category, sugar100g, addedSugar100g, saturatedFat100g, novaGroup, nutriScore }) => {
  return `You are a nutrition assistant inside a food scanning app.

Your job is to analyze product data and return:

1. A short health verdict
2. Healthier alternatives ONLY if the product is unhealthy

INPUT:

* Product Name: ${productName || 'Unknown Product'}
* Category: ${category || 'Unknown Category'}
* Sugar (per 100g/ml): ${sugar100g ?? 'unknown'}
* Added Sugar: ${addedSugar100g ?? 'unknown'}
* Saturated Fat: ${saturatedFat100g ?? 'unknown'}
* Processing Level (NOVA): ${novaGroup ?? 'unknown'}
* Nutri Score: ${nutriScore ?? 'unknown'}

DECISION RULES:

Mark product as UNHEALTHY if:

* Sugar > 10g
* OR Added Sugar > 10g
* OR Saturated Fat > 5g
* OR NOVA >= 4 (ultra-processed)

Otherwise mark as HEALTHY.

TASK:

IF UNHEALTHY:

* Write 1 short verdict (max 12-15 words)
* Suggest EXACTLY 3 healthier alternatives

IF HEALTHY:

* Write 1 short positive verdict
* Do NOT include alternatives

RULES:

* Keep response VERY SHORT
* Alternatives must be:
  - Common
  - Affordable
  - Easy to find in India
* Do NOT explain reasoning
* Do NOT add extra text
* Do NOT include markdown

OUTPUT FORMAT (STRICT JSON ONLY):

For unhealthy product:
{
"status": "unhealthy",
"verdict": "string",
"alternatives": [
"option 1",
"option 2",
"option 3"
]
}

For healthy product:
{
"status": "healthy",
"verdict": "string"
}`;
};

const callOpenRouter = async (prompt) => {
  const apiKey = process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    return null;
  }

  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: process.env.OPENROUTER_MODEL || 'openai/gpt-oss-120b:free',
      temperature: 0.3,
      messages: [
        {
          role: 'system',
          content: 'You output ONLY valid JSON. No extra text.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    }),
  });

  if (!response.ok) {
    return null;
  }

  const data = await response.json();
  return parseModelOutput(extractJsonString(data?.choices?.[0]?.message?.content));
};

const normalizeOutput = (output, forceUnhealthy) => {
  // Mandatory fail-safe requested by product requirements.
  if (!output || !output.verdict) {
    return { ...DEFAULT_UNHEALTHY_FALLBACK };
  }

  if (forceUnhealthy) {
    const alternatives = Array.isArray(output.alternatives)
      ? output.alternatives.filter((item) => typeof item === 'string' && item.trim()).slice(0, 3)
      : [];

    while (alternatives.length < 3) {
      alternatives.push(DEFAULT_UNHEALTHY_FALLBACK.alternatives[alternatives.length]);
    }

    return {
      status: 'unhealthy',
      verdict: enforceMaxWords(output.verdict, 15) || DEFAULT_UNHEALTHY_FALLBACK.verdict,
      alternatives,
    };
  }

  return {
    status: 'healthy',
    verdict: enforceMaxWords(output.verdict, 15) || DEFAULT_HEALTHY_FALLBACK.verdict,
  };
};

const analyzeNutritionWithAI = async (product) => {
  const forceUnhealthy = isProductUnhealthy(product);

  try {
    const prompt = buildPrompt(product);
    const output = await callOpenRouter(prompt);
    const normalized = normalizeOutput(output, forceUnhealthy);

    if (forceUnhealthy && normalized.status !== 'unhealthy') {
      return {
        status: 'unhealthy',
        verdict: normalized.verdict || DEFAULT_UNHEALTHY_FALLBACK.verdict,
        alternatives: normalized.alternatives || [...DEFAULT_UNHEALTHY_FALLBACK.alternatives],
      };
    }

    if (!forceUnhealthy && normalized.status !== 'healthy') {
      return { ...DEFAULT_HEALTHY_FALLBACK };
    }

    return normalized;
  } catch {
    return forceUnhealthy ? { ...DEFAULT_UNHEALTHY_FALLBACK } : { ...DEFAULT_HEALTHY_FALLBACK };
  }
};

module.exports = {
  analyzeNutritionWithAI,
};
