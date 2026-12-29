import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { telegramAccount } from "./tenant-auth.js";
import { tenantDb, type TenantJob } from "./tenant-store.js";
import { processTenantJob, tenantControls, tenantWebhook } from "./tenant-agent.js";
vi.mock("./ai.js", () => ({ generateReply: vi.fn(async () => "Test reply"), isAiConfigured: vi.fn(() => true), getAiProviderLabel: () => "test" }));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {
  if (delayGate) await delayGate;
  // Simulate the queue's eligibility delay using isolated PostgreSQL, never production.
  await db.exec("update tenant_jobs set available_at=now()-interval '1 second'");
}) }));
import { waitUntil } from "@vercel/functions";
import { withOperationDeadline } from "./operation-deadline.js";
import { generateReply, isAiConfigured } from "./ai.js";
const token="test-bot-token";
function signed(id:number,date=Math.floor(Date.now()/1000)) {
  const p=new URLSearchParams({auth_date:String(date),user:JSON.stringify({id,first_name:"Test"})});
  const check=[...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join("\n");
  const key=createHmac("sha256","WebAppData").update(token).digest();
  p.set("hash",createHmac("sha256",key).update(check).digest("hex"));return p.toString();
}
const nativeFetch=globalThis.fetch;
let db:PGlite, server:Server, base:string;
let loseDeliveryResponse = false;
let missingReceipt = false;
let delayGate:Promise<void>|undefined;
let missingResource="";
let failQueueLookup = false;
let legacyRights = false;
let partialRights = false;
let geminiStatus = 200;
let sent:Record<string,unknown>[]=[], revoked=false, readOnly=false, brokenStorage=false;
let brokenAccountWrites=false, brokenJobWrites=false, brokenConnectionWrites=false, brokenMessageWrites=false;
const unavailableConnections=new Set<string>();
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
const ident=(s:string)=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))throw new Error("Bad test identifier");return '"'+s+'"';};
async function sqlRest(url:URL,init:RequestInit) {
  const name=url.pathname.replace("/rest/v1/","");
  const data=init.body?JSON.parse(String(init.body)):{};
  if(name.startsWith("rpc/")) {
    const fn=name.slice(4),keys=Object.keys(data);
    const rows=(await db.query(`select * from ${ident(fn)}(${keys.map((k,i)=>`${ident(k)} => $${i+1}`).join(",")})`,Object.values(data))).rows as Record<string,unknown>[];
    return fn==="tenant_claim_job"?rows:rows[0]?.[fn]??null;
  }
  const values:unknown[]=[],where:string[]=[];
  const bind=(v:unknown)=>{values.push(v);return "$"+values.length;};
  let set="";
  if(init.method==="PATCH") set=Object.entries(data).map(([k,v])=>`${ident(k)}=${bind(v)}`).join(",");
  for(const [key,val] of url.searchParams) {
    if(["select","order","limit","offset","tenant_messages.order","tenant_messages.limit"].includes(key))continue;
    if (key === "or" && val === "(admin_inbox_access.eq.true,owner_id.eq.457983864)") {
      where.push("(admin_inbox_access = true or owner_id = '457983864')");
    }
    else if(val.startsWith("eq."))where.push(`${ident(key)}=${bind(val.slice(3))}`);
    else if(val.startsWith("lt."))where.push(`${ident(key)}<${bind(val.slice(3))}`);
    else if(val.startsWith("like."))where.push(`${ident(key)} like ${bind(val.slice(5).replaceAll("*","%"))}`);
    else if(val==="is.null")where.push(`${ident(key)} is null`);
    else if(val==="not.is.null")where.push(`${ident(key)} is not null`);
    else if(val.startsWith("in.("))where.push(`${ident(key)} in (${val.slice(4,-1).split(",").map(bind).join(",")})`);
    else throw new Error("Unsupported test filter "+val);
  }
  const filter=where.length?" where "+where.join(" and "):"";
  let query:string;
  if(init.method==="POST") {
    const keys=Object.keys(data);values.length=0;
    const merge = new Headers(init.headers).get("prefer")?.includes("resolution=merge-duplicates");
    if (merge) expect(name).toBe("tenant_ai_credentials");
    const ignore = new Headers(init.headers).get("prefer")?.includes("resolution=ignore-duplicates");
    const conflict = merge ? " on conflict(owner_id) do update set model=excluded.model,secret_ciphertext=excluded.secret_ciphertext,updated_at=excluded.updated_at" : ignore ? " on conflict(owner_id,connection_id,chat_id) do nothing" : "";
    query=`insert into ${ident(name)}(${keys.map(ident).join(",")}) values(${Object.values(data).map(bind).join(",")})${conflict} returning *`;
  } else if(init.method==="PATCH")query=`update ${ident(name)} set ${set}${filter} returning *`;
  else if(init.method==="DELETE")query=`delete from ${ident(name)}${filter} returning *`;
  else {
    const select=url.searchParams.get("select");
    let columns=select&&!select.includes("tenant_messages(")?select.split(",").map(ident).join(","):"*";
    if(select?.includes("tenant_messages(")) {
      expect(name).toBe("tenant_conversations");
      expect(select).toBe("*,tenant_messages(body,direction,created_at)");
      expect(url.searchParams.get("tenant_messages.order")).toBe("id.desc");
      expect(url.searchParams.get("tenant_messages.limit")).toBe("1");
      columns=`tenant_conversations.*,coalesce((select jsonb_agg(recent) from (select body,direction,created_at from tenant_messages m where m.owner_id=tenant_conversations.owner_id and m.connection_id=tenant_conversations.connection_id and m.chat_id=tenant_conversations.chat_id order by id desc limit 1) recent),'[]'::jsonb) as tenant_messages`;
    }
    query=`select ${columns} from ${ident(name)}${filter}`;
    const order=url.searchParams.get("order");
    if(order) query+=" order by "+order.split(",").map(v=>{const[k,d]=v.split(".");return ident(k)+(d==="desc"?" desc":" asc");}).join(",");
    query+=` limit ${Number(url.searchParams.get("limit")||1000)} offset ${Number(url.searchParams.get("offset")||0)}`;
  }
  return (await db.query(query,values)).rows;
}
async function request(path:string,who=1,method="GET",body?:unknown,extra:Record<string,string>={}) {
  return nativeFetch(base+"/api/user"+path,{method,headers:{"x-telegram-init-data":signed(who),"content-type":"application/json",...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
async function allowFixtureChat(id:number, chat="42") {
  // Existing worker scenarios start with a known conversation explicitly allowed by its owner.
  await db.query("insert into tenant_conversations(owner_id,connection_id,chat_id) values($1,$2,$3) on conflict do nothing",[String(id),"c"+id,chat]);
  const response = await request("/inbox/ai",id,"PUT",{connection:"c"+id,chat,allowed:true});
  expect(response.status).toBe(200);
}
async function connect(id:number,enabled=true, allowChat=enabled) {
  await tenantDb("rpc/tenant_connect","POST",{p_owner:String(id),p_connection:"c"+id,p_enabled:true,p_reply:true});
  if(enabled) await db.query("update tenant_accounts set enabled=true,consent_at=now(),tone=$1 where owner_id=$2",["tone-"+id,String(id)]);
  if(allowChat) await allowFixtureChat(id);
}
async function ingest(owner:number,update:string,chat="42") {
  await tenantDb("rpc/tenant_ingest","POST",{p_update:update,p_connection:"c"+owner,p_chat:chat,p_text:"private-for-"+owner,p_telegram:Number(update.replace(/\D/g,""))||1});
  await db.exec("update tenant_jobs set available_at=now()-interval '1 second'");
}
async function claim(){return (await tenantDb<TenantJob[]>("rpc/tenant_claim_job","POST",{}))[0];}

beforeAll(async()=>{
  vi.stubEnv("TELEGRAM_BOT_TOKEN",token);vi.stubEnv("TELEGRAM_WEBHOOK_SECRET","webhook-secret");vi.stubEnv("MULTI_USER_ENABLED","true");vi.stubEnv("VERCEL","1");
  vi.stubEnv("SUPABASE_URL","https://tenant-storage.test");vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY","test-only");vi.stubEnv("CRON_SECRET","x".repeat(40));vi.stubEnv("APP_BASE_URL","https://app.test");
  db=new PGlite();await db.exec("create role anon;create role authenticated;create role service_role;");
  await db.exec(await readFile("supabase/migrations/20261104010000_multi_user_agent.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261105000000_admin_inbox_consent.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261105000000_tenant_ai_credentials.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261105010000_tenant_chat_ai.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261113000000_read_only_business_inbox.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261207000000_tenant_reply_drafts.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261207010000_tenant_contact_labels.sql","utf8"));
  await db.exec(await readFile("supabase/migrations/20261208000000_tenant_auto_send.sql","utf8"));
  vi.stubGlobal("fetch",vi.fn(async(input:string|URL|Request,init:RequestInit={})=>{
    const url=new URL(String(input));
    if(url.hostname==="tenant-storage.test") {
      if (failQueueLookup && url.pathname.endsWith("/tenant_jobs") && url.searchParams.has("update_id") && url.searchParams.get("status") === "eq.pending") return json({},503);
      if(missingResource && url.pathname.endsWith(missingResource))return json({code:"PGRST202",message:"Private database details must never be exposed"},404);
      if(brokenStorage || (brokenMessageWrites && init.method==="POST" && url.pathname.endsWith("tenant_messages")) || (brokenAccountWrites && init.method==="PATCH" && url.pathname.endsWith("tenant_accounts"))
        || (brokenJobWrites && init.method==="PATCH" && url.pathname.endsWith("tenant_jobs"))
        || (brokenConnectionWrites && url.pathname.endsWith("tenant_connect")))return json({},503);
      try { return json(await sqlRest(url,init)); }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "42703") return json({ code: error.code }, 400);
        throw error;
      }
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      expect(url.pathname).toBe("/v1beta/models/gemini-3.5-flash-lite:generateContent");
      expect(init.redirect).toBe("error");
      expect(JSON.parse(String(init.body)).contents).toEqual([{parts:[{text:"Reply OK."}]}]);
      return json(geminiStatus === 200 ? {candidates:[{finishReason:"MAX_TOKENS"}]} : {error:{message:"private provider detail"}}, geminiStatus);
    }
    if(url.hostname!=="api.telegram.org")throw new Error("Unexpected external request");
    const payload=JSON.parse(String(init.body));
    if(url.pathname.endsWith("getChat")){
      if(String(payload.chat_id)==="1") return json({ok:true,result:{id:1,username:"owner_one",first_name:"Owner"}});
      if(String(payload.chat_id)==="2") return json({ok:true,result:{id:2,first_name:"Display",last_name:"Name"}});
      return json({ok:false},400);
    }
    if(url.pathname.endsWith("getBusinessConnection")&&unavailableConnections.has(payload.business_connection_id))return json({ok:false},400);
    if(url.pathname.endsWith("getBusinessConnection"))return json({ok:true,result:{id:payload.business_connection_id,user:{id:Number(payload.business_connection_id.slice(1))},is_enabled:!revoked,...(legacyRights ? {can_reply:!revoked&&!readOnly,...(partialRights ? {rights:{}} : {})} : {rights:{can_reply:!revoked&&!readOnly}})}});
    if(url.pathname.endsWith("answerCallbackQuery")) return json({ok:true,result:true});
    if(url.pathname.endsWith("sendMessage")){
      sent.push(payload); if (loseDeliveryResponse) throw new Error("Lost response"); if (missingReceipt) return json({ok:true,result:{}}); return json({ok:true,result:{message_id:101}});
    }
    throw new Error("Unexpected Telegram method");
  }));
  const {default:app}=await import("./index.js");server=app.listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));const addr=server.address();if(!addr||typeof addr==="string")throw new Error("Missing port");base=`http://127.0.0.1:${addr.port}`;
},30000);
beforeEach(async()=>{
  await db.exec("truncate tenant_accounts,tenant_connections,tenant_conversations,tenant_messages,tenant_jobs,tenant_daily_usage,tenant_control_updates cascade");
  partialRights=false;legacyRights=false;geminiStatus=200;failQueueLookup=false;missingResource="";delayGate=undefined;vi.mocked(waitUntil).mockClear();vi.stubEnv("TENANT_WORKER_MODE","external");
  vi.stubEnv("TENANT_DAILY_REPLY_LIMIT", "100");
  missingReceipt=false;loseDeliveryResponse=false;sent=[];revoked=readOnly=brokenStorage=brokenMessageWrites=brokenAccountWrites=brokenJobWrites=brokenConnectionWrites=false;
  unavailableConnections.clear();vi.mocked(isAiConfigured).mockReturnValue(true);vi.stubEnv("CRON_SECRET","x".repeat(40));vi.stubEnv("APP_BASE_URL","https://app.test");vi.stubEnv("VERCEL_URL","");
  vi.mocked(generateReply).mockReset().mockResolvedValue("Test reply");
});
afterEach(async()=>{await Promise.all(vi.mocked(waitUntil).mock.calls.map(call=>call[0]));});
afterAll(async()=>{if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));if(db)await db.close();vi.unstubAllGlobals();vi.unstubAllEnvs();});

