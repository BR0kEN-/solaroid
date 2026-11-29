function requiredVar(name: string): string
function requiredVar(name: string, list: true): readonly string[]
function requiredVar(name: string, list = false): string | readonly string[] {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`${name} is not configured`)
  return list ? value.split(',').map((domain) => domain.trim().toLowerCase()) : value
}

const SUPABASE_URL = requiredVar('SUPABASE_URL')
const { default: SUPABASE_SERVICE_ROLE_KEY } = JSON.parse(requiredVar('SUPABASE_SECRET_KEYS'))
const EMAIL_INGEST_TOKEN = requiredVar('EMAIL_INGEST_TOKEN')
const EMAIL_ALLOWED_SENDER_DOMAINS = requiredVar('EMAIL_ALLOWED_SENDER_DOMAINS', true)
const EMAIL_ALLOWED_SENDER_ADDRESSES = requiredVar('EMAIL_ALLOWED_SENDER_ADDRESSES', true)
const OPENAI_API_KEY = requiredVar('OPENAI_API_KEY')
const OPENAI_MODEL = Deno.env.get('OPENAI_MODEL') || 'gpt-5.6-terra'
const API_URL = requiredVar('API_URL')
const API_HEADERS = {
  'CF-Access-Client-Id': requiredVar('CF_ACCESS_CLIENT_ID'),
  'CF-Access-Client-Secret': requiredVar('CF_ACCESS_CLIENT_SECRET'),
} as const
const DAM_API_HEADERS = {
  ...API_HEADERS,
  'Authorization': `Basic ${btoa(`${requiredVar('DAM_API_USER')}:${requiredVar('DAM_API_PASS')}`)}`,
} as const
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
} as const
const UPLOAD_MAX_SIZE = 20_971_520 as const
const EMAIL_INGEST_MAX_SIZE = 26_214_400 as const
const UPLOAD_TYPES = [
  'green-tariff-receipt',
] as const

export {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  EMAIL_INGEST_TOKEN,
  EMAIL_ALLOWED_SENDER_DOMAINS,
  EMAIL_ALLOWED_SENDER_ADDRESSES,
  OPENAI_API_KEY,
  OPENAI_MODEL,
  API_URL,
  API_HEADERS,
  DAM_API_HEADERS,
  CORS_HEADERS,
  UPLOAD_MAX_SIZE,
  EMAIL_INGEST_MAX_SIZE,
  UPLOAD_TYPES,
}
