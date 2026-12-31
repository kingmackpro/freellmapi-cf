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
function parseReset(raw:string|null):string|null {
  if(!raw)return null;
  const value=raw.trim(), n=Number(value);
  if(Number.isFinite(n)&&value!=="")return new Date(n>1e12?n:n>1e9?n*1000:Date.now()+n*1000).toISOString();
  const date=Date.parse(value);return Number.isFinite(date)?new Date(date).toISOString():null;
}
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
    observations.push({metric:"requests",limit:null,remaining:0,resetAt:retry?parseReset(String(Date.now()/1000+Number(retry))):null,source:"error_body",statusCode:response.status,observedAt:new Date().toISOString(),confidence:0.55,notes:response.status===402?"provider reported payment or credit exhaustion":"provider rate limited request"});
  }
  return observations;
}
export async function recordProviderQuota(env:{DB:D1Database},provider:{id:number;platform_id:string;name:string},response:Response):Promise<void>{
  const rows=parseProviderQuotaHeaders(provider.platform_id,response);
  for(const row of rows){
    const pool=provider.platform_id+"::account";
    await env.DB.prepare(`INSERT INTO provider_quota_state (provider_id,platform_id,quota_pool_key,metric,limit_value,remaining_value,reset_at,source,confidence,status_code,notes,observed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(provider_id,quota_pool_key,metric) DO UPDATE SET
      limit_value=COALESCE(excluded.limit_value,provider_quota_state.limit_value),
      remaining_value=COALESCE(excluded.remaining_value,provider_quota_state.remaining_value),
      reset_at=COALESCE(excluded.reset_at,provider_quota_state.reset_at),
      source=excluded.source,confidence=excluded.confidence,status_code=excluded.status_code,
      notes=excluded.notes,observed_at=excluded.observed_at`)
      .bind(provider.id,provider.platform_id,pool,row.metric,row.limit,row.remaining,row.resetAt,row.source,row.confidence,row.statusCode,row.notes,row.observedAt).run();
    await env.DB.prepare(`INSERT INTO provider_quota_history (provider_id,platform_id,quota_pool_key,metric,limit_value,remaining_value,reset_at,source,confidence,status_code,notes,observed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(provider.id,provider.platform_id,pool,row.metric,row.limit,row.remaining,row.resetAt,row.source,row.confidence,row.statusCode,row.notes,row.observedAt).run();
  }
}
