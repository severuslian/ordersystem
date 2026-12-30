import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const C = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type"};
const J = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:{...C,"Content-Type":"application/json"}});
const H = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))).map(byte=>byte.toString(16).padStart(2,"0")).join("");
const S = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
async function session(sb:any, token:unknown){
  if(typeof token!=="string"||token.length<40)return null;
  const hash=await H(token);
  const {data}=await sb.from("sl_access_sessions").select("access_role,expires_at").eq("token_hash",hash).eq("access_role","admin").gt("expires_at",new Date().toISOString()).maybeSingle();
  return data||null;
}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:C});
  try{
    const body=await req.json(),sb=S();
    if(!await session(sb,body.accessToken))return J({error:"ADMIN_REQUIRED"},403);
    if(body.action==="check"){
      const keys=Array.isArray(body.sourceKeys)?body.sourceKeys.map((key:any)=>String(key||"").trim()).filter(Boolean):[];
      if(!keys.length&&body.sourceHash)keys.push(`__hash__::${String(body.sourceHash).trim()}`);
      const [keyResult,hashResult]=await Promise.all([
        keys.length?sb.from("sl_restock_imports").select("id,source_key,source_filename,channel_code,source_order_no,delivery_date,status,order_ids,created_at").in("source_key",keys):Promise.resolve({data:[],error:null}),
        body.sourceHash?sb.from("sl_restock_imports").select("id,source_key,source_filename,channel_code,source_order_no,delivery_date,status,order_ids,created_at").eq("source_hash",String(body.sourceHash)).limit(50):Promise.resolve({data:[],error:null}),
      ]);
      if(keyResult.error)throw keyResult.error;if(hashResult.error)throw hashResult.error;
      const map=new Map<string,any>();[...(keyResult.data||[]),...(hashResult.data||[])].forEach(row=>map.set(row.source_key,row));
      return J({duplicates:[...map.values()],duplicate:map.size>0,import:[...map.values()][0]||null});
    }
    if(body.action==="list"){
      const [imports,mappings]=await Promise.all([
        sb.from("sl_restock_imports").select("id,source_hash,source_filename,format,channel_code,source_order_no,delivery_date,status,order_ids,created_at,updated_at").order("created_at",{ascending:false}).limit(50),
        sb.from("sl_restock_mappings").select("channel_code,external_sku,product_id,source_name,last_seen_at").order("last_seen_at",{ascending:false}).limit(5000),
      ]);
      if(imports.error)throw imports.error;if(mappings.error)throw mappings.error;return J({imports:imports.data||[],mappings:mappings.data||[]});
    }
    if(body.action==="save"){
      const sourceHash=String(body.sourceHash||"").trim(),filename=String(body.sourceFilename||"").trim();
      const records=Array.isArray(body.records)?body.records: [body];
      if(!/^[a-f0-9]{64}$/.test(sourceHash)||!filename||!records.length)return J({error:"INVALID_IMPORT"},400);
      const normalized=records.map((record:any)=>({source_hash:sourceHash,source_key:String(record.sourceKey||`${record.channelCode||''}::${record.sourceOrderNo||''}`).trim(),source_filename:filename,format:body.format,channel_code:String(record.channelCode||'').trim(),source_order_no:String(record.sourceOrderNo||'').trim()||null,delivery_date:String(record.deliveryDate||'').trim()||null,status:body.status==='created'?'created':'previewed',payload:record.payload||{},order_ids:Array.isArray(record.orderIds)?record.orderIds.map(String):[]}));
      if(normalized.some((record:any)=>!record.source_key||!record.channel_code||!record.source_order_no||!['pdf','xlsx','image'].includes(record.format)))return J({error:"INVALID_IMPORT"},400);
      const keys=normalized.map((record:any)=>record.source_key);const {data:existing}=await sb.from("sl_restock_imports").select("id,source_key,status").in("source_key",keys);if(existing?.length)return J({error:"DUPLICATE_IMPORT",duplicates:existing},409);
      const {data:recordsSaved,error}=await sb.from("sl_restock_imports").insert(normalized).select();
      if(error)throw error;
      const maps=Array.isArray(body.mappings)?body.mappings.filter((item:any)=>item?.externalSku&&item?.productId&&item?.channelCode).map((item:any)=>({channel_code:String(item.channelCode).trim(),external_sku:String(item.externalSku).trim(),product_id:String(item.productId).trim(),source_name:String(item.sourceName||'').trim()||null,last_seen_at:new Date().toISOString()})):[];
      if(maps.length){const {error:mappingError}=await sb.from("sl_restock_mappings").upsert(maps,{onConflict:'channel_code,external_sku'});if(mappingError)throw mappingError;}
      return J({ok:true,imports:recordsSaved||[]});
    }
    return J({error:"BAD_ACTION"},400);
  }catch(error){return J({error:error instanceof Error?error.message:String(error)},400);}
});
