self.addEventListener("install",evento=>evento.waitUntil(self.skipWaiting()))
self.addEventListener("activate",evento=>evento.waitUntil(self.clients.claim()))

// Apenas este worker entende o sinal compartilhado com as partidas.
self.addEventListener("message",evento=>{
  if(["syngest-avisos-v2","syngest-avisos-v3"].includes(evento.data)) evento.ports[0]?.postMessage(evento.data)
})

const apiAvisos=["localhost","127.0.0.1"].includes(self.location.hostname)
  ? "http://localhost:3000" : "https://sistema-futebol-1.onrender.com"

async function permissaoPresenca(){
  try {
    const cache=await caches.open("syngest-aniversario-v1")
    const chave=await cache.match("/notificacoes/permissao-presenca")
    const dados=await chave?.json()
    if(dados?.expira>Date.now()/1000 && typeof dados.autorizacao==="string") return dados.autorizacao
  } catch { /* O toque normal continua abrindo a partida. */ }
  return null
}

function opcoesPresenca(j,permitido){
  if(!permitido || !["novo","lembrete","alteracao"].includes(j.tipo) || !j.revisao ||
     !Number.isInteger(j.jogo) || !Number.isInteger(j.turma_id) || typeof j.id!=="string") return null
  return [{action:"vou",title:"Vou"},{action:"nao-vou",title:"Não vou"}]
}

async function responderPresencaAviso(dados,acao){
  const {jogo,turma,aviso,revisao}=dados
  let texto="Não foi possível verificar a resposta. Abra o jogo para conferir."
  let concluido=false
  try {
    const autorizacao=await permissaoPresenca()
    const inscricao=await self.registration.pushManager.getSubscription()
    if(!autorizacao || !inscricao) texto="Entre no aplicativo para responder a este jogo."
    else {
      const resposta=acao==="vou" ? "CONFIRMADO" : "RECUSADO"
      const res=await fetch(apiAvisos+"/notificacoes/partidas/resposta",{
        method:"POST",credentials:"omit",redirect:"error",cache:"no-store",
        headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(18000),
        body:JSON.stringify({endpoint:inscricao.endpoint,autorizacao,aviso,jogo,turma,revisao,resposta})
      })
      if(res.ok){
        const resultado=await res.json()
        const p=resultado.presenca
        if(resultado.ok && p?.resposta==="ESPERA" && Number.isInteger(p.posicao_fila)){
          texto="Você está em "+p.posicao_fila+"º na fila de espera."
          concluido=true
        } else if(resultado.ok && p?.resposta===resposta){
          texto=acao==="vou" ? "Presença confirmada." : "Ausência informada."
          concluido=true
        }
      } else if(res.status===409) texto="O aviso perdeu a validade ou você já respondeu. Confira o jogo."
      else if(res.status===401) texto="Entre novamente no aplicativo para responder."
      else if([403,404].includes(res.status)) texto="Resposta indisponível. Abra o aplicativo para conferir."
    }
  } catch { /* Uma falha de conexão não confirma nem repete a operação. */ }
  if(concluido){
    try {
      const abertas=await self.clients.matchAll({type:"window",includeUncontrolled:true})
      for(const app of abertas) app.postMessage({respostaAviso:{turma,jogo}})
    } catch { /* A gravação já foi confirmada pelo servidor. */ }
  }
  await self.registration.showNotification(dados.titulo || "SYNGEST · Jogo",{
    icon:"/icon-192.png",lang:"pt-BR",body:texto,tag:"syngest-resposta-"+aviso,
    data:{turma,jogo}
  })
}

async function buscarAvisos(){
  const cache=await caches.open("syngest-aniversario-v1")
  const chave=await cache.match("/aniversario/assinatura")
  const inscricao=await self.registration.pushManager.getSubscription()
  if(!chave || !inscricao) return null
  const corpo=JSON.stringify({endpoint:inscricao.endpoint,assinatura:await chave.text(),mensalidades:true})
  const consultar=rota=>fetch(apiAvisos+rota,{
    method:"POST",credentials:"omit",redirect:"error",cache:"no-store",
    headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(8000),body:corpo
  })
  let r=await consultar("/notificacoes/pendentes")
  if(r.status===404) r=await consultar("/notificacoes/aniversario/turmas")
  if(r.status===403) return null
  if(!r.ok) throw Error("Consulta temporariamente indisponível")
  return r.json()
}