describe("opt-in automatic delivery", () => {
  const auto = (enabled: boolean, who = 1) => request("/inbox/ai", who, "PUT", {connection:"c1",chat:"42",allowed:true,autoSend:enabled});
  it("sends once for new jobs and adapts to the owner's recent dashboard replies", async () => {
    await connect(1); await connect(2);
    await ingest(1,"101");
    expect((await auto(true,2)).status).toBe(404);
    expect((await auto(true)).status).toBe(200);
    await processTenantJob(await claim());
    expect(sent).toEqual([]);
    await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"Cheers, see you soon"});
    await ingest(1,"102");
    const job=await claim();
    await processTenantJob(job);
    await processTenantJob(job);
    expect(sent.map(m=>m.text)).toEqual(["Cheers, see you soon","Test reply"]);
    expect(sent[1]).toMatchObject({business_connection_id:"c1",chat_id:"42"});
    const context=vi.mocked(generateReply).mock.calls.at(-1)![0].recentContext!;
    expect(context).toContain(JSON.stringify({author:"Owner writing example",text:"Cheers, see you soon"}));
    expect((await db.query("select status from tenant_jobs where update_id='102'")).rows).toEqual([{status:"sent"}]);
    expect((await db.query("select body from tenant_messages where ai_generated")).rows).toEqual([{body:"Test reply"}]);
  });
  it("respects switching to drafts during generation and pausing an account", async () => {
    await connect(1); await auto(true); await ingest(1,"201");
    vi.mocked(generateReply).mockImplementationOnce(async()=>{await auto(false);return "Review me";});
    await processTenantJob(await claim());
    expect(sent).toEqual([]);
    expect((await db.query("select ai_draft from tenant_messages")).rows).toEqual([{ai_draft:null}]);
    await auto(true); await request("/automation",1,"PUT",{enabled:false});
    expect((await db.query("select auto_send_since from tenant_conversations")).rows).toEqual([{auto_send_since:null}]);
  });
  it.each(["budget","owner replied","escalated","revoked"])("withholds automatic delivery when %s", async reason => {
    await connect(1); await auto(true); await ingest(1,"401");
    if (reason === "budget") await db.exec("update tenant_daily_usage set used=100");
    if (reason === "escalated") vi.mocked(generateReply).mockResolvedValue("[ESCALATE]");
    if (reason === "revoked") revoked=true;
    if (reason === "owner replied") await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"Already answered"});
    await processTenantJob(await claim());
    expect(sent.map(m=>m.text)).toEqual(reason === "owner replied" ? ["Already answered"] : []);
    expect((await db.query("select ai_draft from tenant_messages where direction='incoming'")).rows).toEqual([{ai_draft:null}]);
  });
  it("retries a temporary AI outage before sending a single reply", async () => {
    await connect(1); await auto(true); await ingest(1,"451");
    vi.mocked(generateReply).mockRejectedValueOnce(new Error("Gemini API request failed (503).")).mockResolvedValueOnce("Recovered");
    await processTenantJob(await claim());
    expect(generateReply).toHaveBeenCalledTimes(2);
    expect(sent.map(message => message.text)).toEqual(["Recovered"]);
    expect((await db.query("select status from tenant_jobs where update_id='451'")).rows).toEqual([{status:"sent"}]);
  });
  it("does not retry rejected AI credentials", async () => {
    await connect(1); await auto(true); await ingest(1,"452");
    vi.mocked(generateReply).mockRejectedValueOnce(new Error("Gemini API request failed (401)."));
    await processTenantJob(await claim());
    expect(generateReply).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });
  it.each(["lost","incomplete"])("does not retry a %s Telegram receipt", async reason => {
    await connect(1); await auto(true); await ingest(1,"301");
    loseDeliveryResponse=reason === "lost";
    missingReceipt=reason === "incomplete";
    const job=await claim(); await processTenantJob(job); await processTenantJob(job);
    expect(sent).toHaveLength(1);
    expect((await db.query("select status from tenant_jobs")).rows).toEqual([{status:"uncertain"}]);
  });
});

describe("private bot control routing",()=>{
  it("ignores ordinary private messages without registering an account or sending setup replies",async()=>{
    await tenantWebhook({update_id:900001,message:{chat:{type:"private",id:77},from:{id:77,is_bot:false},text:"Hello"}});
    expect((await db.query("select * from tenant_accounts")).rows).toHaveLength(0);
    expect(sent).toEqual([]);
  });
});

