/**
 * Bot API 10.4 Native HTML Message Widget for Foodwho live order cards.
 *
 * Telegram Widgets constraints (core.telegram.org/bots/widgets):
 * - Single self-contained HTML doc with inline CSS + JS
 * - Raw HTML <= 32,768 bytes, zlib (level 9) compressed <= 4,096 bytes
 * - QuickJS local sandbox with ZERO network access (no fetch/XHR/WS)
 * - Read-only mutable state via TelegramWidget.chatData (<= 1,024 bytes)
 * - Actions via TelegramWidget.request(payload) -> Bot widget_query (15s timeout)
 * - External Mini App launch via TelegramWidget.openTelegramLink(url) synchronously in tap handler
 */

export const WIDGET_MAX_RAW_BYTES = 32_768
export const WIDGET_MAX_ZLIB_BYTES = 4_096
export const WIDGET_MAX_STATE_BYTES = 1_024

export const ACTION_TO_SHORT: Record<string, string> = {
  start_buying: 'sb',
  mark_bought: 'mb',
  arrived: 'ar',
  picked_up: 'pu',
  settle: 'se',
  cancel: 'ca',
  decline: 'dl',
  runner_released: 'rr',
}

export const SHORT_TO_ACTION: Record<string, string> = Object.fromEntries(
  Object.entries(ACTION_TO_SHORT).map(([k, v]) => [v, k]),
)

export type OrderWidgetState = {
  v: 1
  id: string
  r: 'b' | 'r'
  l: 'zh' | 'en'
  s: string
  st: string
  it: string
  q: number
  p: number | null
  e: number | null
  f: number
  cp: string
  pk: string | null
  nt: string | null
  a: string[]
  u: string
}

