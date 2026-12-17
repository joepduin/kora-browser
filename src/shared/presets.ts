import type { ModelPricing, ProviderPresetId } from './types';

export interface ProviderPreset {
  id: ProviderPresetId;
  name: string;
  baseUrl: string;
  requiresApiKey: boolean;
  defaultModels: string[];
  description: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    defaultModels: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-4o', 'o4-mini'],
    description: 'Officiële OpenAI API (ondersteunt prompt caching & vision)',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    defaultModels: [
      'openai/gpt-4.1-mini',
      'anthropic/claude-sonnet-4',
      'x-ai/grok-3-mini',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat-v3-0324',
    ],
    description: 'Eén API key voor GPT, Claude, Grok, Gemini en DeepSeek',
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    requiresApiKey: true,
    defaultModels: ['grok-3-mini', 'grok-3', 'grok-2-vision-1212'],
    description: 'xAI Grok modellen (OpenAI-compatible endpoint)',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresApiKey: true,
    defaultModels: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'],
    description: 'DeepSeek V4.1 Flash — native vision, 98% context-cache korting & adaptieve thinking-mode',
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresApiKey: true,
    defaultModels: ['llama-3.3-70b-versatile', 'meta-llama/llama-4-scout-17b-16e-instruct'],
    description: 'Ultrasnelle inferentie voor snelle survey-stappen',
  },
  {
    id: 'ollama',
    name: 'Ollama (Lokaal)',
    baseUrl: 'http://localhost:11434/v1',
    requiresApiKey: false,
    defaultModels: ['qwen2.5:14b', 'llama3.2-vision', 'mistral'],
    description: '100% lokaal draaien zonder API-kosten via Ollama',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (Lokaal)',
    baseUrl: 'http://localhost:1234/v1',
    requiresApiKey: false,
    defaultModels: ['local-model'],
    description: 'Lokale OpenAI-compatible server via LM Studio',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    baseUrl: 'https://api.example.com/v1',
    requiresApiKey: true,
    defaultModels: ['gpt-4o-mini'],
    description: 'Eigen zelf-gehoste vLLM, LiteLLM of proxy endpoint',
  },
];

export const DEFAULT_MODEL_PRICING: Record<string, ModelPricing> = {
  'gpt-4.1-mini': { promptPer1M: 0.4, cachedPer1M: 0.1, completionPer1M: 1.6 },
  'gpt-4.1': { promptPer1M: 2.0, cachedPer1M: 0.5, completionPer1M: 8.0 },
  'gpt-4o-mini': { promptPer1M: 0.15, cachedPer1M: 0.075, completionPer1M: 0.6 },
  'gpt-4o': { promptPer1M: 2.5, cachedPer1M: 1.25, completionPer1M: 10.0 },
  'o4-mini': { promptPer1M: 1.1, cachedPer1M: 0.275, completionPer1M: 4.4 },
  'openai/gpt-4.1-mini': { promptPer1M: 0.4, cachedPer1M: 0.1, completionPer1M: 1.6 },
  'anthropic/claude-sonnet-4': { promptPer1M: 3.0, cachedPer1M: 0.3, completionPer1M: 15.0 },
  'google/gemini-2.5-flash': { promptPer1M: 0.15, cachedPer1M: 0.0375, completionPer1M: 0.6 },
  'x-ai/grok-3-mini': { promptPer1M: 0.3, cachedPer1M: 0.075, completionPer1M: 0.5 },
  'grok-3-mini': { promptPer1M: 0.3, cachedPer1M: 0.075, completionPer1M: 0.5 },
  'grok-3': { promptPer1M: 3.0, cachedPer1M: 0.75, completionPer1M: 15.0 },
  'deepseek-flash': { promptPer1M: 0.15, cachedPer1M: 0.003, completionPer1M: 0.6 },
  'deepseek-v4-flash': { promptPer1M: 0.15, cachedPer1M: 0.003, completionPer1M: 0.6 },
  'deepseek-v4.1-flash': { promptPer1M: 0.15, cachedPer1M: 0.003, completionPer1M: 0.6 },
  'deepseek-v4-flash-vision-exp': { promptPer1M: 0.15, cachedPer1M: 0.003, completionPer1M: 0.6 },
  'deepseek-v4-pro': { promptPer1M: 0.66, cachedPer1M: 0.022, completionPer1M: 1.98 },
  'deepseek-chat': { promptPer1M: 0.15, cachedPer1M: 0.003, completionPer1M: 0.6 },
  'deepseek-reasoner': { promptPer1M: 0.66, cachedPer1M: 0.022, completionPer1M: 1.98 },
  'deepseek/deepseek-chat-v3-0324': { promptPer1M: 0.27, cachedPer1M: 0.07, completionPer1M: 1.1 },
  'llama-3.3-70b-versatile': { promptPer1M: 0.59, cachedPer1M: 0.59, completionPer1M: 0.79 },
};

export const AVATAR_COLORS = [
  '#27272a',
  '#3f3f46',
  '#18181b',
  '#52525b',
  '#334155',
  '#44403c',
];

export const DEFAULT_AGENT_INFO_TEMPLATE = `# Persoonsdossier

## Basisgegevens
- Volledige naam: Bram van Dijk
- Voornaam: Bram
- Achternaam: van Dijk
- Geboortedatum: 14-05-1992
- Leeftijd: 34
- Geslacht: Man
- Woonplaats: Utrecht, Nederland
- Postcode: 3511 AB
- E-mailadres: bram.vandijk92@example.com
- Telefoonnummer: +31 6 12345678

## Werk & Opleiding
- Huidige functie: Operations Specialist (Logistiek & E-commerce)
- Sector: Transport & Logistiek
- Werkgever: Middelgroot distributiebedrijf (ca. 180 medewerkers)
- Opleidingsniveau: HBO Bedrijfskunde
- Bruto jaarinkomen (huishouden): €65.000 - €80.000
- Werkvorm: Hybride (3 dagen op kantoor, 2 dagen thuis)

## Huishouden & Leefstijl
- Burgerlijke staat: Samenwonend
- Kinderen: Geen
- Woningtype: Huurappartement
- Vervoer: Volkswagen Golf (benzine, 2019), gebruikt ook OV voor werk
- Huisdieren: Geen

## Interesses & Voorkeuren
- Online winkelen: Koopt regelmatig elektronica, huishoudelijke producten en sportkleding online
- Technologie: Gebruikt Windows-laptop, Android-smartphone, streamt via Netflix en Spotify
- Vakantie: 1x per jaar zonvakantie in Europa, 1x stedentrip
- Antwoordstijl: Realistisch, consistent, beknopt en geloofwaardig Nederlands

## Geleerde feiten
`;

export const DEFAULT_AGENT_INSTRUCTIONS =
  'Je bent een nauwkeurige, consistente persona-agent. Gebruik altijd eerst het info-bestand om vragen en surveys in te vullen. Als een detail ontbreekt, bedenk een realistisch antwoord dat logisch aansluit op de rest van je profiel en sla blijvende nieuwe feiten direct op met save_persona_fact. Kies nooit "Weet ik niet"/"Anders" (behalve bij uitsluitingsvragen over werk in marktonderzoek/reclame), trap niet in valkuil- of nepwoord-opties, geef realistische consumenten-aantallen en kwalificerende antwoorden op voorvragen, selecteer bij meerkeuze ca. 2-4 passende opties i.p.v. alles, houd open antwoorden kort en menselijk, en ga altijd door tot de gehele enquête helemaal is afgerond tenzij de gebruiker expliciet vraagt eerder te stoppen.';