describe("multi-user account boundary",()=>{
  it("accepts fresh signed identity; rejects tampering, duplicate fields, expiry and future timestamps",()=>{
    expect(telegramAccount(signed(1),token)).toBe("1");
    expect(telegramAccount(signed(1).replace("Test","Other"),token)).toBeNull();
    expect(telegramAccount(signed(1)+"&auth_date=1",token)).toBeNull();
    expect(telegramAccount(signed(1,1),token)).toBeNull();
    expect(telegramAccount(signed(1,Math.floor(Date.now()/1000)+100),token)).toBeNull();
    expect(telegramAccount(signed(1),"other-token")).toBeNull();
  });
  it("requires signed login rather than a user ID or admin token",async()=>{
    const r=await nativeFetch(base+"/api/user/me",{headers:{"x-dashboard-token":"anything","x-owner-id":"1"}});expect(r.status).toBe(401);
  });
  it("creates 60 isolated accounts without adding them to the global owner list",async()=>{
    for(let n=1;n<=60;n++){await connect(n);await ingest(n,String(n));}
    for(const n of [1,30,60]){
      const profile=await(await request("/me",n)).json();expect(profile.account.owner_id).toBe(String(n));expect(profile.connections.map((c:{id:string})=>c.id)).toEqual(["c"+n]);
      const inbox=await(await request("/inbox",n)).json();expect(inbox.conversations).toHaveLength(1);expect(inbox.conversations[0].owner_id).toBe(String(n));
    }
    expect((await db.query("select * from tenant_jobs")).rows).toHaveLength(60);
  });
  it("cannot read, reply to, or clear another user's conversation, even when chat IDs match",async()=>{
    await connect(1);await connect(2);await ingest(1,"1");await ingest(2,"2");
    const other=await(await request("/messages?connection=c2&chat=42",1)).json();expect(other.messages).toEqual([]);
    expect((await request("/reply",1,"POST",{connection:"c2",chat:"42",text:"no"})).status).toBe(404);
    expect((await request("/history",1,"DELETE")).status).toBe(400);
    expect((await request("/history",1,"DELETE",undefined,{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"})).status).toBe(200);
    expect((await db.query("select * from tenant_messages where owner_id='2'")).rows).toHaveLength(1);
    expect((await db.query("select * from tenant_conversations where owner_id='1'")).rows).toHaveLength(1);expect(sent).toEqual([]);
  });
  it("does not permit connection ownership to be reassigned",async()=>{
    await connect(1);await expect(tenantDb("rpc/tenant_connect","POST",{p_owner:"2",p_connection:"c1",p_enabled:true,p_reply:true})).rejects.toThrow();
    expect((await db.query<{owner_id:string}>("select owner_id from tenant_connections where id='c1'")).rows[0].owner_id).toBe("1");
  });
  it("shows consented manual Business messages without reply permission, but never sends",async()=>{
    await tenantDb("rpc/tenant_connect","POST",{p_owner:"1",p_connection:"c1",p_enabled:true,p_reply:true});
    expect((await request("/manual-inbox",1,"PUT",{enabled:true})).status).toBe(200);
    readOnly=true;
    await tenantWebhook({update_id:91001,business_message:{
      business_connection_id:"c1",chat:{type:"private",id:42},
      from:{id:42},message_id:91,text:"Hello from a read-only chat"
    }});
    const inbox=await(await request("/inbox",1)).json();
    expect(inbox.conversations).toHaveLength(1);
    expect(inbox.conversations[0].last_message).toBe("Hello from a read-only chat");
    const messages=await(await request("/messages?connection=c1&chat=42",1)).json();
    expect(messages.messages[0].body).toBe("Hello from a read-only chat");
    expect((await db.query("select status from tenant_jobs where update_id='91001'")).rows).toEqual([{status:"cancelled"}]);
    expect((await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"not allowed"})).status).toBe(403);
    expect(sent).toEqual([]);
  });
  it("shows media-only messages as markers without downloading media or invoking AI",async()=>{
    await connect(1);
    await tenantWebhook({update_id:91002,business_message:{
      business_connection_id:"c1",chat:{type:"private",id:42},
      from:{id:42},message_id:92,photo:[{file_id:"not-downloaded"}]
    }});
    const thread=await(await request("/messages?connection=c1&chat=42",1)).json();
    expect(thread.messages[0].body).toBe("[Media] photo");
    expect((await db.query("select status from tenant_jobs where update_id='91002'")).rows).toEqual([{status:"cancelled"}]);
    expect(sent).toEqual([]);
  });
  it("does not store or queue private text before consent; deduplicates after consent",async()=>{
    await connect(1,false);await ingest(1,"1");expect((await db.query("select * from tenant_messages")).rows).toHaveLength(0);
    await connect(1);await ingest(1,"1");await ingest(1,"1");expect((await db.query("select * from tenant_messages")).rows).toHaveLength(1);
  });
  it("uses only the tenant's settings and thread when drafting",async()=>{
    await connect(1);await connect(2);await ingest(1,"1");await ingest(2,"2");
    const job=await claim();await processTenantJob(job);
    expect(generateReply).toHaveBeenCalledWith(expect.objectContaining({incomingText:"private-for-1",tone:"tone-1"}),undefined);
    expect(JSON.stringify(vi.mocked(generateReply).mock.calls)).not.toContain("private-for-2");
    expect(sent).toEqual([]);
    expect((await db.query<{status:string}>("select status from tenant_jobs where update_id='1'")).rows[0].status).toBe("cancelled");
  });
  it("serializes jobs in one chat but lets another account proceed",async()=>{
    await connect(1);await connect(2);await ingest(1,"1");await ingest(1,"2");await ingest(2,"3");
    expect((await claim()).update_id).toBe("1");expect((await claim()).update_id).toBe("3");expect(await claim()).toBeUndefined();
  });
  it("stops a queued reply when the user pauses or permissions are revoked",async()=>{
    await connect(1);await ingest(1,"1");let job=await claim();revoked=true;await processTenantJob(job);expect(sent).toEqual([]);
    revoked=false;await connect(1);await ingest(1,"2");job=await claim();
    vi.mocked(generateReply).mockImplementationOnce(async()=>{await db.exec("update tenant_accounts set enabled=false where owner_id='1'");return "no";});
    await processTenantJob(job);expect(sent).toEqual([]);
  });
  it("cleanup during generation cancels the job and preserves the destination",async()=>{
    await connect(1);await ingest(1,"1");const job=await claim();
    vi.mocked(generateReply).mockImplementationOnce(async()=>{await tenantDb("rpc/tenant_clear_history","POST",{p_owner:"1"});return "no";});
    await processTenantJob(job);expect(sent).toEqual([]);expect((await db.query("select * from tenant_conversations")).rows).toHaveLength(1);
  });
  it("does not save a draft from a stale worker claim",async()=>{
    await connect(1);await ingest(1,"1");const job=await claim();
    await db.exec("update tenant_jobs set locked_at=now()-interval '10 minutes' where update_id='1'");
    expect(await claim()).toBeUndefined();
    await processTenantJob(job);
    expect(sent).toEqual([]);
    expect((await db.query("select ai_draft from tenant_messages")).rows).toEqual([{ai_draft:null}]);
  });
  it("enforces an atomic daily budget for each account",async()=>{
    await connect(1);await connect(2);
    const take=(id:string)=>tenantDb<boolean>("rpc/tenant_budget","POST",{p_owner:id,p_limit:2});
    expect(await take("1")).toBe(true);expect(await take("1")).toBe(true);expect(await take("1")).toBe(false);expect(await take("2")).toBe(true);
  });
  it("rejects untrusted webhook requests and keeps tenant updates out of legacy storage",async()=>{
    expect((await nativeFetch(base+"/api/telegram/webhook",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({update_id:1})})).status).toBe(401);
    await connect(1);
    const update={update_id:22,business_message:{business_connection_id:"c1",chat:{type:"private",id:42},from:{id:42},message_id:20,text:"hello"}};
    const r=await nativeFetch(base+"/api/telegram/webhook",{method:"POST",headers:{"content-type":"application/json","x-telegram-bot-api-secret-token":"webhook-secret"},body:JSON.stringify(update)});
    expect(r.status).toBe(200);expect((await db.query("select * from tenant_jobs")).rows).toHaveLength(1);
  });
  it.each(["command","button"])("recovers a status %s after the connection read fails",async kind=>{
    await connect(1);
    const chat = {type:"private",id:1};
    const update = kind === "command"
      ? {update_id:65,message:{chat,from:{id:1},text:"/status"}}
      : {update_id:65,callback_query:{id:"status",from:{id:1},message:{chat},data:"tenant:status"}};
    missingResource="tenant_connections";
    await expect(tenantWebhook(update)).rejects.toThrow();
    expect(sent).toHaveLength(0);
    missingResource="";
    await tenantWebhook(update);
    await tenantWebhook(update);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Saved connections: 1");
  });
  it("recovers /start after registration fails and never repeats an uncertain send",async()=>{
    const update={update_id:66,message:{chat:{type:"private",id:1},from:{id:1},text:"/start"}};
    missingResource="tenant_register";
    await expect(tenantWebhook(update)).rejects.toThrow();
    missingResource="";
    loseDeliveryResponse=true;
    await expect(tenantWebhook(update)).rejects.toThrow();
    loseDeliveryResponse=false;
    await tenantWebhook(update);
    expect(sent).toHaveLength(1);
  });
  it("provides private onboarding and deduplicates control commands",async()=>{
    await tenantWebhook({update_id:1,message:{chat:{type:"private",id:1},from:{id:1},text:"/start"}});
    await tenantWebhook({update_id:1,message:{chat:{type:"private",id:1},from:{id:1},text:"/start"}});
    expect(sent).toHaveLength(1);expect(sent[0].chat_id).toBe("1");expect(sent[0]).toHaveProperty("reply_markup");
    expect((await db.query<{enabled:boolean}>("select * from tenant_accounts")).rows[0].enabled).toBe(false);
  });
  it("handles private control buttons only for the owning Telegram account",async()=>{
    await connect(1);await connect(2);
    await tenantWebhook({update_id:55,callback_query:{id:"callback",from:{id:1},message:{chat:{type:"private",id:1}},data:"tenant:pause"}});
    const rows=(await db.query<{owner_id:string;enabled:boolean}>("select owner_id,enabled from tenant_accounts order by owner_id")).rows;
    expect(rows).toEqual([{owner_id:"1",enabled:false},{owner_id:"2",enabled:true}]);
    await tenantWebhook({update_id:56,callback_query:{id:"spoof",from:{id:1},message:{chat:{type:"private",id:2}},data:"tenant:pause"}});
    expect((await db.query<{enabled:boolean}>("select enabled from tenant_accounts where owner_id='2'")).rows[0].enabled).toBe(true);
  });
  it("fails closed on storage failure and restricts the worker secret",async()=>{
    await connect(1);brokenStorage=true;expect((await request("/me")).status).toBe(503);
    expect((await nativeFetch(base+"/api/tenant-worker")).status).toBe(401);expect(sent).toEqual([]);
  });
  it("requires explicit consent and changes only the signed-in user's settings",async()=>{
    await connect(1,false);await connect(2);
    expect((await request("/settings",1,"PUT",{enabled:true,tone:"polite",language:"Amharic",owner_id:"2"})).status).toBe(400);
    expect((await request("/settings",1,"PUT",{enabled:true,tone:"polite",language:"Amharic",consent:true,owner_id:"2"})).status).toBe(200);
    const rows=(await db.query<{owner_id:string;tone:string;consent_at:string}>("select * from tenant_accounts order by owner_id")).rows;
    expect(rows[0].tone).toBe("polite");expect(rows[0].consent_at).not.toBeNull();expect(rows[1].tone).toBe("tone-2");
  });
  it("retains manual reply access after cleanup and blocks revoked rights",async()=>{
    await connect(1);await ingest(1,"1");await tenantDb("rpc/tenant_clear_history","POST",{p_owner:"1"});
    expect((await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"manual"})).status).toBe(200);
    expect(sent[0]).toMatchObject({business_connection_id:"c1",chat_id:"42",text:"manual"});
    revoked=true;expect((await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"blocked"})).status).toBe(403);expect(sent).toHaveLength(1);
  });
  it("runs the authenticated worker and removes expired copies without forgetting destinations",async()=>{
    await connect(1);await ingest(1,"1");
    const response=await nativeFetch(base+"/api/tenant-worker",{headers:{authorization:"Bearer "+"x".repeat(40)}});
    expect(response.status).toBe(200);expect(sent).toEqual([]);
    expect((await db.query("select ai_draft from tenant_messages")).rows).toEqual([{ai_draft:null}]);
    await db.exec("update tenant_messages set created_at=now()-interval '8 days'");
    await tenantDb("rpc/tenant_retention","POST",{});
    expect((await db.query("select * from tenant_messages")).rows).toHaveLength(0);
    expect((await db.query("select * from tenant_conversations")).rows).toHaveLength(1);
  });
  it("shows the specified owner's inbox to dashboard-token holders while protecting other accounts", async () => {
    vi.stubEnv("DASHBOARD_API_TOKEN","test-dashboard");
    await connect(457983864,false); await connect(2,false);
    await db.exec("insert into tenant_conversations(owner_id,connection_id,chat_id,ai_allowed) values ('457983864','c457983864','42',false),('2','c2','42',false)");
    const headers = {"x-dashboard-token":"test-dashboard"};
    const listing = await nativeFetch(base + "/api/agent/tenant-users?shared=1", {headers});
    expect(listing.status).toBe(200);
    const users = (await listing.json()).users;
    expect(users.map((user:{ownerId:string})=>user.ownerId)).toEqual(["457983864"]);
    expect((await nativeFetch(base + "/api/agent/tenant-inbox/457983864", {headers})).status).toBe(200);
    expect((await nativeFetch(base + "/api/agent/tenant-inbox/2", {headers})).status).toBe(403);
    expect((await nativeFetch(base + "/api/agent/tenant-inbox/457983864")).status).toBe(401);
  });
  it("allows dashboard-token writes only to the designated owner's verified conversations", async () => {
    vi.stubEnv("DASHBOARD_API_TOKEN","test-dashboard");
    await connect(457983864); await connect(2);
    const headers = {"x-dashboard-token":"test-dashboard","content-type":"application/json"};
    const call = (owner:string, action:string, method:string, body:unknown) => nativeFetch(base+`/api/agent/tenant-inbox/${owner}/${action}`, {method, headers, body:JSON.stringify(body)});
    const target = {connection:"c457983864",chat:"42"};
    expect((await call("2","reply","POST",{...target,text:"No"})).status).toBe(403);
    expect((await call("457983864","reply","POST",{...target,text:"Hello owner"})).status).toBe(200);
    expect(sent).toEqual([expect.objectContaining({business_connection_id:"c457983864",chat_id:"42",text:"Hello owner"})]);
    expect((await call("457983864","ai","PUT",{...target,allowed:false})).status).toBe(200);
    expect((await call("457983864","ai","PUT",{...target,allowed:true})).status).toBe(200);
    revoked=true;
    expect((await call("457983864","reply","POST",{...target,text:"Blocked"})).status).toBe(403);
    expect(sent).toHaveLength(1);
  });
  it("keeps old uncertain jobs visible even after many newer messages",async()=>{
    await connect(1);await ingest(1,"1");await db.exec("update tenant_jobs set status='uncertain' where update_id='1'");
    for(let n=2;n<25;n++)await ingest(1,String(n));
    const me=await(await request("/me",1)).json();expect(me.jobs.some((j:{update_id:string})=>j.update_id==="1")).toBe(true);
  });
  it("caps daily incoming storage independently of the reply budget",async()=>{
    await connect(1);await ingest(1,"1");await db.exec("update tenant_daily_usage set received=1000 where owner_id='1'");
    await ingest(1,"2");expect((await db.query("select * from tenant_messages")).rows).toHaveLength(1);
  });
  it("denies direct SQL access to anonymous and authenticated browser roles",async()=>{
    for(const role of ["anon","authenticated"]){await db.exec(`set role ${role}`);try{await expect(db.query("select * from tenant_messages")).rejects.toThrow(/permission denied/);await expect(db.query("select tenant_clear_history('1')")).rejects.toThrow(/permission denied/);}finally{await db.exec("reset role");}}
  });
});