function clip(s: string | null | undefined, max: number): string {
  if (!s) return ''
  const clean = s.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(1, max - 1))}…`
}

const ENC = new TextEncoder()

/**
 * Serialize OrderWidgetState guaranteed <= 1,024 UTF-8 bytes even with CJK text.
 */
export function encodeOrderWidgetState(input: {
  orderId: string
  role: 'buyer' | 'runner'
  lang: string
  status: string
  storeOrTitle: string
  itemText: string | null
  qty: number
  priceActual: number | null
  priceEst: number | null
  fee: number
  counterparty: string
  pickupPoint: string | null
  latestNote: string | null
  nextActions: string[]
  openUrl: string
}): string {
  const base: OrderWidgetState = {
    v: 1,
    id: input.orderId,
    r: input.role === 'runner' ? 'r' : 'b',
    l: input.lang === 'en' ? 'en' : 'zh',
    s: input.status,
    st: clip(input.storeOrTitle, 26),
    it: clip(input.itemText, 34),
    q: Math.max(1, input.qty || 1),
    p: input.priceActual,
    e: input.priceEst,
    f: input.fee,
    cp: clip(input.counterparty, 14),
    pk: input.pickupPoint ? clip(input.pickupPoint, 18) : null,
    nt: input.latestNote ? clip(input.latestNote, 36) : null,
    a: input.nextActions.map((act) => ACTION_TO_SHORT[act]).filter(Boolean),
    u: input.openUrl,
  }

  let json = JSON.stringify(base)
  if (ENC.encode(json).length <= WIDGET_MAX_STATE_BYTES) return json

  // Progressively trim long optional text fields if CJK multi-byte pushes over 1024B
  base.nt = base.nt ? clip(base.nt, 16) : null
  json = JSON.stringify(base)
  if (ENC.encode(json).length <= WIDGET_MAX_STATE_BYTES) return json

  base.it = clip(base.it, 18)
  base.st = clip(base.st, 16)
  base.pk = base.pk ? clip(base.pk, 12) : null
  base.nt = null
  return JSON.stringify(base)
}

/**
 * Compact self-contained HTML/CSS/JS template for the Foodwho Order Widget.
 * Adapts to Telegram light/dark theme via --tg-theme-* CSS variables,
 * supports local tab switching (Actions / Quick Reply) and inline price stepper.
 */
export const ORDER_WIDGET_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Noto Sans TC",system-ui,sans-serif;font-size:13px;line-height:1.4;color:var(--tg-theme-text-color,#1c1917);background:var(--tg-theme-bg-color,#fff);padding:12px}
.top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.t{font-size:14px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bdg{font-size:11px;font-weight:700;padding:2px 8px;border-radius:99px;background:rgba(234,88,12,.14);color:#ea580c;white-space:nowrap}
.bdg.ok{background:rgba(16,185,129,.16);color:#059669}
.bdg.end{background:rgba(120,113,108,.16);color:var(--tg-theme-hint-color,#78716c)}
.steps{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;margin:10px 0 8px}
.st{height:4px;border-radius:4px;background:rgba(120,113,108,.22)}
.st.on{background:#ea580c}
.meta{font-size:12px;color:var(--tg-theme-hint-color,#78716c);display:flex;flex-wrap:wrap;gap:4px 10px;margin-bottom:6px}
.item{font-size:13px;font-weight:600;padding:8px 10px;border-radius:10px;background:var(--tg-theme-secondary-bg-color,#f5f5f4);margin-bottom:8px}
.note{font-size:11px;color:var(--tg-theme-hint-color,#78716c);margin-top:3px}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;background:var(--tg-theme-secondary-bg-color,#f5f5f4);padding:3px;border-radius:10px;margin-bottom:8px}
.tab{border:0;background:transparent;color:var(--tg-theme-hint-color,#78716c);font-size:12px;font-weight:700;padding:5px;border-radius:8px;cursor:pointer}
.tab.on{background:var(--tg-theme-bg-color,#fff);color:var(--tg-theme-text-color,#1c1917)}
.acts{display:flex;flex-wrap:wrap;gap:6px}
.btn{flex:1 1 46%;border:0;border-radius:10px;padding:8px 10px;font-size:12px;font-weight:700;cursor:pointer;background:var(--tg-theme-secondary-bg-color,#f5f5f4);color:var(--tg-theme-text-color,#1c1917)}
.btn.pri{background:var(--tg-theme-button-color,#ea580c);color:var(--tg-theme-button-text-color,#fff)}
.btn.dng{color:#dc2626}
.btn:disabled{opacity:.5}
.pbox{padding:8px;border-radius:10px;background:var(--tg-theme-secondary-bg-color,#f5f5f4);margin-bottom:8px}
.prow{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}
.pval{font-size:18px;font-weight:800}
.foot{display:flex;align-items:center;justify-content:space-between;margin-top:8px;padding-top:8px;border-top:1px solid rgba(120,113,108,.18)}
.lnk{border:0;background:transparent;color:var(--tg-theme-link-color,#ea580c);font-size:12px;font-weight:700;cursor:pointer}
.msg{font-size:11px;color:#059669;font-weight:600}
</style></head><body><div id="app"></div><script>
const W=globalThis.TelegramWidget||{chatData:"{}",onEvent:()=>{},request:async()=>"{}",openTelegramLink:()=>{}};
const S_ZH={requested:"待確認",accepted:"已接單",buying:"購買中",bought:"已買到",at_pickup:"抵達取貨點",picked_up:"已取餐",settled:"已結清",cancelled:"已取消",expired:"已逾期"};
const S_EN={requested:"Requested",accepted:"Accepted",buying:"Buying",bought:"Bought",at_pickup:"At pickup",picked_up:"Picked up",settled:"Settled",cancelled:"Cancelled",expired:"Expired"};
const A_ZH={sb:"🛒 開始購買",mb:"✅ 已買到",ar:"📍 抵達取貨點",pu:"🛍 已取餐",se:"💰 確認結清",ca:"❌ 取消",dl:"❌ 婉拒",rr:"↩ 釋出"};
const A_EN={sb:"Start buying",mb:"Mark bought",ar:"At pickup",pu:"Picked up",se:"Settle",ca:"Cancel",dl:"Decline",rr:"Release"};
const QR_ZH=["好，馬上去拿！","辛苦了，謝謝你！","稍等 5 分鐘到！"];
const QR_EN=["On my way!","Thanks so much!","Be there in 5 min!"];
const IDX={requested:0,accepted:1,buying:2,bought:3,at_pickup:4,picked_up:4,settled:5};
let tab="act",priceMode=false,priceVal=100,busy=false,toast="";
function parse(){try{return JSON.parse(W.chatData||"{}")}catch{return{}}}
function esc(s){return String(s||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function send(cmd){
  if(busy)return;busy=true;toast="";render();
  try{const r=await W.request(JSON.stringify(cmd));const j=JSON.parse(r||"{}");toast=j.msg||"OK";priceMode=false}
  catch{toast="Timeout"}
  busy=false;render();
}
function render(){
  const d=parse(),en=d.l==="en",SM=en?S_EN:S_ZH,AM=en?A_EN:A_ZH,QR=en?QR_EN:QR_ZH;
  const st=SM[d.s]||d.s||"",step=IDX[d.s]??0,term=d.s==="settled"||d.s==="cancelled"||d.s==="expired";
  const bCls=d.s==="settled"?"bdg ok":term?"bdg end":"bdg";
  const role=d.r==="r"?(en?"Runner":"跑腿者"):(en?"Buyer":"買家");
  const amt=d.p!=null?"$"+d.p:(d.e!=null?"~$"+d.e:"");
  const fee=d.f>0?" +$"+d.f:"";
  let bars="";for(let i=1;i<=5;i++)bars+='<div class="st'+(step>=i?" on":"")+'"></div>';
  let body="";
  if(priceMode){
    body='<div class="pbox"><div class="prow"><button class="btn" data-d="-10">-10</button><span class="pval">$'+priceVal+'</span><button class="btn" data-d="10">+10</button></div><div class="acts"><button class="btn pri" data-ok="1">'+(en?"Confirm bought":"確認已買到")+'</button><button class="btn" data-back="1">'+(en?"Back":"返回")+'</button></div></div>';
  }else if(tab==="qr"&&!term){
    body='<div class="acts">'+QR.map((q,i)=>'<button class="btn" '+(busy?"disabled":"")+' data-qr="'+i+'">'+esc(q)+'</button>').join("")+'</div>';
  }else{
    const list=(d.a||[]).map((a,i)=>{
      const cls=a==="ca"||a==="dl"?"btn dng":i===0?"btn pri":"btn";
      return '<button class="'+cls+'" '+(busy?"disabled":"")+' data-a="'+a+'">'+esc(AM[a]||a)+'</button>';
    }).join("");
    body=list?'<div class="acts">'+list+'</div>':'<div class="meta">'+(en?"Order finished":"訂單已結束")+'</div>';
  }
  const el=document.getElementById("app");
  el.innerHTML='<div class="top"><div class="t">🍱 '+esc(d.st||"Foodwho")+'</div><span class="'+bCls+'">'+esc(st)+'</span></div>'
    +'<div class="steps">'+bars+'</div>'
    +'<div class="meta"><span>'+esc(role)+' · '+esc(d.cp)+'</span>'+(amt?'<span>💵 '+esc(amt+fee)+'</span>':"")+(d.pk?'<span>📍 '+esc(d.pk)+'</span>':"")+'</div>'
    +'<div class="item">'+esc(d.it||"Foodwho")+(d.q>1?" ×"+d.q:"")+(d.nt?'<div class="note">📝 '+esc(d.nt)+'</div>':"")+'</div>'
    +(!term?'<div class="tabs"><button class="tab'+(tab==="act"?" on":"")+'" data-t="act">'+(en?"Actions":"快速操作")+'</button><button class="tab'+(tab==="qr"?" on":"")+'" data-t="qr">'+(en?"Quick reply":"快捷回覆")+'</button></div>':"")
    +body
    +'<div class="foot"><span class="msg">'+esc(toast)+'</span><button class="lnk" data-open="1">'+(en?"Open full app →":"開啟完整明細 →")+'</button></div>';
  el.querySelectorAll("[data-t]").forEach(b=>b.onclick=()=>{tab=b.dataset.t;priceMode=false;render()});
  el.querySelectorAll("[data-a]").forEach(b=>b.onclick=()=>{
    const a=b.dataset.a;
    if(a==="mb"){priceVal=d.p??d.e??100;priceMode=true;render();return}
    send({t:"ord",id:d.id,a});
  });
  el.querySelectorAll("[data-d]").forEach(b=>b.onclick=()=>{priceVal=Math.max(0,priceVal+Number(b.dataset.d));render()});
  const ok=el.querySelector("[data-ok]");if(ok)ok.onclick=()=>send({t:"ord",id:d.id,a:"mb",p:priceVal});
  const bk=el.querySelector("[data-back]");if(bk)bk.onclick=()=>{priceMode=false;render()};
  el.querySelectorAll("[data-qr]").forEach(b=>b.onclick=()=>send({t:"qr",id:d.id,i:Number(b.dataset.qr)}));
  const op=el.querySelector("[data-open]");if(op)op.onclick=()=>{if(d.u)W.openTelegramLink(d.u)};
}
W.onEvent("chatDataChanged",()=>{priceMode=false;render()});
render();
</script></body></html>`
