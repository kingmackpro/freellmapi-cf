type Provider = { id: number; name: string; platform_id: string; model: string };
const stamp = () => new Date().toISOString().slice(0,19).replace("T"," ");
const since = (range: string) => range === "all" ? "0000-01-01 00:00:00" : new Date(Date.now() - (range === "24h" ? 1 : range === "30d" ? 30 : range === "90d" ? 90 : 7) * 86400000).toISOString().slice(0,19).replace("T"," ");
export async function recordRequest(env: {DB:D1Database}, request: Request, provider: Provider, body: Record<string,unknown>, upstream: Response | null, latencyMs: number, failure?: string, forcedStatus?: number): Promise<void> {
  try {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i,"").trim();
    const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
    const key = await env.DB.prepare("SELECT id FROM client_keys WHERE key_hash=?").bind(hash).first<{id:number}>();
    let input = 0, output = 0, errorText = failure || null;
    const status = forcedStatus ?? upstream?.status ?? 502;
    if (upstream?.ok) {
      try {
        const data = await upstream.clone().json() as {usage?:{prompt_tokens?:number;completion_tokens?:number;input_tokens?:number;output_tokens?:number}};
        input = Number(data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0) || 0;
        output = Number(data.usage?.completion_tokens ?? data.usage?.output_tokens ?? 0) || 0;
      } catch { /* Streaming responses may not expose usage. */ }
    } else if (upstream) {
      try { errorText = (await upstream.clone().text()).slice(0,1000); } catch { errorText = "Upstream request failed"; }
    }
    await env.DB.prepare("INSERT INTO requests(key_id,platform,model_id,requested_model,request_type,status,input_tokens,output_tokens,latency_ms,error,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .bind(key?.id ?? null,provider.platform_id,provider.model,typeof body.model === "string" ? body.model : null,"chat",status >= 200 && status < 300 ? "success" : "error",input,output,Math.max(0,Math.round(latencyMs)),errorText,stamp()).run();
  } catch (cause) {
    console.warn("[analytics] request log write failed",cause instanceof Error ? cause.message : "unknown");
  }
}
export async function handleAnalytics(request: Request, env: {DB:D1Database}, url: URL): Promise<Response> {
  const start = since(url.searchParams.get("range") || "7d");
  const path = url.pathname.replace(/^\/api\/analytics/,"");
  if (path === "/requests" && request.method === "GET") {
    const limit = Math.min(100,Math.max(1,Number(url.searchParams.get("limit")) || 50));
    const offset = Math.max(0,Number(url.searchParams.get("offset")) || 0);
    const status = url.searchParams.get("status");
    const filter = status === "success" || status === "error" ? " AND status=?" : "";
    const args = status === "success" || status === "error" ? [start,status] : [start];
    const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM requests WHERE created_at>=?" + filter).bind(...args).first<{total:number}>();
    const rows = await env.DB.prepare("SELECT id,platform,model_id,requested_model,request_type,status,input_tokens,output_tokens,latency_ms,error,created_at FROM requests WHERE created_at>=?" + filter + " ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?").bind(...args,limit,offset).all();
    return Response.json({total:total?.total ?? 0,rows:rows.results.map((r:any)=>({id:r.id,platform:r.platform,modelId:r.model_id,requestedModel:r.requested_model,requestType:r.request_type,status:r.status,inputTokens:r.input_tokens,outputTokens:r.output_tokens,latencyMs:r.latency_ms,error:r.error,createdAt:r.created_at}))});
  }
  if (path === "/by-key" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT r.key_id AS key_id,k.label,COUNT(*) AS requests,SUM(CASE WHEN r.status='success' THEN 1 ELSE 0 END)*100.0/NULLIF(SUM(CASE WHEN r.status<>'canceled' THEN 1 ELSE 0 END),0) AS success_rate,AVG(r.latency_ms) AS avg_latency_ms,SUM(r.input_tokens) AS total_input_tokens,SUM(r.output_tokens) AS total_output_tokens FROM requests r LEFT JOIN client_keys k ON k.id=r.key_id WHERE r.key_id IS NOT NULL AND r.created_at>=? GROUP BY r.key_id ORDER BY requests DESC LIMIT 50").bind(start).all();
    return Response.json(rows.results.map((r:any)=>({keyId:r.key_id,label:r.label ?? null,requests:r.requests,successRate:Math.round((r.success_rate ?? 0)*10)/10,avgLatencyMs:Math.round(r.avg_latency_ms ?? 0),totalInputTokens:r.total_input_tokens ?? 0,totalOutputTokens:r.total_output_tokens ?? 0})));
  }
  if (path === "/errors" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,platform,model_id,error,latency_ms,created_at FROM requests WHERE status='error' AND created_at>=? ORDER BY created_at DESC LIMIT 50").bind(start).all();
    return Response.json(rows.results.map((r:any)=>({id:r.id,platform:r.platform,providerId:r.platform,endpoint:r.platform,modelId:r.model_id,error:r.error,latencyMs:r.latency_ms,createdAt:r.created_at})));
  }
  if (path === "/error-distribution" && request.method === "GET") {
    const category = "CASE WHEN lower(COALESCE(error,'')) LIKE '%429%' OR lower(COALESCE(error,'')) LIKE '%rate limit%' OR lower(COALESCE(error,'')) LIKE '%quota%' THEN 'Rate Limited (429)' WHEN lower(COALESCE(error,'')) LIKE '%401%' OR lower(COALESCE(error,'')) LIKE '%unauthorized%' OR lower(COALESCE(error,'')) LIKE '%invalid api key%' THEN 'Auth Error (401)' WHEN lower(COALESCE(error,'')) LIKE '%403%' OR lower(COALESCE(error,'')) LIKE '%forbidden%' THEN 'Forbidden (403)' WHEN lower(COALESCE(error,'')) LIKE '%404%' OR lower(COALESCE(error,'')) LIKE '%not found%' THEN 'Not Found (404)' WHEN lower(COALESCE(error,'')) LIKE '%timeout%' OR lower(COALESCE(error,'')) LIKE '%timed out%' THEN 'Timeout/Connection' WHEN lower(COALESCE(error,'')) LIKE '%500%' OR lower(COALESCE(error,'')) LIKE '%internal server%' THEN 'Server Error (500)' WHEN lower(COALESCE(error,'')) LIKE '%503%' OR lower(COALESCE(error,'')) LIKE '%unavailable%' THEN 'Unavailable (503)' ELSE 'Other' END";
    const detailed = await env.DB.prepare("SELECT platform,model_id," + category + " AS error_category,COUNT(*) AS count FROM requests WHERE status='error' AND created_at>=? GROUP BY platform,error_category ORDER BY count DESC").bind(start).all();
    const byCategory = await env.DB.prepare("SELECT " + category + " AS category,COUNT(*) AS count FROM requests WHERE status='error' AND created_at>=? GROUP BY category ORDER BY count DESC").bind(start).all();
    const byPlatform = await env.DB.prepare("SELECT platform,platform AS providerId,platform AS endpoint,COUNT(*) AS count FROM requests WHERE status='error' AND created_at>=? GROUP BY platform ORDER BY count DESC").bind(start).all();
    return Response.json({byCategory:byCategory.results,byPlatform:byPlatform.results,detailed:detailed.results});
  }
  return Response.json({error:"Analytics endpoint not found"},{status:404});
}