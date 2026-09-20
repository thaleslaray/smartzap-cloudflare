export function installerHtml(options: { apiBase?: "./" | "../"; version?: string } = {}): string {
  const apiBase = options.apiBase || "./";
  const version = String(options.version || "versão fixa publicada").replace(/[<>&"']/g, "");
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>Instalar SmartZap</title>
  <style>
    :root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#f4f7f5;background:#08110e;line-height:1.45}
    *{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 80% 0,#123729 0,transparent 34%),#08110e}
    main{width:min(760px,calc(100% - 32px));margin:0 auto;padding:56px 0 80px}.brand{color:#7ef2bb;font-weight:800;letter-spacing:.08em;text-transform:uppercase;font-size:.78rem}
    h1{font-size:clamp(2.2rem,7vw,4.6rem);letter-spacing:-.055em;line-height:.95;margin:18px 0 20px;max-width:700px}p{color:#aab8b1;font-size:1.05rem}
    .card{margin-top:30px;background:rgba(15,27,22,.88);border:1px solid #294139;border-radius:24px;padding:28px;box-shadow:0 20px 80px #0008}
    .step{display:flex;gap:14px;padding:18px 0;border-bottom:1px solid #22352e}.step:last-child{border:0}.number{display:grid;place-items:center;width:34px;height:34px;border:1px solid #3c6253;border-radius:50%;color:#7ef2bb;flex:0 0 auto}
    label{display:block;color:#dbe5df;margin:18px 0 8px;font-weight:650}input,select{width:100%;min-height:50px;border:1px solid #355146;border-radius:13px;background:#09120f;color:#f4f7f5;padding:0 14px;font:inherit}
    button,a.button{display:inline-flex;align-items:center;justify-content:center;min-height:50px;border:0;border-radius:999px;padding:0 22px;font:inherit;font-weight:750;cursor:pointer;text-decoration:none}button:disabled{cursor:not-allowed;opacity:.45}
    .primary{background:#7ef2bb;color:#07120d}.secondary{background:#1a2d26;color:#dce7e1;border:1px solid #355146!important}.danger{background:#311d20;color:#ffb3bb}
    .actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}.muted{font-size:.9rem;color:#82938b}.status{margin-top:20px;padding:16px;border-radius:14px;background:#0a1712;border:1px solid #294139;white-space:pre-wrap}.status.error{border-color:#75323b;color:#ffb3bb}.hidden{display:none}
    .progress{margin-top:20px;padding:18px;border:1px solid #355146;border-radius:16px;background:#0a1712}.progress-head{display:flex;justify-content:space-between;gap:16px;margin-bottom:10px}.progress-track{height:10px;border-radius:999px;overflow:hidden;background:#20332b}.progress-fill{height:100%;width:0;background:#7ef2bb;transition:width .25s ease}.progress-message{margin-top:10px;color:#b9c8c0;font-size:.94rem}
    code{color:#9affca}.plan{margin:16px 0;padding:0;list-style:none}.plan li{padding:9px 0;border-bottom:1px solid #22352e}.ok{color:#7ef2bb}.blocked{color:#ff9ba6}
    @media(max-width:520px){main{padding-top:30px}.card{padding:20px;border-radius:18px}.actions>*{width:100%}}
  </style>
</head>
<body><main>
  <div class="brand">SmartZap · instalação rápida · ${version}</div>
  <h1>Seu WhatsApp na sua Cloudflare.</h1>
  <p>Você autoriza a conta, confere o plano e instala. Esta rota usa uma versão fixa e não cria um repositório GitHub. Para controlar atualizações e customizações, prefira <a href="../fork/">instalar com seu próprio fork</a>.</p>
  <section class="card" aria-labelledby="title"><h2 id="title">Instalação guiada</h2>
    <div class="step"><span class="number">1</span><div><strong>Autorizar Cloudflare</strong><p class="muted">O provisionador usa OAuth e permissões mínimas. Não pedimos API Token.</p><div class="actions"><a class="button primary" href="${apiBase}oauth/start" id="authorize">Autorizar conta</a><button class="secondary hidden" id="disconnect">Desconectar</button></div></div></div>
    <div class="step"><span class="number">2</span><div style="width:100%"><strong>Escolher a conta</strong><div id="accounts" class="hidden"><label for="account">Conta Cloudflare</label><select id="account"></select><div id="manual-account" class="hidden"><label for="account-id">Account ID</label><input id="account-id" maxlength="32" autocomplete="off" placeholder="32 caracteres hexadecimais"></div><div class="actions"><button class="secondary" id="select-account">Usar esta conta</button></div></div></div></div>
    <div class="step"><span class="number">3</span><div style="width:100%"><strong>Criar acesso e cofre</strong><label for="password">Sua senha administrativa</label><input id="password" type="password" minlength="14" autocomplete="new-password" placeholder="Use pelo menos 14 caracteres"><label for="vault">Chave do cofre</label><input id="vault" readonly autocomplete="off"><p class="muted">Guarde essa chave. Sem ela, as integrações precisarão ser cadastradas novamente.</p><input id="recovery" class="hidden" type="file" accept="application/json"><div class="actions"><button class="secondary" id="new-vault">Gerar outra chave</button><button class="secondary" id="download">Baixar recuperação</button><button class="secondary" id="load-recovery">Retomar pelo arquivo</button></div></div></div>
    <div class="step"><span class="number">4</span><div style="width:100%"><strong>Conferir e instalar</strong><label for="prefix">Identificador da instalação</label><input id="prefix" pattern="smartzap-[a-f0-9]{8}" maxlength="17" autocomplete="off" spellcheck="false" aria-describedby="prefix-help"><p id="prefix-help" class="muted">Para retomar uma instalação, cole o identificador salvo no arquivo de recuperação.</p><div class="actions"><button class="secondary" id="new-prefix">Gerar outro identificador</button><button class="secondary" id="plan">Conferir plano</button><button class="primary" id="install" disabled>Instalar SmartZap</button></div><ul id="plan-list" class="plan"></ul></div></div>
    <div id="install-progress" class="progress hidden" role="progressbar" aria-label="Progresso da instalação" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="progress-head"><strong>Instalando o SmartZap</strong><span id="progress-percent">0%</span></div><div class="progress-track"><div id="progress-fill" class="progress-fill"></div></div><div id="progress-message" class="progress-message">Preparando a instalação</div></div>
    <div id="status" class="status" role="status" aria-live="polite">Carregando estado seguro…</div>
  </section>
</main><script>
(() => {
  const $ = (id) => document.getElementById(id);
  const API_BASE = ${JSON.stringify(apiBase)};
  let session = null, currentPlan = null;
  const PREFIX=/^smartzap-[a-f0-9]{8}$/;
  const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/g,"");
  const hex = (bytes) => [...bytes].map(v=>v.toString(16).padStart(2,"0")).join("");
  const generateVault = () => { const b=new Uint8Array(32);crypto.getRandomValues(b);$("vault").value=base64url(b); };
  const invalidatePlan = () => { currentPlan=null;$("install").disabled=true;$("plan-list").textContent="";status("Identificador alterado. Confira o plano novamente antes de instalar."); };
  const generatePrefix = () => { const b=new Uint8Array(4);crypto.getRandomValues(b);$("prefix").value="smartzap-"+hex(b);invalidatePlan(); };
  const prefix = () => { const value=$("prefix").value.trim().toLowerCase();if(!PREFIX.test(value))throw new Error("Use o identificador smartzap- seguido de 8 letras ou números do arquivo de recuperação");return value; };
  const status = (message,error=false) => { $("status").textContent=message;$("status").classList.toggle("error",error); };
  const statusAction = (message,label,href) => { status(message,true);const a=document.createElement("a");a.className="button secondary";a.href=href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=label;$("status").append(document.createElement("br"),document.createElement("br"),a); };
  const json = async (url, options={}) => { const response=await fetch(url,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})}});const data=await response.json();if(!response.ok){const error=new Error(data.error||"Falha inesperada");error.code=data.code;throw error}return data; };
  const renderProgress = (event) => { const value=Math.max(0,Math.min(100,Number(event.percent)||0));$("install-progress").classList.remove("hidden");$("install-progress").setAttribute("aria-valuenow",String(value));$("progress-percent").textContent=value+"%";$("progress-fill").style.width=value+"%";$("progress-message").textContent=event.message||"Continuando a instalação"; };
  const streamInstall = async (payload) => { const response=await fetch(API_BASE+"api/install",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});if(!response.ok){const data=await response.json();const error=new Error(data.error||"Falha inesperada");error.code=data.code;throw error}if(!response.body)throw new Error("O navegador não conseguiu acompanhar a instalação");const reader=response.body.getReader();const decoder=new TextDecoder();let buffer="",result=null;for(;;){const chunk=await reader.read();buffer+=decoder.decode(chunk.value||new Uint8Array(),{stream:!chunk.done});const lines=buffer.split("\\n");buffer=lines.pop()||"";for(const line of lines){if(!line.trim())continue;const event=JSON.parse(line);if(event.type==="progress")renderProgress(event);else if(event.type==="error"){const error=new Error(event.error||"Falha inesperada");error.code=event.code;throw error}else if(event.type==="complete")result=event.result}if(chunk.done)break}if(buffer.trim()){const event=JSON.parse(buffer);if(event.type==="error")throw new Error(event.error||"Falha inesperada");if(event.type==="complete")result=event.result}if(!result)throw new Error("A instalação terminou sem confirmação");return result; };
  const handlePlanError = (error) => { invalidatePlan();if(error.code==="R2_SUBSCRIPTION_REQUIRED"&&session?.accountId){statusAction(error.message,"Ativar R2 na Cloudflare","https://dash.cloudflare.com/"+session.accountId+"/r2/overview");return}status(error.message,true); };
  async function refresh(){
    try{
      session=await json(API_BASE+"api/session");
      if(session.authorized){$("authorize").classList.add("hidden");$("disconnect").classList.remove("hidden");$("accounts").classList.remove("hidden");renderAccounts(session.accounts||[]);status(session.accountId?"Conta validada. Gere o plano seguro.":"Cloudflare autorizada. Selecione a conta.");}
      else status("Comece autorizando sua conta Cloudflare.");
    }catch(error){status(error.message,true)}
  }
  function renderAccounts(accounts){
    const select=$("account");select.textContent="";
    if(accounts.length){for(const account of accounts){const option=document.createElement("option");option.value=account.id;option.textContent=account.name+" · "+account.id.slice(0,6)+"…";select.append(option)}$("manual-account").classList.add("hidden");}
    else{const option=document.createElement("option");option.value="manual";option.textContent="Informar Account ID";select.append(option);$("manual-account").classList.remove("hidden");}
  }
  $("select-account").onclick=async()=>{try{const selected=$("account").value;const accountId=selected==="manual"?$("account-id").value.trim():selected;const found=(session.accounts||[]).find(a=>a.id===accountId);await json(API_BASE+"api/account",{method:"POST",body:JSON.stringify({accountId,accountName:found?.name||"Conta validada"})});status("Conta validada. Agora confira o plano.");session.accountId=accountId;}catch(error){status(error.message,true)}};
  $("new-vault").onclick=generateVault;
  $("new-prefix").onclick=generatePrefix;
  $("prefix").addEventListener("input",invalidatePlan);
  $("download").onclick=()=>{try{const password=$("password").value;if(password.length<14)throw new Error("Defina primeiro uma senha com pelo menos 14 caracteres.");const payload={produto:"SmartZap",criadoEm:new Date().toISOString(),masterPassword:password,vaultKey:$("vault").value,prefix:prefix()};const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="smartzap-recuperacao.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);status("Arquivo de recuperação baixado. Guarde-o em local seguro.");}catch(error){status(error.message,true)}};
  $("load-recovery").onclick=()=>$("recovery").click();
  $("recovery").onchange=async()=>{try{const file=$("recovery").files?.[0];if(!file) return;const data=JSON.parse(await file.text());if(data.produto!=="SmartZap"||typeof data.masterPassword!=="string"||data.masterPassword.length<14||!PREFIX.test(String(data.prefix||""))||!/^[A-Za-z0-9_-]{43}$/.test(String(data.vaultKey||"")))throw new Error("O arquivo de recuperação não é válido para o SmartZap");$("password").value=data.masterPassword;$("vault").value=data.vaultKey;$("prefix").value=data.prefix;invalidatePlan();status("Recuperação carregada somente neste navegador. Confira o plano para retomar.");}catch(error){status(error.message,true)}finally{$("recovery").value=""}};
  $("plan").onclick=async()=>{try{const selectedPrefix=prefix();currentPlan=await json(API_BASE+"api/plan",{method:"POST",body:JSON.stringify({prefix:selectedPrefix})});currentPlan.requestedPrefix=selectedPrefix;$("plan-list").textContent="";const labels={worker:"Aplicativo",d1:"Dados",r2:"Arquivos e mídias",queue:"Processamento seguro",workflow:"Automações"};const groups=new Map();for(const item of currentPlan.items){const key=item.action+":"+item.kind;groups.set(key,{...item,count:(groups.get(key)?.count||0)+1})}for(const item of groups.values()){const li=document.createElement("li");li.className=item.action==="blocked"?"blocked":"ok";const action=item.action==="create"?"Preparar ":item.action==="reuse"?"Continuar com ":"Atenção em ";li.textContent=action+(labels[item.kind]||"Componente")+(item.count>1?" · "+item.count+" itens":"");$("plan-list").append(li)}$("install").disabled=!currentPlan.safe;status(currentPlan.safe?"Tudo pronto para instalar sem sobrescrever seus dados.":"Há um conflito nesta conta. Gere outro identificador antes de instalar.",!currentPlan.safe);}catch(error){handlePlanError(error)}};
  $("install").onclick=async()=>{try{const password=$("password").value;const selectedPrefix=prefix();if(password.length<14)throw new Error("Defina uma senha administrativa com pelo menos 14 caracteres");if(!currentPlan?.safe||currentPlan.requestedPrefix!==selectedPrefix)throw new Error("Confira novamente o plano desta instalação antes de instalar");$("install").disabled=true;renderProgress({percent:1,message:"Iniciando a instalação"});status("A instalação está em andamento. Você pode acompanhar cada etapa acima.");const result=await streamInstall({prefix:selectedPrefix,masterPassword:password,vaultKey:$("vault").value});$("password").value="";$("vault").value="";renderProgress({percent:100,message:"SmartZap instalado com sucesso"});status("SmartZap instalado. Os segredos foram descartados pelo provisionador.");if(result.url){const a=document.createElement("a");a.className="button primary";a.href=result.url;a.textContent="Abrir configuração do SmartZap";$("status").append(document.createElement("br"),document.createElement("br"),a)}}catch(error){$("install").disabled=false;status(error.message,true)}};
  $("disconnect").onclick=async()=>{try{await json(API_BASE+"api/disconnect",{method:"POST",body:"{}"});location.href="../quick/"}catch(error){status(error.message,true)}};
  generateVault();generatePrefix();refresh();
})();
</script></body></html>`;
}
