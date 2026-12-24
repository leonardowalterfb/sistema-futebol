self.addEventListener("install",evento=>evento.waitUntil(self.skipWaiting()))
self.addEventListener("activate",evento=>evento.waitUntil(self.clients.claim()))

async function mensagemAniversario(){
  const votos = "muita saúde, bons jogos e um ano cheio de conquistas!"
  const padrao = "Desejamos a você "+votos
  try {
    const cache = await caches.open("syngest-aniversario-v1")
    const chave = await cache.match("/aniversario/assinatura")
    const inscricao = await self.registration.pushManager.getSubscription()
    if (!chave || !inscricao) return padrao
    const api = ["localhost","127.0.0.1"].includes(self.location.hostname)
      ? "http://localhost:3000" : "https://sistema-futebol-1.onrender.com"
    const resposta = await fetch(api+"/notificacoes/aniversario/turmas",{
      method:"POST",credentials:"omit",redirect:"error",cache:"no-store",
      headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(4000),
      body:JSON.stringify({endpoint:inscricao.endpoint,assinatura:await chave.text()})
    })
    if (!resposta.ok) return padrao
    const {turmas} = await resposta.json()
    const nomes = [...new Set(turmas.filter(n=>typeof n==="string")
      .map(n=>n.replace(/\s+/g," ").trim()).filter(Boolean))]
    if (!nomes.length) return padrao
    const remetente = new Intl.ListFormat("pt-BR").format(nomes)
    return remetente+(nomes.length===1 ? " te deseja " : " te desejam ")+votos
  } catch { return padrao }
}

self.addEventListener("push",evento=>{
  evento.waitUntil((async()=>{
    const dia = new Date().toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"})
    const body = await mensagemAniversario()
    await self.registration.showNotification("Feliz aniversário! 🎉",{
      body,icon:"/icon-192.png",lang:"pt-BR",tag:"syngest-aniversario-"+dia,renotify:false
    })
  })())
})

self.addEventListener("notificationclick",evento=>{
  evento.notification.close()
  evento.waitUntil((async()=>{
    const janelas = await self.clients.matchAll({type:"window",includeUncontrolled:true})
    const app = janelas.find(j=>["/","/index.html"].includes(new URL(j.url).pathname))
    if (app) return app.focus()
    return self.clients.openWindow(self.registration.scope)
  })())
})