async function mostrarAvisos(){
  const mostrar=(titulo,opcoes)=>self.registration.showNotification(titulo,{
    icon:"/icon-192.png",lang:"pt-BR",...opcoes
  })
  let dados
  try { dados=await buscarAvisos() }
  catch {
    return mostrar("Aviso do SYNGEST",{body:"Abra o aplicativo para conferir as novidades.",tag:"syngest-consulta"})
  }
  if(!dados) return
  const nomes=[...new Set((dados.turmas||[]).map(t=>t.replace(/\s+/g," ").trim()).filter(Boolean))]
  if(nomes.length){
    const remetente=new Intl.ListFormat("pt-BR",{type:"conjunction"}).format(nomes)
    const dia=new Date().toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"})
    await mostrar("Feliz aniversário! 🎉",{
      body:remetente+(nomes.length===1?" te deseja ":" te desejam ")+"muita saúde, bons jogos e um ano cheio de conquistas!",
      tag:"syngest-aniversario-"+dia
    })
  }
  for(const m of dados.mensalidades||[]){
    if(!Number.isInteger(m.turma_id) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m.referencia)) continue
    const valor=Number(m.valor).toLocaleString("pt-BR",{style:"currency",currency:"BRL"})
    const quando=m.dias<0?"venceu em "+m.vencimento:m.dias===0?"vence hoje":
      m.dias===1?"vence amanhã":"vence em "+m.dias+" dias"
    const acao=m.pix?"Toque para pagar via Pix.":"Toque para consultar no app."
    await mostrar(m.turma+" · Mensalidade de "+m.referencia.split("-").reverse().join("/"),{
      body:"Sua mensalidade de "+valor+" "+quando+". "+acao,
      tag:"syngest-mensalidade-"+m.turma_id+"-"+m.referencia,renotify:true,
      data:{turma:m.turma_id,mensalidade:m.referencia}
    })
  }
  const titulos={novo:"Novo jogo",lembrete:"Confirme sua presença",alteracao:"Jogo atualizado",
    cancelamento:"Jogo cancelado",vaga:"Sua vaga está confirmada!",avaliacao:"Avalie o jogo",
    craque_votar:"Quem foi o craque da partida?",craque_resultado:"Resultado do craque da partida"}
  const prioridade={lembrete:1,novo:2,alteracao:3,vaga:4,avaliacao:5,cancelamento:6}
  const porJogo=new Map()
  for(const j of dados.partidas||[]){
    if(!Object.hasOwn(titulos,j.tipo)) continue
    const chave=j.tipo.startsWith("craque_") ? "craque-"+j.jogo : j.jogo
    const antes=porJogo.get(chave)
    if(!antes || prioridade[j.tipo]>prioridade[antes.tipo]) porJogo.set(chave,j)
  }
  const permitido=porJogo.size>0 && (self.Notification?.maxActions ?? 2)>=2 && !!await permissaoPresenca()
  for(const j of porJogo.values()){
    const actions=opcoesPresenca(j,permitido)
    const quando=j.dia+" às "+j.hora
    const local=j.local?" · "+j.local:""
    const cancelado=j.tipo==="cancelamento"
    const avaliacao=j.tipo==="avaliacao"
    const craque=j.tipo.startsWith("craque_")
    const body=j.tipo==="craque_votar" ? "Partida de "+quando+". Toque para votar." :
      j.tipo==="craque_resultado" ? "Veja quem venceu a votação de "+quando+"." :
      avaliacao ? "Como foi a partida de "+quando+"? Toque para avaliar." :
      cancelado ? quando+". Motivo: "+j.motivo :
      (j.tipo==="vaga"?"Você saiu da fila de espera. ":"")+quando+local+
      (actions || j.tipo==="lembrete" ? " — Vai jogar?" : j.tipo==="novo" ? " — Responda no app." : "")
    const titulo=j.turma+" · "+titulos[j.tipo]
    const opcoes={body,tag:(craque?"syngest-craque-":"syngest-jogo-")+j.jogo,renotify:true,
      data:{turma:j.turma_id,jogo:j.jogo,cancelado,avaliacao,craque}}
    if(actions){
      // O identificador não autoriza a operação. A credencial fica fora da notificação.
      const data={...opcoes.data,aviso:j.id,revisao:j.revisao,titulo:j.turma+" · "+quando}
      try { await mostrar(titulo,{...opcoes,actions,data}); continue }
      catch { /* Alguns aparelhos só aceitam o toque no aviso. */ }
    }
    await mostrar(titulo,opcoes)
  }
}

self.addEventListener("push",evento=>evento.waitUntil(mostrarAvisos()))
self.addEventListener("notificationclick",evento=>{
  evento.notification.close()
  evento.waitUntil((async()=>{
    const dados=evento.notification.data
    if(["vou","nao-vou"].includes(evento.action) && dados?.aviso && dados.revisao &&
       !dados.cancelado && !dados.avaliacao && Number.isInteger(dados.turma) && Number.isInteger(dados.jogo)){
      return responderPresencaAviso(dados,evento.action)
    }
    const mensal=Number.isInteger(dados?.turma) && /^\d{4}-(0[1-9]|1[0-2])$/.test(dados?.mensalidade)
    const alvo=mensal ? "#mensalidade/"+dados.turma+"/"+dados.mensalidade :
      Number.isInteger(dados?.turma) && Number.isInteger(dados?.jogo)
      ? "#partida/"+dados.turma+"/"+dados.jogo+(dados.craque?"/craque":dados.cancelado?"/historico":dados.avaliacao?"/avaliacao":"") : ""
    const janelas=await self.clients.matchAll({type:"window",includeUncontrolled:true})
    const app=janelas.find(j=>["/","/index.html"].includes(new URL(j.url).pathname))
    if(app){
      await app.focus()
      if(alvo) app.postMessage(mensal?{mensalidade:alvo}:{partida:alvo})
      return
    }
    return self.clients.openWindow(self.registration.scope+alvo)
  })())
})