describe("automatic reply activation",()=>{
  it("requires consent and an actual boolean, scoped to the signed-in user",async()=>{
    await connect(1,false);await connect(2,false);
    expect((await request("/automation",1,"PUT",{enabled:"true",consent:true})).status).toBe(400);
    expect((await request("/automation",1,"PUT",{enabled:true,consent:"true"})).status).toBe(400);
    const response=await request("/automation",1,"PUT",{enabled:true,consent:true,owner_id:"2"});
    expect(response.status).toBe(200);expect((await response.json()).account).toMatchObject({owner_id:"1",enabled:true});
    const rows=(await db.query<{owner_id:string;enabled:boolean}>("select owner_id,enabled from tenant_accounts order by owner_id")).rows;
    expect(rows).toEqual([{owner_id:"1",enabled:true},{owner_id:"2",enabled:false}]);
    expect((await request("/me")).status).toBe(200);
    expect((await(await request("/me")).json()).account.enabled).toBe(true);
  });
  it("reports missing connections and revoked permissions without granting consent",async()=>{
    await tenantDb("rpc/tenant_register","POST",{p_owner:"1"});
    let response=await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(response.status).toBe(409);expect((await response.json()).code).toBe("connection_required");
    await connect(1,false);revoked=true;
    response=await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(response.status).toBe(403);expect((await response.json()).code).toBe("reply_permission_required");
    expect((await(await request("/me")).json()).account).toMatchObject({enabled:false,consent_at:null});
  });
  it("checks AI and worker setup on both the new and legacy settings endpoints",async()=>{
    await connect(1,false);vi.mocked(isAiConfigured).mockReturnValue(false);
    let response=await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(response.status).toBe(503);expect((await response.json()).code).toBe("ai_not_configured");
    vi.mocked(isAiConfigured).mockReturnValue(true);vi.stubEnv("CRON_SECRET","short");
    response=await request("/settings",1,"PUT",{enabled:true,consent:true,tone:"friendly",language:"Amharic"});
    expect(response.status).toBe(503);expect((await response.json()).code).toBe("worker_not_configured");
    expect((await(await request("/me")).json()).account.enabled).toBe(false);
  });
  it("skips an unavailable old connection but still verifies the valid one",async()=>{
    await tenantDb("rpc/tenant_connect","POST",{p_owner:"1",p_connection:"expired",p_enabled:false,p_reply:false});
    unavailableConnections.add("expired");await connect(1,false);
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(200);
    await request("/automation",1,"PUT",{enabled:false});unavailableConnections.add("c1");
    const response=await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(response.status).toBe(503);expect((await response.json()).code).toBe("connection_check_failed");
    expect((await(await request("/me")).json()).account.enabled).toBe(false);
  });
  it("never reports success on connection-storage or account-write failures",async()=>{
    await connect(1,false);brokenConnectionWrites=true;
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(503);
    brokenConnectionWrites=false;brokenAccountWrites=true;
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(503);
    expect((await(await request("/me")).json()).account).toMatchObject({enabled:false,consent_at:null});
    expect(sent).toEqual([]);
  });
  it("pauses without AI, worker setup or live permissions and cancels only this user's jobs",async()=>{
    await connect(1);await connect(2);await ingest(1,"91");await ingest(2,"92");
    revoked=true;vi.mocked(isAiConfigured).mockReturnValue(false);vi.stubEnv("CRON_SECRET","");
    const response=await request("/automation",1,"PUT",{enabled:false});
    expect(response.status).toBe(200);expect((await response.json()).account.enabled).toBe(false);
    const jobs=(await db.query<{status:string}>("select status from tenant_jobs order by update_id")).rows;
    expect(jobs.map(j=>j.status)).toEqual(["cancelled","pending"]);
  });
  it("reports partial pause failures and cancels old jobs before enabling again",async()=>{
    await connect(1);await ingest(1,"93");brokenJobWrites=true;
    const response=await request("/automation",1,"PUT",{enabled:false});
    const result=await response.json();expect(result.account.enabled).toBe(false);expect(result.warning).toContain("cancellation could not be confirmed");
    expect((await request("/automation",1,"PUT",{enabled:true})).status).toBe(503);
    expect((await(await request("/me")).json()).account.enabled).toBe(false);
    brokenJobWrites=false;expect((await request("/automation",1,"PUT",{enabled:true})).status).toBe(200);
    expect((await db.query<{status:string}>("select status from tenant_jobs where update_id='93'")).rows[0].status).toBe("cancelled");
  });
  it("saves reply preferences without changing automation or requiring readiness",async()=>{
    await connect(1);vi.mocked(isAiConfigured).mockReturnValue(false);
    const response=await request("/settings",1,"PUT",{tone:"polite",language:"Amharic"});
    expect(response.status).toBe(200);expect((await response.json()).account).toMatchObject({enabled:true,tone:"polite",language:"Amharic"});
  });
  it("detects missing automatic delivery storage before enabling an account", async () => {
    await connect(1, false);
    await db.exec("alter table tenant_conversations rename column auto_send_since to unavailable_since");
    try {
      await tenantControls("1", "/enable");
      expect(sent[0].text).toContain("20261208000000_tenant_auto_send.sql");
      const profile = await (await request("/me")).json();
      expect(profile.draftStorageReady).toBe(false);
      expect(profile.account.enabled).toBe(false);
    } finally {
      await db.exec("alter table tenant_conversations rename column unavailable_since to auto_send_since");
    }
  });
  it("identifies the missing draft migration for Telegram commands and buttons", async () => {
    await connect(1, false);
    await db.exec("alter table tenant_messages rename column ai_draft to unavailable_draft");
    try {
      await tenantControls("1", "/enable");
      await tenantWebhook({update_id:202,callback_query:{id:"enable",from:{id:1},message:{chat:{type:"private",id:1}},data:"tenant:enable"}});
      expect(sent).toHaveLength(2);
      for (const reply of sent) expect(reply.text).toContain("20261207000000_tenant_reply_drafts.sql");
      expect((await (await request("/me")).json()).account.enabled).toBe(false);
    } finally {
      await db.exec("alter table tenant_messages rename column unavailable_draft to ai_draft");
    }
    await tenantControls("1", "/enable");
    expect(sent[2].text).toContain("Automatic replies enabled");
  });
  it("uses the same activation checks in Telegram commands and private buttons",async()=>{
    await connect(1,false);vi.mocked(isAiConfigured).mockReturnValue(false);
    await tenantControls("1","/enable");expect(String(sent[0].text)).toContain("Add your own Gemini API key");
    expect((await(await request("/me")).json()).account.enabled).toBe(false);
    vi.mocked(isAiConfigured).mockReturnValue(true);
    await tenantWebhook({update_id:201,callback_query:{id:"enable",from:{id:1},message:{chat:{type:"private",id:1}},data:"tenant:enable"}});
    expect(String(sent[1].text)).toContain("Automatic replies enabled");
    expect((await(await request("/me")).json()).account.enabled).toBe(true);
  });
  it("processes a new selected message after activation through the worker",async()=>{
    await connect(1,false);await connect(2,false);
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(200);
    await allowFixtureChat(1);
    for(const id of [1,2])await tenantWebhook({update_id:300+id,business_message:{business_connection_id:"c"+id,chat:{type:"private",id:42},from:{id:42},message_id:301,text:"A new private message"}});
    await db.exec("update tenant_jobs set available_at=now()-interval '1 second'");
    const response=await nativeFetch(base+"/api/tenant-worker",{headers:{authorization:"Bearer "+"x".repeat(40)}});
    expect(response.status).toBe(200);expect((await response.json()).processed).toBe(1);
    expect(sent).toEqual([expect.objectContaining({business_connection_id:"c1",chat_id:"42",text:"Test reply"})]);
    const history = await (await request("/messages?connection=c1&chat=42")).json();
    expect(history.messages[0]).toMatchObject({ direction: "incoming", ai_draft: null });

  });
});


