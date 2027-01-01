import { parseProviderRetryAfterMs } from "./provider-cooldown.js";
export type QuotaMetric = "requests" | "tokens" | "credits";
type QuotaSpec = { metric: QuotaMetric; limit: string; remaining: string; reset?: string };
const HEADER_SPECS: Record<string, QuotaSpec[]> = {
  groq: [
    {metric:"requests",limit:"x-ratelimit-limit-requests",remaining:"x-ratelimit-remaining-requests",reset:"x-ratelimit-reset-requests"},
    {metric:"tokens",limit:"x-ratelimit-limit-tokens",remaining:"x-ratelimit-remaining-tokens",reset:"x-ratelimit-reset-tokens"}
  ],
  cerebras: [
    {metric:"requests",limit:"x-ratelimit-limit-requests-day",remaining:"x-ratelimit-remaining-requests-day",reset:"x-ratelimit-reset-requests-day"},
    {metric:"tokens",limit:"x-ratelimit-limit-tokens-minute",remaining:"x-ratelimit-remaining-tokens-minute",reset:"x-ratelimit-reset-tokens-minute"}
  ],
  openrouter: [
    {metric:"requests",limit:"x-ratelimit-limit-requests",remaining:"x-ratelimit-remaining-requests",reset:"x-ratelimit-reset-requests"},
    {metric:"tokens",limit:"x-ratelimit-limit-tokens",remaining:"x-ratelimit-remaining-tokens",reset:"x-ratelimit-reset-tokens"}
  ],
  radeon: [
    {metric:"requests",limit:"x-ratelimit-limit-user-rpm",remaining:"x-ratelimit-remaining-user-rpm",reset:"x-ratelimit-reset"},
    {metric:"credits",limit:"x-ratelimit-limit-user-daily-usd",remaining:"x-ratelimit-remaining-user-daily-usd",reset:"x-ratelimit-reset-user-daily-usd"}
  ],
  freemodel:[{metric:"requests",limit:"x-ratelimit-limit",remaining:"x-ratelimit-remaining",reset:"x-ratelimit-reset"}],
  clod:[{metric:"requests",limit:"x-ratelimit-limit",remaining:"x-ratelimit-remaining",reset:"x-ratelimit-reset"}],
  septor:[{metric:"requests",limit:"x-ratelimit-limit",remaining:"x-ratelimit-remaining",reset:"x-ratelimit-reset"}],
  llmkiwi:[{metric:"requests",limit:"x-ratelimit-limit",remaining:"x-ratelimit-remaining",reset:"x-ratelimit-reset"}],
  electronhub:[{metric:"requests",limit:"x-ratelimit-limit",remaining:"x-ratelimit-remaining",reset:"x-ratelimit-reset"}],
  router9:[{metric:"credits",limit:"x-credits-limit",remaining:"x-credits-remaining",reset:"x-credits-reset"}],
  blaze:[{metric:"tokens",limit:"x-ratelimit-limit-tokens",remaining:"x-ratelimit-remaining-tokens"}]
};
function parseReset(raw:string|null, now=Date.now()):string|null {
  if(!raw?.trim())return null;
  const value=raw.trim();
  let milliseconds:number;
  if(/^\d+(?:\.\d+)?$/.test(value)){
    const parsed=Number(value);
    milliseconds=parsed>1_000_000_000_000?parsed:parsed>1_000_000_000?parsed*1000:now+parsed*1000;
  }else if(/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/.test(value)){
    const units:Record<string,number>={d:86_400_000,h:3_600_000,m:60_000,s:1000,ms:1};
    milliseconds=now;
    for(const part of value.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/g))milliseconds+=Number(part[1])*units[part[2]];
  }else if(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)){
    milliseconds=Date.parse(value);
  }else return null;
  const date=new Date(milliseconds);
  return Number.isFinite(date.getTime())?date.toISOString():null;
}
export function inferQuotaPoolKey(platform:string,modelId?:string|null):string {
  const model=modelId?.trim()??"";
  const pools:Record<string,string>={
    google:"google::project",groq:"groq::account",cerebras:"cerebras::shared",
    sail:"sail::monthly-credit",aclide:"aclide::monthly-credit",speka:"speka::monthly-credit",
    nabh:"nabh::monthly-credit",zro:"zro::daily-free",novai:"novai::daily-free",
    varosity:"varosity::account-credit",gradium:"gradium::monthly-credit",rime:"rime::monthly-credit",
    typecast:"typecast::monthly-credit",cartesia:"cartesia::monthly-credit",silvr:"silvr::daily-free",
    stackbilt:"stackbilt::monthly-images",toshiv:"toshiv::monthly-images",
    replicavox:"replicavox::monthly-characters",freetts:"freetts::monthly-characters",
    voidai:"voidai::daily-credits",freeinference:"freeinference::daily-free",
    freemodel:"freemodel::account-free",apinex:"apinex::daily-free",
    iteracompute:"iteracompute::monthly-free",plugsky:"plugsky::fair-use",
    inferbase:"inferbase::managed-free",simplellm:"simplellm::free",
    experiential:"experiential::monthly-credit",router9:"router9::monthly-credit",
    septor:"septor::daily-free",clod:"clod::daily-free",speechify:"speechify::monthly-characters",
    roboflow:"roboflow::monthly-credits",blaze:"blaze::daily-free",lucidity:"lucidity::daily-free",
    airforce:"airforce::daily-free",dreamprompting:"dreamprompting::daily-free",
    waterfall:"waterfall::community-free",bai:"bai::promo",radeon:"radeon::daily-free",
    sambanova:"sambanova::shared",nvidia:"nvidia::credit-pool",mistral:"mistral::experiment-pool",
    cohere:"cohere::trial-pool",cloudflare:"cloudflare::account",zhipu:"zhipu::account",
    ollama:"ollama::cloud",kilo:"kilo::anonymous",pollinations:"pollinations::account",
    llm7:"llm7::anonymous",aihorde:"aihorde::anonymous",huggingface:"huggingface::router",
    opencode:"opencode::promo",routeway:"routeway::free",bazaarlink:"bazaarlink::free",
    ainative:"ainative::account",aion:"aion::free",requesty:"requesty::free",
    navy:"navy::free",nara:"nara::free",sealion:"sealion::free",
    orcarouter:"orcarouter::free",unorouter:"unorouter::free",xkiro:"xkiro::free",
    anyapi:"anyapi::free",powertokens:"powertokens::account",puter:"puter::account",
    cheapllm:"cheapllm::account",llmkiwi:"llmkiwi::account",
    modelscope:"modelscope::account",modelscopeintl:"modelscopeintl::account",
    gonkabroker:"gonkabroker::monthly-free",nagaai:"nagaai::daily-free"
  };
  if(platform==="openrouter")return model.endsWith(":free")?"openrouter::free":"openrouter::account";
  if(platform==="electronhub")return model.endsWith(":free")?"electronhub::daily-free":"electronhub::weekly-credit";
  if(["meganova","munito","pinecone"].includes(platform))return platform+"::"+(model||"unknown");
  return pools[platform]??(model?platform+"::"+model:platform+"::account");
}
// Account/project-level quota pools can span multiple configured provider rows.
const SHARED_POOL_PLATFORMS = new Set([
  "stackbilt","varosity","rime","typecast","cartesia","silvr","freetts","replicavox",
  "freemodel","apinex","iteracompute","aclide","speka","roboflow","plugsky",
  "inferbase","simplellm","electronhub","experiential","router9","septor","clod",
  "speechify","blaze","lucidity","airforce","dreamprompting","waterfall","gonkabroker",
  "nagaai","openrouter","google","groq","cerebras","sail","bai","radeon","sambanova",
  "nvidia","mistral","cohere","cloudflare","zhipu","ollama","kilo","pollinations",
  "llm7","huggingface","opencode","routeway","bazaarlink","ainative","aion",
  "requesty","navy","nara","sealion","orcarouter","unorouter","xkiro","anyapi",
  "powertokens","cheapllm","llmkiwi","puter","modelscope","modelscopeintl","aihorde"
]);
export type QuotaObservation={metric:QuotaMetric;limit:number|null;remaining:number|null;resetAt:string|null;source:"header"|"error_body";statusCode:number;observedAt:string;confidence:number;notes:string|null};
export function parseProviderQuotaHeaders(platform:string,response:Response):QuotaObservation[] {
  const specs=HEADER_SPECS[platform]||[];
  const observations:QuotaObservation[]=[];
  const add=(metric:QuotaMetric,limitName:string,remainingName:string,resetName?:string)=>{
    const rawLimit=response.headers.get(limitName),rawRemaining=response.headers.get(remainingName);
    const limit=rawLimit===null?null:Number(rawLimit),remaining=rawRemaining===null?null:Number(rawRemaining);
    const resetAt=parseReset(resetName?response.headers.get(resetName):null);
    if((limit===null||!Number.isFinite(limit))&&(remaining===null||!Number.isFinite(remaining))&&!resetAt)return;
    observations.push({metric,limit:limit!==null&&Number.isFinite(limit)?limit:null,remaining:remaining!==null&&Number.isFinite(remaining)?remaining:null,resetAt,source:"header",statusCode:response.status,observedAt:new Date().toISOString(),confidence:1,notes:null});
  };
  for(const spec of specs)add(spec.metric,spec.limit,spec.remaining,spec.reset);
  for(const metric of ["requests","tokens"] as const){
    if(!observations.some(x=>x.metric===metric))add(metric,"x-ratelimit-limit-"+metric,"x-ratelimit-remaining-"+metric,"x-ratelimit-reset-"+metric);
  }
  if((response.status===429||response.status===402)&&!observations.some(x=>x.remaining!==null)){
    const retry=response.headers.get("retry-after");
    const retryMs=parseProviderRetryAfterMs(retry);
    const retryAt=retryMs === undefined ? null : new Date(Date.now()+retryMs).toISOString();
    observations.push({metric:"requests",limit:null,remaining:0,resetAt:retryAt,source:"error_body",statusCode:response.status,observedAt:new Date().toISOString(),confidence:0.55,notes:response.status===402?"provider reported payment or credit exhaustion":"provider rate limited request"});
  }
  return observations;
}
export async function recordProviderQuota(env:{DB:D1Database},provider:{id:number;platform_id:string;name:string;model?:string},response:Response):Promise<void>{
  const rows=parseProviderQuotaHeaders(provider.platform_id,response);
  for(const row of rows){
    const pool=inferQuotaPoolKey(provider.platform_id,provider.model);
    await env.DB.prepare(`INSERT INTO provider_quota_state (provider_id,platform_id,quota_pool_key,metric,limit_value,remaining_value,reset_at,source,confidence,status_code,notes,observed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(provider_id,quota_pool_key,metric) DO UPDATE SET
      limit_value=excluded.limit_value,
      remaining_value=excluded.remaining_value,
      reset_at=excluded.reset_at,
      source=excluded.source,confidence=excluded.confidence,status_code=excluded.status_code,
      notes=excluded.notes,observed_at=excluded.observed_at
      WHERE excluded.remaining_value IS NOT NULL
        AND (provider_quota_state.remaining_value IS NULL
          OR excluded.observed_at >= provider_quota_state.observed_at)`)
      .bind(provider.id,provider.platform_id,pool,row.metric,row.limit,row.remaining,row.resetAt,row.source,row.confidence,row.statusCode,row.notes,row.observedAt).run();
    await env.DB.prepare(`INSERT INTO provider_quota_history (provider_id,platform_id,quota_pool_key,metric,limit_value,remaining_value,reset_at,source,confidence,status_code,notes,observed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(provider.id,provider.platform_id,pool,row.metric,row.limit,row.remaining,row.resetAt,row.source,row.confidence,row.statusCode,row.notes,row.observedAt).run();
  }
}

/**
 * Return a reset timestamp only when the latest observation is a credible
 * exhausted quota. Expired observations are deliberately ignored: a provider
 * may have replenished its window even if no fresh success response arrived.
 */
export async function providerQuotaBlocked(
  env: { DB: D1Database },
  provider: { id: number; platform_id: string; model?: string | null },
  now = Date.now(),
): Promise<{ blocked: boolean; retryAfterSeconds: number | null; metric: QuotaMetric | null }> {
  const pool = inferQuotaPoolKey(provider.platform_id, provider.model);
  const rows = await env.DB.prepare(`
    SELECT metric, remaining_value, reset_at, confidence, status_code, observed_at
    FROM provider_quota_state
    WHERE quota_pool_key = ?
      AND remaining_value IS NOT NULL
      AND (provider_id = ? OR (? = 1 AND platform_id = ?))
    ORDER BY observed_at DESC
  `).bind(pool, provider.id, SHARED_POOL_PLATFORMS.has(provider.platform_id) ? 1 : 0, provider.platform_id).all<{
    metric: QuotaMetric; remaining_value: number; reset_at: string | null;
    confidence: number; status_code: number | null; observed_at: string;
  }>();
  // The query is newest-first. Only the newest observation for each metric
  // is authoritative; otherwise an old exhausted row could override a later
  // successful response that reported quota remaining.
  const seenMetrics = new Set<QuotaMetric>();
  for (const row of rows.results) {
    if (seenMetrics.has(row.metric)) continue;
    seenMetrics.add(row.metric);
    const reset = row.reset_at ? Date.parse(row.reset_at) : NaN;
    if (Number.isFinite(reset) && reset <= now) continue;
    const observedAt = Date.parse(row.observed_at.includes("T")
      ? row.observed_at
      : row.observed_at.replace(" ", "T") + "Z");
    const fresh = Number.isFinite(observedAt) && now >= observedAt && now - observedAt <= 60 * 60 * 1000;
    const credible = row.confidence >= 0.5 && fresh;
    const exhausted = row.remaining_value <= 0 || row.status_code === 402 || row.status_code === 429;
    if (!credible || !exhausted) continue;
    const retryAfterSeconds = Number.isFinite(reset) ? Math.max(1, Math.ceil((reset - now) / 1000)) : 60;
    return { blocked: true, retryAfterSeconds, metric: row.metric };
  }
  return { blocked: false, retryAfterSeconds: null, metric: null };
}
