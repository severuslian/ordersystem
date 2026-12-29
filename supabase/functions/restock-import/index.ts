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
      const {data,error}=await sb.from("sl_restock_imports").select("id,source_filename,channel_code,source_order_no,delivery_date,status,created_at").eq("source_hash",String(body.sourceHash||"")).maybeSingle();
      if(error)throw error;return J({duplicate:Boolean(data),import:data||null});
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
      if(!/^[a-f0-9]{64}$/.test(sourceHash)||!filename||!['pdf','xlsx'].includes(body.format)||!String(body.channelCode||'').trim())return J({error:"INVALID_IMPORT"},400);
      const {data:existing}=await sb.from("sl_restock_imports").select("id,status").eq("source_hash",sourceHash).maybeSingle();
      if(existing)return J({error:"DUPLICATE_IMPORT",import:existing},409);
      const {data:record,error}=await sb.from("sl_restock_imports").insert({source_hash:sourceHash,source_filename:filename,format:body.format,channel_code:String(body.channelCode).trim(),source_order_no:String(body.sourceOrderNo||'').trim()||null,delivery_date:String(body.deliveryDate||'').trim()||null,status:body.status==='created'?'created':'previewed',payload:body.payload||{},order_ids:Array.isArray(body.orderIds)?body.orderIds.map(String):[]}).select().single();
      if(error)throw error;
      const maps=Array.isArray(body.mappings)?body.mappings.filter((item:any)=>item?.externalSku&&item?.productId).map((item:any)=>({channel_code:String(body.channelCode).trim(),external_sku:String(item.externalSku).trim(),product_id:String(item.productId).trim(),source_name:String(item.sourceName||'').trim()||null,last_seen_at:new Date().toISOString()})):[];
      if(maps.length){const {error:mappingError}=await sb.from("sl_restock_mappings").upsert(maps,{onConflict:'channel_code,external_sku'});if(mappingError)throw mappingError;}
      return J({ok:true,import:record});
    }
    return J({error:"BAD_ACTION"},400);
  }catch(error){return J({error:error instanceof Error?error.message:String(error)},400);}
});