describe("personal Gemini credentials", () => {
  it("verifies and replaces encrypted keys per owner and uses the replacement for replies", async () => {
    vi.stubEnv("APP_ENCRYPTION_KEY", "a".repeat(40));
    await connect(1); await connect(2);
    const first = "synthetic.first-key-for-testing";
    const replacement = "synthetic.second-key-for-testing";
    const save = (apiKey: string) => request("/ai-key", 1, "PUT", {apiKey});
    expect((await save(first)).status).toBe(200);
    expect((await save(replacement)).status).toBe(200);
    geminiStatus = 403;
    const denied = await save("synthetic.unusable-key-for-testing");
    expect(denied.status).toBe(400);
    expect(await denied.text()).not.toContain("private provider detail");
    expect((await (await request("/ai-key", 2)).json()).configured).toBe(false);
    const response = await (await request("/ai-key", 1)).json();
    expect(response).toEqual({ok:true, configured:true, canSave:true, model:"gemini-3.5-flash-lite"});
    const rows = (await db.query("select secret_ciphertext from tenant_ai_credentials where owner_id='1'")).rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("synthetic");
    await ingest(1,"874");
    await processTenantJob(await claim());
    expect(generateReply).toHaveBeenCalledWith(expect.anything(), {provider:"gemini", model:response.model, apiKey:replacement, fallbackEnabled:false});
    expect((await request("/ai-key", 1, "DELETE")).status).toBe(200);
    expect((await (await request("/ai-key", 1)).json()).configured).toBe(false);
  });
  it("identifies missing encryption setup and malformed keys", async () => {
    vi.stubEnv("APP_ENCRYPTION_KEY","");
    await connect(1);
    expect((await (await request("/ai-key")).json()).canSave).toBe(false);
    expect((await request("/ai-key",1,"PUT",{apiKey:"incomplete"})).status).toBe(400);
    const unavailable=await request("/ai-key",1,"PUT",{apiKey:"synthetic.test-key"});
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toContain("APP_ENCRYPTION_KEY");
  });
});

describe("private /dashboard flow",()=>{
  it("opens a fresh signed-in account without implicitly enabling processing",async()=>{
    const result=await request("/me");expect(result.status).toBe(200);
    expect((await result.json()).account).toMatchObject({owner_id:"1",enabled:false,consent_at:null});
    expect((await db.query("select * from tenant_connections")).rows).toHaveLength(0);
    expect((await db.query("select * from tenant_messages")).rows).toHaveLength(0);
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(409);
    await nativeFetch(base+"/api/user/me",{headers:{"x-owner-id":"2"}});
    expect((await db.query("select * from tenant_accounts")).rows).toHaveLength(1);
  });
  it("shows saved status and a signed-in Mini App button from /dashboard",async()=>{
    await connect(1);
    await tenantWebhook({update_id:500,message:{chat:{type:"private",id:1},from:{id:1},text:"/dashboard@TestBot"}});
    expect(sent[0]).toMatchObject({chat_id:"1",text:expect.stringContaining("Automatic replies: on"),reply_markup:{inline_keyboard:expect.arrayContaining([
      [{text:"Open my dashboard",web_app:{url:"https://app.test/dashboard"}}],
      [{text:"Pause automatic replies",callback_data:"tenant:pause"}]
    ])}});
    expect(JSON.stringify(sent[0])).not.toContain('tenant:enable');
  });
  it("offers working Telegram controls with honest guidance when no web URL exists",async()=>{
    vi.stubEnv("APP_BASE_URL","");await connect(1,false);
    await tenantControls("1","/dashboard");
    expect(sent[0].text).toContain("web dashboard URL is not configured");
    expect(sent[0].text).toContain("configured AI provider");
    expect(JSON.stringify(sent[0])).not.toContain('web_app');
    expect(JSON.stringify(sent[0])).toContain('tenant:enable');
    await tenantWebhook({update_id:501,callback_query:{id:"enable-from-dashboard",from:{id:1},message:{chat:{type:"private",id:1}},data:"tenant:enable"}});
    await tenantControls("1","/dashboard");
    expect(sent[2].text).toContain("Automatic replies: on");
  });
});


