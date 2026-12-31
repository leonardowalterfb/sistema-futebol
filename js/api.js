const API =
  window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1"
    ? "http://localhost:3000"
    : "https://sistema-futebol-1.onrender.com";

// Cada resposta pertence à sessão que iniciou o pedido, inclusive após uma saída
// seguida de novo login da mesma conta.
const consultasEmCurso = new Map()
let versaoSessaoApi = 0

function novaSessaoApi(){
  versaoSessaoApi++
  consultasEmCurso.clear()
}

function capturarSessaoApi(){
  const versao = versaoSessaoApi
  const token = localStorage.getItem("token")
  return {token, atual: () => versao === versaoSessaoApi && token === localStorage.getItem("token")}
}

function expirarSessaoApi(sessao){
  if(!sessao.token || !sessao.atual()) return
  novaSessaoApi()
  const versao = versaoSessaoApi
  localStorage.removeItem("token")
  localStorage.removeItem("usuarioLogado")
  mostrarToast("Sessão expirada. Faça login novamente.")
  setTimeout(() => {
    if(versao === versaoSessaoApi && !localStorage.getItem("token")) location.reload()
  },800)
}

function apiGet(url,opcoes={}){
  const sessao = capturarSessaoApi()
  if(!/^\/(?:turmas|jogadores|jogos|receitas|pagamentos|despesas)\/\d+(?:\?visao=painel)?$/.test(url)){
    return lerApi(url,opcoes,sessao)
  }
  // A lista completa e a visão resumida do painel têm campos diferentes.
  const anterior=consultasEmCurso.get(url)
  const consulta={sessao,seguinte:null}
  consultasEmCurso.set(url,consulta)
  const valida=()=>!consulta.seguinte && (!opcoes.valida || opcoes.valida())
  const dados=lerApi(url,{...opcoes,valida},sessao).then(
    resposta=>consulta.seguinte || resposta,
    erro=>{if(consulta.seguinte) return consulta.seguinte;throw erro}
  ).finally(()=>{
    if(consultasEmCurso.get(url)===consulta) consultasEmCurso.delete(url)
  })
  if(anterior?.sessao.atual()) anterior.seguinte=dados
  return dados
}

// Só as leituras que já previam recuperação ganham uma segunda tentativa.
async function lerApi(url,opcoes,sessao){
  const recuperar=opcoes.recuperar || url==="/turmas" || url.startsWith("/meu-painel/")
  const atual=()=>sessao.atual() && (!opcoes.valida || opcoes.valida())
  for(let tentativa=0; ;tentativa++){
    if(!atual()) throw new Error("Consulta substituída")
    const controle=new AbortController()
    const limite=recuperar ? (tentativa ? 40000 : 18000) : 30000
    const prazo=setTimeout(()=>controle.abort(),limite)
    let res
    try {
      res=await fetch(API+url,{
        cache:"no-store",signal:controle.signal,headers:{Authorization:"Bearer "+sessao.token}
      })
      const dados=await res.json().catch(()=>{
        throw {erro:"O servidor não retornou os dados esperados."}
      })
      if(!atual()) throw new Error("Consulta substituída")
      if(!res.ok) throw dados
      return dados
    } catch(e) {
      if(!atual()) throw e
      if(res?.status===401){
        expirarSessaoApi(sessao)
        throw e
      }
      if(recuperar && tentativa===0 && (!res || controle.signal.aborted || [408,502,503,504].includes(res.status))){
        clearTimeout(prazo)
        await new Promise(resolve=>setTimeout(resolve,600))
        continue
      }
      const erro=controle.signal.aborted ? {erro:"A consulta demorou demais. Tente novamente."} : e
      if(!opcoes.silencioso) mostrarToast(erro?.erro || "Não foi possível atualizar os dados. Confira sua conexão.")
      throw erro
    } finally {
      clearTimeout(prazo)
    }
  }
}

// Não repetir gravações. Manter o formato de erro esperado por cada formulário.
async function enviarAlteracaoApi(url,metodo,corpo,arquivo=false){
  const sessao=capturarSessaoApi()
  const res=await fetch(API+url,{
    method:metodo,
    headers:{
      "Authorization":"Bearer "+sessao.token,
      "Content-Type":arquivo ? corpo.type : "application/json"
    },
    body:arquivo ? corpo : JSON.stringify(corpo)
  })
  let dados
  try {
    dados=await res.json()
  } catch {
    if(res.status===401) expirarSessaoApi(sessao)
    if(metodo==="PUT") throw new Error(arquivo ? "Erro inesperado ao enviar a foto" : "Erro inesperado do servidor")
    throw {erro:metodo==="DELETE" ? "Erro inesperado ao deletar" : "Erro inesperado do servidor"}
  }
  if(!sessao.atual()) throw new Error("A sessão mudou durante a operação.")
  if(res.status===401){
    expirarSessaoApi(sessao)
    throw dados
  }
  if(!res.ok){
    if(metodo==="PUT") throw new Error(dados?.erro || (arquivo ? "Erro ao enviar a foto" : "Erro ao atualizar"))
    throw dados
  }
  return dados
}

function apiPost(url,body){ return enviarAlteracaoApi(url,"POST",body) }
function apiPut(url,body){ return enviarAlteracaoApi(url,"PUT",body) }
function apiPutArquivo(url,arquivo){ return enviarAlteracaoApi(url,"PUT",arquivo,true) }
function apiDelete(url){ return enviarAlteracaoApi(url,"DELETE") }

//DASHBOARD

async function carregarDashboard(){

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  // Jogador não pode acessar o painel
  if(turmaSelecionada.perfil === "JOGADOR"){
    console.warn("Jogador não pode acessar o painel")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  return await apiGet(`/dashboard/${turmaId}`)
}