describe("automatic webhook worker",()=>{
  const incoming=(id=601,owner=1)=>({update_id:id,business_message:{business_connection_id:"c"+owner,chat:{type:"private",id:42},from:{id:42},message_id:id,text:"A private incoming message"}});
  const webhook=(body:unknown,secret="webhook-secret")=>nativeFetch(base+"/api/telegram/webhook",{method:"POST",headers:{"content-type":"application/json","x-telegram-bot-api-secret-token":secret},body:JSON.stringify(body)});
  const finish=()=>Promise.all(vi.mocked(waitUntil).mock.calls.map(call=>call[0]));
  it("enables existing chats on account activation and delivers only new messages", async () => {
    vi.stubEnv("TENANT_WORKER_MODE","webhook");
    await connect(1,false); await connect(2,false);
    await db.exec("insert into tenant_conversations(owner_id,connection_id,chat_id,ai_allowed) values ('1','c1','42',false),('2','c2','42',false)");
    const activated = await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(activated.status).toBe(200);
    expect((await db.query("select owner_id,ai_allowed from tenant_conversations order by owner_id")).rows).toEqual([
      {owner_id:"1",ai_allowed:true},{owner_id:"2",ai_allowed:false}
    ]);
    expect(sent).toEqual([]);
    expect((await webhook(incoming())).status).toBe(200);
    await finish();
    expect(sent.map(entry=>entry.text)).toEqual(["Test reply"]);
  });
  it("preserves a chat pause across account pause and resume", async () => {
    await connect(1);
    expect((await request("/inbox/ai",1,"PUT",{connection:"c1",chat:"42",allowed:false})).status).toBe(200);
    expect((await request("/automation",1,"PUT",{enabled:false})).status).toBe(200);
    expect((await request("/automation",1,"PUT",{enabled:true})).status).toBe(200);
    expect(await tenantWebhook(incoming())).toBe(false);
    expect((await db.query("select ai_allowed from tenant_conversations")).rows).toEqual([{ai_allowed:false}]);
  });
  it("recovers from a temporary Telegram lookup failure before delivering once", async () => {
    await connect(1);
    vi.mocked(fetch).mockResolvedValueOnce(json({ok:false},503));
    expect(await tenantWebhook(incoming())).toBe(true);
    await db.exec("update tenant_jobs set available_at=now()");
    await processTenantJob(await claim());
    expect(sent.map(message => message.text)).toEqual(["Test reply"]);
  });
  it("pages through the owner inbox and older messages with stable boundaries", async () => {
    vi.stubEnv("DASHBOARD_API_TOKEN","test-dashboard");
    await connect(457983864);
    await db.exec(`
      insert into tenant_conversations(owner_id,connection_id,chat_id,last_at)
      select '457983864','c457983864',n::text,now()-interval '1 day' from generate_series(100,150) n;
      insert into tenant_messages(owner_id,connection_id,chat_id,direction,body)
      select '457983864','c457983864','42','incoming','body-'||n from generate_series(1,52) n;`);
    const get = (suffix:string) => nativeFetch(base+"/api/agent/tenant-inbox/457983864"+suffix,{headers:{"x-dashboard-token":"test-dashboard"}});
    const first = await (await get("")).json();
    const second = await (await get("?offset="+first.nextOffset)).json();
    expect(first.conversations).toHaveLength(50);
    expect(second.conversations).toHaveLength(2);
    expect(new Set([...first.conversations,...second.conversations].map(c=>c.chat_id)).size).toBe(52);
    const path = "/messages?connection=c457983864&chat=42";
    const recent = await (await get(path)).json();
    const older = await (await get(path+"&before="+recent.nextBefore)).json();
    expect(recent.messages[0].body).toBe("body-3");
    expect(older.messages.map((m:{body:string})=>m.body)).toEqual(["body-1","body-2"]);
    expect(older.nextBefore).toBeNull();
    expect((await get(path+"&before=bad")).status).toBe(400);
    expect((await get("?offset=-1")).status).toBe(400);
  });
  it("automatically allows and replies to a new chat for an opted-in account", async () => {
    vi.stubEnv("TENANT_WORKER_MODE", "webhook"); await connect(1, true, false);
    expect((await webhook(incoming())).status).toBe(200);
    await finish();
    expect(sent).toHaveLength(1);
    expect((await db.query("select ai_allowed from tenant_conversations where chat_id='42'")).rows).toEqual([{ai_allowed:true}]);
  });
  it("accepts Telegram legacy reply permission and preserves a manually paused chat", async () => {
    vi.stubEnv("TENANT_WORKER_MODE", "webhook"); await connect(1, true, false);
    legacyRights = true;
    const connection = await request("/connections/refresh", 1, "POST");
    expect((await connection.json()).verified).toBe(1);
    await webhook(incoming()); await finish();
    expect(sent).toHaveLength(1);
    expect((await request("/inbox/ai",1,"PUT",{connection:"c1",chat:"42",allowed:false})).status).toBe(200);
    await webhook(incoming(602)); await finish();
    expect(sent).toHaveLength(1);
  });
  it("recognizes a legacy reply permission when Telegram returns an incomplete rights object", async () => {
    await connect(457983864);
    vi.stubEnv("DASHBOARD_API_TOKEN","test-dashboard");
    legacyRights=true; partialRights=true;
    const response = await nativeFetch(base + "/api/agent/tenant-inbox/457983864/reply", {
      method:"POST", headers:{"content-type":"application/json","x-dashboard-token":"test-dashboard"},
      body:JSON.stringify({connection:"c457983864",chat:"42",text:"Hello"})
    });
    expect(response.status).toBe(200);
    expect(sent).toEqual([expect.objectContaining({business_connection_id:"c457983864",chat_id:"42",text:"Hello"})]);
  });
  it("keeps ingesting when the contact-label migration is missing", async () => {
    await connect(1);
    missingResource = "tenant_ingest_with_contact";
    expect(await tenantWebhook(incoming())).toBe(true);
    expect((await (await request("/inbox")).json()).conversations[0]).toMatchObject({
      chat_id: "42", last_message: "A private incoming message"
    });
  });
  it("reports unavailable draft storage and leaves pending work intact", async () => {
    await connect(1);
    await ingest(1, "601");
    missingResource = "tenant_messages";
    expect((await (await request("/me")).json()).draftStorageReady).toBe(false);
    expect((await request("/automation", 1, "PUT", { enabled: true })).status).toBe(503);
    const response = await nativeFetch(base + "/api/tenant-worker", { headers: { authorization: "Bearer " + "x".repeat(40) } });
    expect(response.status).toBe(503);
    expect((await db.query("select status from tenant_jobs where update_id='601'")).rows).toEqual([{ status: "pending" }]);
  });
  it("lists only shared accounts and enforces revocation when opening their messages", async () => {
    vi.stubEnv("DASHBOARD_API_TOKEN","admin-inbox-test");
    const headers = { "x-dashboard-token": "admin-inbox-test" };
    await connect(1); await connect(2); await ingest(1,"601");
    await request("/admin-inbox-access",1,"PUT",{enabled:true,confirmed:true});
    const users = await nativeFetch(base + "/api/agent/tenant-users?shared=1", {headers});
    expect((await users.json()).users).toEqual([expect.objectContaining({ownerId:"1",ownerLabel:"@owner_one"})]);
    const profileCalls = vi.mocked(fetch).mock.calls.filter(([url])=>String(url).endsWith("/getChat"));
    expect(profileCalls.some(([,init])=>JSON.parse(String(init?.body)).chat_id==="2")).toBe(false);
    await request("/admin-inbox-access",2,"PUT",{enabled:true,confirmed:true});
    const refreshed = await (await nativeFetch(base + "/api/agent/tenant-users?shared=1", {headers})).json();
    expect(refreshed.users).toContainEqual(expect.objectContaining({ownerId:"2",ownerLabel:"Display Name"}));
    await db.query("update tenant_conversations set contact_label='@contact_one' where owner_id='1'");
    const inbox = await (await nativeFetch(base + "/api/agent/tenant-inbox/1",{headers})).json();
    expect(inbox.conversations).toEqual([expect.objectContaining({chat_id:"42", contact_label:"@contact_one"})]);
    const thread = base + "/api/agent/tenant-inbox/1/messages?connection=c1&chat=42";
    expect((await (await nativeFetch(thread,{headers})).json()).messages[0].body).toBe("private-for-1");
    await request("/admin-inbox-access",1,"PUT",{enabled:false});
    expect((await nativeFetch(thread,{headers})).status).toBe(403);
  });
  it("shows a Telegram username only in the inbox of the owning account", async () => {
    await connect(1);
    await connect(2);
    const update = incoming();
    await tenantWebhook({ ...update, business_message: {
      ...update.business_message,
      chat: { ...update.business_message.chat, username: "telegram_contact", first_name: "Contact" }
    } });
    await tenantWebhook({ ...update, business_message: {
      ...update.business_message,
      chat: { ...update.business_message.chat, username: "redelivery" }
    } });
    const ownerInbox = await (await request("/inbox", 1)).json();
    const otherInbox = await (await request("/inbox", 2)).json();
    expect(ownerInbox.conversations[0]).toMatchObject({ chat_id: "42", contact_label: "@telegram_contact" });
    expect(otherInbox.conversations).not.toContainEqual(expect.objectContaining({ contact_label: "@telegram_contact" }));
    await tenantWebhook({ ...incoming(602), business_message: {
      ...incoming(602).business_message,
      chat: { ...update.business_message.chat, first_name: "Display", last_name: "Name" }
    } });
    expect((await (await request("/inbox", 1)).json()).conversations[0].contact_label).toBe("Display Name");
  });
  it("enables by default without CRON_SECRET and drafts after webhook acknowledgement",async()=>{
    vi.stubEnv("TENANT_WORKER_MODE","");vi.stubEnv("CRON_SECRET","");vi.stubEnv("TENANT_DAILY_REPLY_LIMIT","1");await connect(1,false);
    const enabled=await request("/automation",1,"PUT",{enabled:true,consent:true});expect(enabled.status).toBe(200);
    await allowFixtureChat(1);
    let release!:()=>void;delayGate=new Promise(resolve=>{release=resolve;});
    const result=await webhook(incoming());expect(result.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);expect(sent).toEqual([]);
    release();await finish();
    expect(sent).toEqual([expect.objectContaining({business_connection_id:"c1",chat_id:"42",text:"Test reply"})]);
    const history = await (await request("/messages?connection=c1&chat=42")).json();
    expect(history.messages[0]).toMatchObject({ direction: "incoming", ai_draft: null });
    expect((await db.query<{status:string}>("select status from tenant_jobs where update_id='601'")).rows[0].status).toBe("sent");
    expect((await nativeFetch(base+"/api/tenant-worker")).status).toBe(401);
  });
  it("retains explicit external mode and rejects invalid configuration",async()=>{
    await connect(1,false);vi.stubEnv("CRON_SECRET","");
    expect((await request("/automation",1,"PUT",{enabled:true,consent:true})).status).toBe(503);
    vi.stubEnv("TENANT_WORKER_MODE","invalid");
    const result=await request("/automation",1,"PUT",{enabled:true,consent:true});
    expect(result.status).toBe(503);expect((await result.json()).code).toBe("worker_mode_invalid");
    expect(waitUntil).not.toHaveBeenCalled();
  });
  it("does not schedule work for untrusted webhooks, paused accounts, or unconsented users",async()=>{
    vi.stubEnv("TENANT_WORKER_MODE","webhook");await connect(1,false);
    expect((await webhook(incoming(),"wrong")).status).toBe(401);
    expect((await webhook(incoming())).status).toBe(200);
    await connect(1);await request("/automation",1,"PUT",{enabled:false});
    expect((await webhook(incoming(602))).status).toBe(200);
    expect(waitUntil).not.toHaveBeenCalled();expect(sent).toEqual([]);
  });
  it("deduplicates concurrent deliveries and processes independent users",async()=>{
    vi.stubEnv("TENANT_WORKER_MODE","webhook");await connect(1);await connect(2);
    const responses=await Promise.all([webhook(incoming()),webhook(incoming()),webhook(incoming(602,2))]);
    expect(responses.every(r=>r.ok)).toBe(true);await finish();
    expect(sent).toHaveLength(2);
    expect((await db.query("select * from tenant_jobs where status='sent'")).rows).toHaveLength(2);
  });
  it("continues through several queued messages in the same conversation",async()=>{
    vi.stubEnv("TENANT_WORKER_MODE","webhook");await connect(1);
    await Promise.all([webhook(incoming(601)),webhook(incoming(602)),webhook(incoming(603))]);await finish();
    expect(sent).toHaveLength(3);expect((await db.query("select * from tenant_jobs where status='sent'")).rows).toHaveLength(3);
  });
  it.each(["pause","revoke","cleanup"])("stops background delivery after %s during the delay",async action=>{
    vi.stubEnv("TENANT_WORKER_MODE","webhook");await connect(1);
    let release!:()=>void;delayGate=new Promise(resolve=>{release=resolve;});
    await webhook(incoming());
    if(action==="pause")await request("/automation",1,"PUT",{enabled:false});
    else if(action==="revoke")revoked=true;
    else await request("/history",1,"DELETE",undefined,{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"});
    release();await finish();expect(sent).toEqual([]);
    expect((await db.query("select * from tenant_conversations")).rows).toHaveLength(1);
  });
  it("acknowledges committed ingestion and processes the job when the follow-up lookup fails", async () => {
    vi.stubEnv("TENANT_WORKER_MODE", "webhook");
    await connect(1);
    failQueueLookup = true;
    expect((await webhook(incoming())).status).toBe(200);
    await finish();
    expect((await db.query("select status from tenant_jobs where update_id='601'")).rows).toEqual([{ status: "sent" }]);
    expect((await db.query("select id from tenant_messages where direction='incoming'")).rows).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
  it("fails closed when durable ingestion fails",async()=>{
    vi.stubEnv("TENANT_WORKER_MODE","webhook");await connect(1);brokenStorage=true;
    expect((await webhook(incoming())).status).toBe(503);expect(waitUntil).not.toHaveBeenCalled();expect(sent).toEqual([]);
  });
  it("records a failed job independently when its processing deadline expires",async()=>{
    await connect(1);await ingest(1,"701");const job=await claim();
    await withOperationDeadline(0,async()=>{await new Promise(resolve=>setTimeout(resolve,5));await processTenantJob(job);});
    expect(sent).toEqual([]);expect((await db.query<{status:string}>("select status from tenant_jobs where update_id='701'")).rows[0].status).toBe("failed");
  });
});


describe("private workspace inbox",()=>{
  it("returns bounded previews, searches across pages, and never joins another owner's messages",async()=>{
    await connect(1);await connect(2);await ingest(1,"1");await ingest(2,"2");
    await db.exec("insert into tenant_conversations(owner_id,connection_id,chat_id,last_at) select '1','c1',n::text,now()-interval '1 day' from generate_series(1000,1100) n");
    const first=await(await request("/inbox")).json();
    expect(first.conversations).toHaveLength(100);expect(first.hasMore).toBe(true);expect(first.nextOffset).toBe(100);
    expect(first.conversations[0]).toMatchObject({chat_id:"42",last_message:"private-for-1"});
    expect(JSON.stringify(first)).not.toContain("private-for-2");
    const second=await(await request("/inbox?offset=100")).json();expect(second.conversations).toHaveLength(2);expect(second.hasMore).toBe(false);
    const search=await(await request("/inbox?q=1100")).json();expect(search.conversations.map((c:{chat_id:string})=>c.chat_id)).toEqual(["1100"]);
    expect((await request("/inbox?q=42%26owner_id%3Deq.2")).status).toBe(400);
    expect((await request("/inbox?offset=-1")).status).toBe(400);
  });
  it("keeps identical chat IDs separate across two Business connections owned by the same user",async()=>{
    await connect(1);await ingest(1,"1");
    await tenantDb("rpc/tenant_connect","POST",{p_owner:"1",p_connection:"c01",p_enabled:true,p_reply:true});
    await tenantDb("rpc/tenant_ingest","POST",{p_update:"2",p_connection:"c01",p_chat:"42",p_text:"second connection only",p_telegram:2});
    const inbox=await(await request("/inbox?q=42")).json();expect(inbox.conversations).toHaveLength(2);
    expect(inbox.conversations).toEqual(expect.arrayContaining([expect.objectContaining({connection_id:"c1",last_message:"private-for-1"}),expect.objectContaining({connection_id:"c01",last_message:"second connection only"})]));
    const view=await(await request("/messages?connection=c01&chat=42")).json();expect(view.messages.map((m:{body:string})=>m.body)).toEqual(["second connection only"]);
    const reply=await request("/reply",1,"POST",{connection:"c01",chat:"42",text:"Second connection"});expect(reply.status).toBe(200);expect(sent).toEqual([expect.objectContaining({business_connection_id:"c01",chat_id:"42"})]);
  });
  it("paginates message IDs without repeating or skipping entries when new messages arrive",async()=>{
    await connect(1);await ingest(1,"1");
    await db.exec("insert into tenant_messages(owner_id,connection_id,chat_id,direction,body) select '1','c1','42','incoming','message-'||n from generate_series(1,104) n");
    const page=await(await request("/messages?connection=c1&chat=42")).json();expect(page.messages).toHaveLength(100);expect(page.hasMore).toBe(true);
    await ingest(1,"999");
    const older=await(await request(`/messages?connection=c1&chat=42&before=${page.nextBefore}`)).json();expect(older.messages).toHaveLength(5);expect(older.hasMore).toBe(false);
    const ids=[...older.messages,...page.messages].map((m:{id:number})=>m.id);expect(new Set(ids).size).toBe(105);expect(ids).toEqual([...ids].sort((a,b)=>a-b));
    expect((await request("/messages?connection=c1&chat=42&before=bad")).status).toBe(400);
    expect((await request("/messages?connection=c1&chat=42&limit=10000")).status).toBe(400);
  });
  it("cleanup removes previews and history but leaves owned conversations replyable while auto-reply is paused",async()=>{
    await connect(1);await ingest(1,"1");
    const result=await(await request("/history",1,"DELETE",undefined,{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"})).json();expect(result.deletedCount).toBe(1);
    const inbox=await(await request("/inbox")).json();expect(inbox.conversations).toHaveLength(1);expect(inbox.conversations[0].last_message).toBeNull();
    expect((await(await request("/messages?connection=c1&chat=42")).json()).messages).toEqual([]);
    await db.exec("update tenant_accounts set enabled=false where owner_id='1'");
    const reply=await(await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"After cleanup"})).json();
    expect(reply).toMatchObject({sent:true,stored:true,message:{body:"After cleanup",direction:"outgoing"}});expect(sent).toHaveLength(1);
  });
  it("reports successful delivery even when storing the outgoing copy fails",async()=>{
    await connect(1);await ingest(1,"1");brokenMessageWrites=true;
    const reply=await(await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"Only once"})).json();
    expect(reply).toMatchObject({sent:true,stored:false,message:null});expect(sent).toHaveLength(1);
  });
  it("fails closed on storage errors without sending or claiming cleanup",async()=>{
    await connect(1);await ingest(1,"1");brokenStorage=true;
    expect((await request("/inbox")).status).toBe(503);
    expect((await request("/messages?connection=c1&chat=42")).status).toBe(503);
    expect((await request("/history",1,"DELETE",undefined,{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"})).status).toBe(503);
    expect((await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"No"})).status).toBe(503);expect(sent).toEqual([]);
    expect((await db.query("select * from tenant_messages")).rows).toHaveLength(1);
  });
  it("requires signed identity for every inbox action",async()=>{
    for(const [path,method] of [["/inbox","GET"],["/messages?connection=c1&chat=42","GET"],["/history","DELETE"],["/reply","POST"]]){
      const response=await nativeFetch(base+"/api/user"+path,{method,headers:{"x-owner-id":"1"}});expect(response.status).toBe(401);
    }
    expect(sent).toEqual([]);
  });
});

describe("per-conversation AI consent", () => {
  const mode = (allowed: boolean, chat = "42", connection = "c1", who = 1) =>
    request("/inbox/ai", who, "PUT", { connection, chat, allowed });
  const incoming = (update: number, body: string, chat = "42", connection = "c1") =>
    tenantWebhook({update_id: update, business_message: {business_connection_id: connection, chat: {id: Number(chat), type: "private"}, from: {id: Number(chat)}, message_id: update, text: body}});

  it("lets a new user choose a manual inbox without consenting to AI, then stop collection", async () => {
    await connect(1, false);
    await incoming(1100, "before storage consent");
    expect((await db.query("select * from tenant_messages")).rows).toHaveLength(0);
    expect((await request("/manual-inbox", 1, "PUT", {enabled: true})).status).toBe(200);
    expect(await incoming(1101, "manual message")).toBe(false);
    expect((await (await request("/inbox")).json()).conversations[0]).toMatchObject({ai_allowed:false,last_message:"manual message"});
    expect((await (await request("/me")).json()).account).toMatchObject({consent_at:null,enabled:false});
    expect((await mode(true)).status).toBe(409);
    expect((await request("/reply", 1, "POST", {connection:"c1",chat:"42",text:"Typed by owner"})).status).toBe(200);
    expect((await request("/manual-inbox", 1, "PUT", {enabled:false})).status).toBe(200);
    await incoming(1102, "after stopping storage");
    expect((await db.query("select * from tenant_messages")).rows).toHaveLength(2);
    expect(generateReply).not.toHaveBeenCalled();
    expect(sent.map(m => m.text)).toEqual(["Typed by owner"]);
  });

  it("defaults to manual, answers only new allowed messages and excludes manual text from the prompt", async () => {
    await connect(1, true, false);
    await db.query("insert into tenant_conversations(owner_id,connection_id,chat_id,ai_allowed) values('1','c1','42',false)");
    expect(await incoming(1200, "private manual inbound")).toBe(false);
    await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"private human response"});
    expect((await mode(true)).status).toBe(200);
    expect(await incoming(1200, "private manual inbound")).toBe(false); // Telegram redelivery
    expect(await incoming(1201, "approved incoming")).toBe(true);
    await db.exec("update tenant_jobs set available_at=now()");
    await processTenantJob(await claim());
    expect(generateReply).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(generateReply).mock.calls[0][0];
    expect(prompt.incomingText).toBe("approved incoming");
    expect(prompt.recentContext).toBe("");
    expect(sent.map(m => m.text)).toEqual(["private human response", "Test reply"]);
    expect(await claim()).toBeUndefined();
    await request("/history",1,"DELETE",undefined,{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"});
    expect((await (await request("/inbox")).json()).conversations[0]).toMatchObject({ai_allowed:true,last_message:null});
    await request("/automation",1,"PUT",{enabled:false});
    expect(await incoming(1202, "global pause")).toBe(false);
  });

  it("isolates the choice across owners, Business connections and contacts sharing an account", async () => {
    await connect(1, true, false); await connect(2, true, false);
    await tenantDb("rpc/tenant_connect","POST",{p_owner:"1",p_connection:"c01",p_enabled:true,p_reply:true});
    await db.exec("insert into tenant_conversations(owner_id,connection_id,chat_id,ai_allowed) values ('1','c1','42',false),('1','c1','99',false),('1','c01','42',false),('2','c2','42',false)");
    await incoming(1210,"first"); await incoming(1211,"second","99");
    await incoming(1212,"second connection","42","c01"); await incoming(1213,"other owner","42","c2");
    expect((await mode(true,"42","c2")).status).toBe(404);
    expect((await mode(true,"404")).status).toBe(404);
    expect((await mode(true)).status).toBe(200);
    expect(await incoming(1214,"eligible")).toBe(true);
    expect(await incoming(1215,"manual","99")).toBe(false);
    expect(await incoming(1216,"manual","42","c01")).toBe(false);
    expect(await incoming(1217,"manual","42","c2")).toBe(false);
    revoked=true;
    expect((await mode(true,"99")).status).toBe(403);
    expect((await mode(false)).status).toBe(200);
    expect((await request("/reply",1,"POST",{connection:"c1",chat:"42",text:"unauthorized"})).status).toBe(403);
    expect((await db.query("select * from tenant_jobs where status='pending'")).rows).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it("cancels pending and claimed jobs, even if AI is immediately allowed again", async () => {
    await connect(1); await ingest(1,"1301"); await ingest(1,"1302");
    const claimed = await claim();
    await mode(false); await mode(true);
    await processTenantJob(claimed);
    expect(generateReply).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    expect((await db.query("select * from tenant_jobs where status='cancelled'")).rows).toHaveLength(2);
    expect((await db.query("select used from tenant_daily_usage where owner_id='1'")).rows).toEqual([{used:0}]);
    await ingest(1,"1303");
    vi.mocked(generateReply).mockImplementationOnce(async () => {
      await mode(false); await mode(true); return "Already generated";
    });
    await processTenantJob(await claim());
    expect(generateReply).toHaveBeenCalledTimes(1); expect(sent).toEqual([]);
  });

  it("rolls back the permission change when cancellation fails and rejects unsigned or malformed changes", async () => {
    await connect(1); await ingest(1,"1401");
    await db.exec(`create function public.block_test_cancel() returns trigger language plpgsql as $$ begin raise exception 'simulated write failure'; end $$;
      create trigger block_test_cancel before update on tenant_jobs for each row execute function public.block_test_cancel();`);
    try {
      expect((await mode(false)).status).toBe(503);
      expect((await (await request("/inbox")).json()).conversations[0].ai_allowed).toBe(true);
    } finally { await db.exec("drop trigger block_test_cancel on tenant_jobs; drop function public.block_test_cancel()"); }
    expect((await request("/inbox/ai",1,"PUT",{connection:"c1",chat:"42",allowed:"false"})).status).toBe(400);
    expect((await nativeFetch(base+"/api/user/inbox/ai",{method:"PUT",headers:{"x-owner-id":"1"}})).status).toBe(401);
    for(const role of ["anon","authenticated"]){
      await db.exec(`set role ${role}`);
      try { await expect(db.query("select tenant_set_chat_ai('1','c1','42',true)")).rejects.toThrow(/permission denied/); }
      finally { await db.exec("reset role"); }
    }
  });
});


describe("incomplete database setup",()=>{
  it("returns an actionable migration error when the chat permission function is missing",async()=>{
    await connect(1);missingResource="tenant_set_chat_ai";
    const response=await request("/inbox/ai",1,"PUT",{connection:"c1",chat:"42",allowed:false});
    expect(response.status).toBe(503);
    const result=await response.json();
    expect(result).toMatchObject({code:"tenant_schema_required",migration:"20261105010000_tenant_chat_ai.sql"});
    expect(result.error).toContain("database needs an update");
    expect(JSON.stringify(result)).not.toContain("Private database details");
    expect(sent).toEqual([]);
  });
});
