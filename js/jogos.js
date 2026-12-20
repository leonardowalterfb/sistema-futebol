let historicoJogos = []
let jogosAgendados = []
let ranking = {}
let mostrarTodosRanking = false

const sumulas = (() => {
  const el = id => document.getElementById(id)
  const turma = () => Number(JSON.parse(localStorage.getItem("turmaSelecionada"))?.turma_id)
  const nomeCopa = c => [c.nome,c.temporada,c.organizador].filter(Boolean).join(" · ")
  const tituloJogo = j => [j.rodada,"x "+j.adversario].join(" · ")
  const criar = (tag, texto, classe) => {
    const no = document.createElement(tag)
    no.textContent = texto
    if(classe) no.className = classe
    return no
  }
  const rota = (tid,id) => "/competicoes/"+tid+"/"+id+"/sumulas"
  let versao = 0
  let sessao = null
  const atual = s => s===sessao && s.turma===turma() && abaCompeticao.permitida()
  function limparCadastro(){
    versao++
    el("dadosCopaJogo").hidden = true
    el("competicaoJogo").value = ""
    selecionar()
  }
  function selecionar(){
    const ativo = !el("dadosCopaJogo").hidden && !!el("competicaoJogo").value
    el("tipoJogo").disabled = ativo
    if(ativo) el("tipoJogo").value="desafio"
    for(const id of ["rodadaJogo","adversarioJogo"]){
      el(id).parentElement.hidden = !ativo
      if(!ativo) el(id).value=""
    }
  }
  async function carregar(){
    limparCadastro()
    if(!abaCompeticao.permitida()) return
    const tid=turma(), v=versao
    const campo=el("competicaoJogo")
    campo.replaceChildren(criar("option","Sem competição"))
    campo.firstChild.value=""
    el("dadosCopaJogo").hidden=false
    campo.disabled=true
    try {
      const copas=await apiGet("/competicoes/"+tid)
      if(v!==versao || tid!==turma() || !abaCompeticao.permitida()) return
      for(const c of copas){
        const opcao=criar("option",nomeCopa(c)+(c.total_atletas ? "" : " (sem atletas)"))
        opcao.value=String(c.id)
        opcao.disabled=!c.total_atletas
        campo.appendChild(opcao)
      }
      campo.disabled=false
    } catch(e){
      if(v===versao) mostrarToast("Não foi possível listar as competições. Reabra o cadastro para tentar novamente.","error")
    }
  }
  function vinculo(){
    if(!abaCompeticao.permitida() || el("dadosCopaJogo").hidden || !el("competicaoJogo").value) return {}
    const rodada=el("rodadaJogo").value.trim(), adversario=el("adversarioJogo").value.trim()
    if(!rodada || !adversario){
      mostrarToast("Informe a rodada e o adversário da competição.","error")
      return null
    }
    return {competicao_id:Number(el("competicaoJogo").value),rodada,adversario}
  }
  function identificar(card,c){
    if(c) card.appendChild(criar("p",nomeCopa(c)+" · "+tituloJogo(c),"identificacao-copa"))
  }
  function fechar(){
    if(!sessao) return
    sessao=null
    el("modalSumula").close()
    for(const id of ["boletimSumula","linhasSumula","atletaSumula","erroLancamento","erroSumula","avisoSumula"]){
      el(id).textContent=""
    }
    el("formSumula").reset()
    el("resumoConferencia").textContent=""
    el("criteriosConferencia").textContent=""
    el("formSumula").hidden=true
  }
  function reiniciar(){
    fechar()
    limparCadastro()
  }
  function tabela(pai,titulos,linhas){
    const wrap=criar("div","","rolagem-sumula")
    const t=criar("table",""), cab=criar("tr","")
    for(const titulo of titulos) cab.appendChild(criar("th",titulo))
    t.appendChild(cab)
    for(const linha of linhas){
      const tr=criar("tr","")
      linha.forEach((valor, coluna) => {
        const td = criar("td", valor)
        td.setAttribute("data-campo", titulos[coluna])
        tr.appendChild(td)
      })
      t.appendChild(tr)
    }
    wrap.appendChild(t)
    pai.appendChild(wrap)
  }
  async function baixar(s,jogo,botao){
    botao.disabled=true
    try {
      const res=await fetch(API+s.rota+"/"+jogo.id+"/arquivo",{
        headers:{Authorization:"Bearer "+localStorage.getItem("token")}
      })
      if(!res.ok) throw new Error()
      const blob=await res.blob()
      if(!atual(s)) return
      const link=criar("a","Abrir arquivo")
      link.href=URL.createObjectURL(blob)
      link.download=jogo.nome
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    } catch(e){
      if(atual(s)) mostrarToast("Não foi possível baixar o arquivo da súmula.","error")
    } finally { botao.disabled=false }
  }
  function historico(s,dados){
    const bloco=el("boletimSumula")
    if(!dados.atletas.length){
      bloco.appendChild(criar("p","Nenhuma súmula finalizada. Em Jogos, abra a partida desta competição e clique em Finalizar jogo para lançar os gols e cartões."))
    } else {
      bloco.appendChild(criar("h3","Situação para o próximo jogo"))
      bloco.appendChild(criar("p","O ciclo mostra os amarelos acumulados desde o último limite ou a virada de fase. Confira também eventuais decisões da organização."))
      tabela(bloco,["Atleta","Jogos","Gols","Amarelos","Vermelhos","Ciclo","Suspensão"],dados.atletas.map(
        a=>[a.nome,a.jogos,a.gols,a.amarelos,a.vermelhos,a.ciclo,a.suspensao ? a.suspensao+(a.suspensao===1?" jogo":" jogos") : "—"]))
    }
    if(dados.jogos.length) bloco.appendChild(criar("h3","Partidas por rodada"))
    for(const j of dados.jogos){
      const titulo=formatarDataBR(j.data)+" · "+tituloJogo(j)
      if(!j.eventos){
        bloco.appendChild(criar("p",titulo+" · Aguardando finalização em Jogos"))
        continue
      }
      const d=criar("details","")
      d.appendChild(criar("summary",titulo+" · "+j.eventos.reduce((n,e)=>n+e.gols,0)+" gol(s)"))
      d.appendChild(criar("p","Regulamento v"+j.versao+(j.zerar?" · Amarelos zerados antes desta partida":"")))
      for(const a of j.suspensos) d.appendChild(criar("p",a.nome+(a.participou ?
        " participou com suspensão pendente. Confira com a organização." : " cumpriu suspensão nesta partida."),"alerta"))
      tabela(d,["Atleta","Gols","Amarelos","Vermelhos"],j.eventos.map(a=>[a.nome,a.gols,a.amarelos,a.vermelhos]))
      if(j.tem_anexo){
        const botao=criar("button","Baixar súmula original","secundario")
        botao.onclick=()=>baixar(s,j,botao)
        d.appendChild(botao)
      }
      bloco.appendChild(d)
    }
  }
  function nomeAtleta(p){
    return (p.numero_camisa!=null?"#"+p.numero_camisa+" · ":"")+p.nome
  }
  function iniciarLancamentos(s){
    const escolher=el("atletaSumula"), adicionar=el("adicionarAtletaSumula")
    const sem=el("semOcorrenciasSumula"), corpo=el("linhasSumula")
    const erro=el("erroLancamento")
    corpo.textContent=""
    sem.checked=false
    s.campos=new Map()
    function atualizar(){
      erro.textContent=""
      const disponiveis=s.atletas.filter(p=>!s.campos.has(Number(p.jogador_id)))
      escolher.textContent=""
      const vazio=criar("option",disponiveis.length?"Selecione um atleta":"Todos os atletas já foram adicionados")
      vazio.value=""
      escolher.appendChild(vazio)
      for(const p of disponiveis){
        const opcao=criar("option",nomeAtleta(p))
        opcao.value=String(p.jogador_id)
        escolher.appendChild(opcao)
      }
      escolher.value=""
      escolher.disabled=!disponiveis.length || sem.checked
      adicionar.disabled=true
      el("rotuloSemOcorrencias").hidden=s.campos.size>0
      el("tabelaLancamentos").hidden=s.campos.size===0
    }
    escolher.onchange=()=>{
      adicionar.disabled=!escolher.value
      erro.textContent=""
    }
    sem.onchange=atualizar
    corpo.oninput=()=>{erro.textContent=""}
    adicionar.onclick=()=>{
      const id=Number(escolher.value)
      const p=s.atletas.find(a=>Number(a.jogador_id)===id)
      if(!p || sem.checked || s.campos.has(id)) return
      const nome=nomeAtleta(p)
      const tr=criar("tr","")
      tr.appendChild(criar("td",nome,s.suspensos.has(id)?"suspenso":""))
      const campos={}
      for(const [chave,rotulo,max] of [["gols","Gols",99],["amarelos","Amarelos",2],["vermelhos","Vermelhos",1]]){
        const td=criar("td","")
        td.setAttribute("data-campo",rotulo)
        const campo=document.createElement(chave==="gols"?"input":"select")
        if(chave==="gols"){
          campo.type="number"
          campo.min=0
          campo.max=max
          campo.inputMode="numeric"
          campo.onfocus=()=>campo.select()
        } else {
          for(let n=0;n<=max;n++){
            const opcao=criar("option",String(n))
            opcao.value=String(n)
            campo.appendChild(opcao)
          }
        }
        campo.value="0"
        campo.required=true
        campo.setAttribute("aria-label",rotulo+" de "+nome)
        campos[chave]=campo
        td.appendChild(campo)
        tr.appendChild(td)
      }
      const td=criar("td",""), remover=criar("button","Remover")
      remover.type="button"
      remover.setAttribute("aria-label","Remover lançamento de "+nome)
      remover.onclick=()=>{
        s.campos.delete(id)
        tr.remove()
        atualizar()
        escolher.focus()
      }
      td.appendChild(remover)
      tr.appendChild(td)
      corpo.appendChild(tr)
      s.campos.set(id,campos)
      atualizar()
      campos.gols.focus()
    }
    atualizar()
  }
  function conferirEventos(s){
    const erro=el("erroLancamento")
    erro.textContent=""
    if(el("atletaSumula").value){
      erro.textContent="Clique em Adicionar atleta ou limpe a seleção antes de revisar."
      el("adicionarAtletaSumula").focus()
      return
    }
    if(!s.campos.size && !el("semOcorrenciasSumula").checked){
      erro.textContent="Adicione um atleta ou confirme que não houve gols nem cartões para a equipe."
      el("semOcorrenciasSumula").focus()
      return
    }
    const eventos=[]
    for(const p of s.atletas){
      const id=Number(p.jogador_id)
      const c=s.campos.get(id)
      const gols=c?c.gols.valueAsNumber:0
      const amarelos=c?Number(c.amarelos.value):0
      const vermelhos=c?Number(c.vermelhos.value):0
      if(c && (!Number.isInteger(gols) || gols<0 || gols>99)){
        erro.textContent="Informe de 0 a 99 gols para "+nomeAtleta(p)+"."
        c.gols.focus()
        return
      }
      if(c && !gols && !amarelos && !vermelhos){
        erro.textContent="Informe gols ou cartões para "+nomeAtleta(p)+" ou remova o lançamento."
        c.gols.focus()
        return
      }
      // Todos os confirmados contam como participantes, inclusive os que não pontuaram.
      eventos.push({id,gols,amarelos,vermelhos})
    }
    return eventos
  }
  // A tela final e a requisição usam exatamente o mesmo conjunto de dados.
  function editarLancamento(s, focar=false){
    s.revisao=null
    el("confirmacaoSumula").hidden=el("confirmacaoSumula").disabled=true
    el("edicaoSumula").hidden=false
    el("conferiSumula").checked=el("cienteSuspenso").checked=false
    el("erroSumula").textContent=""
    if(focar) el("tituloEdicaoSumula").focus()
  }
  function revisarLancamento(s){
    if(!atual(s) || s.enviando || s.revisao) return
    const eventos=conferirEventos(s)
    if(!eventos || !el("formSumula").reportValidity()) return
    const zerar=el("zerarSumula").value==="zerar"
    const simultaneos=el("somaSumula").value
    const resumo=el("resumoConferencia")
    resumo.textContent=""
    const dados=eventos.map((e,i)=>{
      const p=s.atletas[i]
      const nome=(p.numero_camisa!=null?"#"+p.numero_camisa+" · ":"")+p.nome
      return [nome+(s.suspensos.has(e.id)?" (suspenso)":""),e.gols,e.amarelos,e.vermelhos]
    })
    const total=chave=>eventos.reduce((soma,e)=>soma+e[chave],0)
    dados.push(["Total da equipe",total("gols"),total("amarelos"),total("vermelhos")])
    tabela(resumo,["Atleta","Gols","Amarelos","Vermelhos"],dados)
    el("criteriosConferencia").textContent=[
      zerar?"Zerar amarelos antes do jogo":"Manter o acúmulo de amarelos",
      simultaneos==="somar"?"Somar suspensões simultâneas":"Aplicar a maior suspensão simultânea"
    ].join(" · ")
    s.revisao={eventos,zerar,simultaneos,semOcorrencias:s.campos.size===0}
    el("edicaoSumula").hidden=true
    el("confirmacaoSumula").hidden=el("confirmacaoSumula").disabled=false
    el("tituloConfirmacaoSumula").focus()
  }
  function revisar(s,dados,presencas){
    const {regulamento:reg,jogos,atletas}=dados
    const bloco=el("boletimSumula")
    const aviso=txt=>bloco.appendChild(criar("p",txt,"alerta"))
    const proximo=jogos.find(j=>!j.eventos)
    if(proximo?.id!==s.id){
      aviso(proximo?"Finalize primeiro a partida de "+formatarDataBR(proximo.data)+" · "+tituloJogo(proximo)+". A situação disciplinar pode mudar.":"Este jogo já foi finalizado. Atualize a lista.")
      return
    }
    const suspensos=atletas.filter(a=>a.suspensao>0)
    s.suspensos=new Set(suspensos.map(a=>a.id))
    if(suspensos.length) aviso("Suspensos nesta partida — "+suspensos.map(a=>a.nome+" ("+a.suspensao+" jogo(s))").join(", "))
    else bloco.appendChild(criar("p","Sem suspensão por cartões nas súmulas já finalizadas. Confira eventuais decisões da organização."))
    if(!reg?.regras){ aviso("Em Competição, abra Regulamento e confirme as regras antes de finalizar."); return }
    if(!s.ocorreu){ aviso("O lançamento da súmula ficará disponível no horário do jogo."); return }
    if(presencas.some(p=>p.resposta==="PENDENTE")){ aviso("Confirme ou recuse as presenças pendentes antes de lançar a súmula."); return }
    s.atletas=presencas.filter(p=>p.resposta==="CONFIRMADO")
    if(!s.atletas.length){ aviso("Confirme os atletas que participaram da partida.");return }
    s.versao=reg.versao
    const r=reg.regras
    el("regrasSumula").textContent=[
      r.limiteAmarelos ? r.limiteAmarelos+" amarelo(s) → "+r.jogosAmarelo+" jogo(s)" : "Sem suspensão por acúmulo",
      "Vermelho → "+r.jogosVermelho+" jogo(s)",
      r.simultaneos==="somar"?"Somar suspensões":r.simultaneos==="maior"?"Aplicar a maior suspensão":"",
      r.zerar==="sem_reset"?"Manter amarelos em todas as fases":"",r.observacoes
    ].filter(Boolean).join(" · ")
    el("rotuloZerar").hidden=r.zerar==="sem_reset"
    el("zerarSumula").value=r.zerar==="sem_reset"?"manter":""
    el("rotuloSoma").hidden=r.simultaneos!=="revisar"
    el("somaSumula").value=r.simultaneos==="revisar"?"":r.simultaneos
    const conflito=s.atletas.some(p=>s.suspensos.has(Number(p.jogador_id)))
    el("rotuloSuspenso").hidden=!conflito
    el("cienteSuspenso").required=conflito
    editarLancamento(s)
    el("dadosSumula").disabled=false
    el("formSumula").hidden=false
    iniciarLancamentos(s)
  }
  async function abrir(c,id,ocorreu){
    if(!abaCompeticao.permitida() || sessao) return
    const s={id,ocorreu,turma:turma(),competicaoId:c.id,rota:rota(turma(),c.id)}
    sessao=s
    const modal=el("modalSumula")
    el("tituloSumula").textContent=id?(ocorreu?"Finalizar jogo":"Suspensões da partida"):"Súmulas e suspensões"
    el("copaSumula").textContent=nomeCopa(c)+(id?" · "+tituloJogo(c):"")
    el("fecharSumula").onclick=fechar
    el("fecharSumula").disabled=false
    modal.oncancel=ev=>{ev.preventDefault();if(!s.enviando) fechar()}
    el("avisoSumula").textContent="Carregando partidas…"
    modal.showModal()
    try {
      const dados=await apiGet(s.rota)
      if(!atual(s)) return
      if(id){
        const jogo=await apiGet("/jogos/"+id+"/presencas")
        if(!atual(s)) return
        revisar(s,dados,jogo.presencas)
        el("revisarSumula").onclick=()=>revisarLancamento(s)
        el("ajustarSumula").onclick=()=>editarLancamento(s,true)
        el("formSumula").onsubmit=ev=>{ ev.preventDefault(); enviar(s) }
      } else historico(s,dados)
      el("avisoSumula").textContent=""
    } catch(e){
      if(atual(s)) el("avisoSumula").textContent=e?.erro || "Não foi possível carregar as súmulas desta competição."
    }
  }
  async function enviar(s){
    if(!atual(s) || s.enviando || !s.revisao || !el("conferiSumula").checked ||
      !el("formSumula").reportValidity()) return
    s.enviando=true
    el("dadosSumula").disabled=el("fecharSumula").disabled=true
    el("erroSumula").textContent="Salvando…"
    try {
      const {eventos,zerar,simultaneos,semOcorrencias}=s.revisao
      const ids=eventos.map(e=>e.id)
      const resultado=await apiPut("/jogos/"+s.id+"/finalizar",{
        presentesReais:ids,composicao:{equipes:{1:ids}},
        sumula:{origem:"manual",competicaoId:s.competicaoId,versao:s.versao,
          conferida:true,eventos,semOcorrencias,zerar,simultaneos,
          cienteSuspensos:el("cienteSuspenso").checked}
      })
      if(!atual(s)) return
      if(!resultado.ok) throw new Error(resultado.erro || "Não foi possível finalizar o jogo.")
      fechar()
      mostrarToast("Súmula salva e jogo finalizado. Consulte as suspensões em Competição.")
      await carregarJogosAgendados()
      await carregarHistorico()
    } catch(e){
      if(atual(s)) el("erroSumula").textContent=e.message || "Erro ao finalizar. Tente novamente."
    } finally {
      s.enviando=false
      if(atual(s)) el("dadosSumula").disabled=el("fecharSumula").disabled=false
    }
  }
  return { carregar, selecionar, vinculo, identificar, reiniciar, abrir }
})()

//CRIAR JOGO//

//CRIAR JOGO//

async function criarJogo(){

  let pode = await usuarioTemPermissao("jogos", "criar")

  if(!pode){
    mostrarToast("Sem permissão", "error")
    return
  }

  let data = document.getElementById("dataJogo").value
  let hora = document.getElementById("horaJogo").value
  let local = document.getElementById("localJogo").value
  let tipoJogo = document.getElementById("tipoJogo").value

  if(data === "" || hora === "" || local === ""){
    mostrarToast(
      "Informe a data, a hora e o local antes de criar o jogo.",
      "error"
    )
    return
  }

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    mostrarToast("Selecione uma turma primeiro", "error")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  if(!Number.isInteger(turmaId)){
    mostrarToast("Turma inválida", "error")
    return
  }

  try {

    const copa = sumulas.vinculo()
    if(!copa) return
    const resultado = await apiPost("/jogos", {
  data: data,
  hora: hora,
  local: local,
  turma_id: turmaId,
  tipo_jogo: tipoJogo,
      ...copa
})

    if(!resultado || !resultado.ok){
      mostrarToast(
        resultado?.erro || "Não foi possível criar o jogo.",
        "error"
      )
      return
    }

    const jogoId = resultado.id

    mostrarToast("Jogo criado com sucesso!")

    await carregarJogosAgendados()

    document.getElementById("dataJogo").value = ""
    document.getElementById("horaJogo").value = ""
    document.getElementById("localJogo").value = ""
    document.getElementById("competicaoJogo").value = ""
    sumulas.selecionar()

  } catch(err){

    console.error("ERRO AO CRIAR JOGO:", err)

    mostrarToast(
      err?.erro || "Erro ao criar o jogo.",
      "error"
    )

  }
}

// JOGOS AGENDADOS
async function carregarJogosAgendados(){

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  try {

    let jogos = await apiGet(`/jogos/${turmaId}`)

    jogosAgendados = jogos
  .filter(jogo => jogo.status === "AGENDADO")
  .sort((a, b) => {

    let dataA = `${a.data}T${a.hora || "00:00:00"}`
    let dataB = `${b.data}T${b.hora || "00:00:00"}`

    return new Date(dataA) - new Date(dataB)
  })

mostrarJogosAgendados()
mostrarProximosJogosPainel()

  } catch(err){

    console.error("ERRO AO CARREGAR JOGOS AGENDADOS:", err)

  }
}

function mostrarJogosAgendados(){

  let lista = document.getElementById("listaJogosAgendados")

  if(!lista) return

  lista.innerHTML = ""

  if(jogosAgendados.length === 0){

    lista.innerHTML = `
      <div class="historico-card">
        <div class="historico-header">
          <span>📭 Nenhum jogo agendado.</span>
        </div>
      </div>
    `

    return
  }

  for(let jogo of jogosAgendados){

    let dataFormatada = formatarDataBR(jogo.data)

    let horaFormatada = jogo.hora
      ? jogo.hora.substring(0, 5)
      : "--:--"

  lista.insertAdjacentHTML("beforeend", `
  <div class="historico-card"
     id="jogo-card-${jogo.id}"
     onclick="abrirJogo(${jogo.id})"
     style="cursor:pointer;">

    <div class="historico-header">

      <div>
        <strong>📅 ${dataFormatada}</strong>
        <span>🕒 ${horaFormatada}</span>
        <span>📍 ${jogo.local}</span>
      </div>

      <span>
  🟡 AGENDADO
  ·
  ${String(jogo.tipo_jogo || "rachao").toLowerCase() === "desafio"
    ? "🔵 DESAFIO"
    : "🟢 RACHÃO"}
</span>

    </div>

  </div>
`)
    sumulas.identificar(lista.lastElementChild,jogo.competicao)
  }
}

function mostrarProximosJogosPainel(){

  const container = document.getElementById("painelProximosJogos")

  if(!container) return

  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)

const proximos = (jogosAgendados || [])
  .filter(jogo => {
    const dataJogo = new Date(jogo.data)
    return dataJogo >= hoje
  })
  .slice(0, 3)

  if(proximos.length === 0){

    container.innerHTML = `
      <div class="historico-card">
        <div class="historico-header">
          <span>📭 Nenhum próximo jogo agendado.</span>
        </div>
      </div>
    `

    return
  }

  container.innerHTML = proximos.map(jogo => {

    const dataFormatada = formatarDataBR(jogo.data)
    const horaFormatada = jogo.hora
      ? jogo.hora.substring(0, 5)
      : "--:--"

    const tipoJogo =
      String(jogo.tipo_jogo || "rachao").toLowerCase() === "desafio"
        ? "🔵 Desafio"
        : "🟢 Rachão"

    return `
      <div class="historico-card"
           onclick="abrirJogo(${jogo.id})"
           style="cursor:pointer;">

        <div class="historico-header">
          <div>
            <strong>📅 ${dataFormatada}</strong>
            <span>🕒 ${horaFormatada}</span>
            <span>📍 ${jogo.local || "Local não informado"}</span>
          </div>

          <span>${tipoJogo}</span>
        </div>

      </div>
    `
  }).join("")
}

async function abrirJogo(jogoId){

  const card = document.getElementById(`jogo-card-${jogoId}`)

  if(!card) return

  // Se já estiver aberto, fecha
  const detalheExistente = document.getElementById(
    `detalhe-jogo-${jogoId}`
  )

  if(detalheExistente){
    detalheExistente.remove()
    return
  }

  try {

    const resultado = await apiGet(
      `/jogos/${jogoId}/presencas`
    )

    const jogo = resultado.jogo
    const presencasJogo = resultado.presencas || []
    const jogadoresConfirmados = resultado.confirmados || []

    const turmaSelecionada = JSON.parse(
      localStorage.getItem("turmaSelecionada")
    )

    const ehJogador =
      turmaSelecionada?.perfil === "JOGADOR"

    const detalhe = document.createElement("div")

    detalhe.id = `detalhe-jogo-${jogoId}`

    detalhe.style.padding = "15px"
    detalhe.style.marginTop = "10px"
    detalhe.style.borderTop = "1px solid #ddd"

    // ==================================================
    // JOGADOR
    // ==================================================

    if(ehJogador){

      const presenca = presencasJogo[0]

      if(!presenca){

        detalhe.innerHTML = `
          <div>
            ⚠️ Sua presença não foi encontrada para este jogo.
          </div>
        `

        card.appendChild(detalhe)

        return
      }

      let respostaTexto = "🟡 Você ainda não respondeu"
      let botoes = ""

      if(presenca.resposta === "CONFIRMADO"){

        respostaTexto = "✅ Você confirmou presença"

      }

      if(presenca.resposta === "RECUSADO"){

        respostaTexto = "❌ Você recusou o convite"

      }
      let listaConfirmados = ""

if(jogadoresConfirmados.length > 0){

  listaConfirmados = `
    <div style="
      margin-top:15px;
      padding:12px;
      background:#f0fdf4;
      border-radius:8px;
    ">

      <strong>✅ Já confirmaram presença:</strong>

      <div style="
        margin-top:8px;
        display:flex;
        flex-direction:column;
        gap:4px;
      ">

        ${jogadoresConfirmados.map(p => `
          <div>• ${p.nome}</div>
        `).join("")}

      </div>

    </div>
  `

} else {

  listaConfirmados = `
    <div style="
      margin-top:15px;
      color:#666;
    ">
      Ainda ninguém confirmou presença.
    </div>
  `
}

      // Verifica se o prazo ainda está aberto
      let prazoAberto = true

      if(jogo.hora){

        const agora = new Date()

        const dataJogo = new Date(
          `${String(jogo.data).substring(0,10)}T${String(jogo.hora).substring(0,8)}`
        )

        prazoAberto = agora < dataJogo

      }

      if(jogo.status !== "AGENDADO"){

        prazoAberto = false

      }

      if(prazoAberto){

        botoes = `
          <div style="
            display:flex;
            gap:10px;
            flex-wrap:wrap;
            margin-top:15px;
          ">

            <button
              onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'CONFIRMADO')"
              style="
                background:#16a34a;
                color:white;
                border:none;
                padding:10px 16px;
                border-radius:8px;
                cursor:pointer;
              "
            >
              ✅ Confirmar presença
            </button>

            <button
              onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'RECUSADO')"
              style="
                background:#dc2626;
                color:white;
                border:none;
                padding:10px 16px;
                border-radius:8px;
                cursor:pointer;
              "
            >
              ❌ Recusar convite
            </button>

          </div>
        `

      } else {

        botoes = `
          <div style="
            margin-top:15px;
            color:#666;
          ">
            🔒 O prazo para responder este jogo já terminou.
          </div>
        `

      }

      detalhe.innerHTML = `
        <div style="margin-bottom:10px;">

          <strong>
            📅 ${formatarDataBR(jogo.data)}
          </strong>

          <span style="margin-left:10px;">
            🕒 ${jogo.hora
              ? String(jogo.hora).substring(0,5)
              : "--:--"}
          </span>

          <span style="margin-left:10px;">
            📍 ${jogo.local}
          </span>

        </div>

        <div style="
          padding:12px;
          background:#f8fafc;
          border-radius:8px;
        ">

          <strong>${presenca.nome}</strong>

          <div style="margin-top:8px;">
            ${respostaTexto}
          </div>

          ${listaConfirmados}

          ${botoes}

        </div>
      `

      card.appendChild(detalhe)

      return
    }

    // ==================================================
    // ADMIN
    // ==================================================
    const mensalistasJogo = presencasJogo.filter(
    p => p.tipo_participante !== "CONVIDADO" &&
       p.convidado_id == null
    )

  const convidadosJogo = presencasJogo.filter(
  p => p.tipo_participante === "CONVIDADO" ||
       p.convidado_id != null
  )

    const pendentes = presencasJogo.filter(
      p => p.resposta === "PENDENTE"
    ).length

    const confirmados = presencasJogo.filter(
      p => p.resposta === "CONFIRMADO"
    ).length

    const recusados = presencasJogo.filter(
      p => p.resposta === "RECUSADO"
    ).length

    const agora = new Date()

const dataHoraJogo = new Date(
  `${String(jogo.data).substring(0,10)}T${String(jogo.hora).substring(0,8)}`
)

const jogoJaAconteceu = agora >= dataHoraJogo

// ==================================================
// COMPOSIÇÃO AUTOMÁTICA
// ==================================================

let blocoComposicao = ""

const tipoJogo =
  String(jogo.tipo_jogo || "rachao").toLowerCase()


// ==================================================
// RACHÃO → 2 TIMES
// ==================================================

if(tipoJogo === "rachao"){

  const composicao =
    gerarComposicaoEquilibrada(presencasJogo)

  if(composicao){

    blocoComposicao = `
      <div style="
        margin:20px 0;
        padding:15px;
        background:#f8fafc;
        border:1px solid #e2e8f0;
        border-radius:10px;
      ">

        <h4 style="margin-top:0;">
          ⚽ Composição Automática
        </h4>

          <div class="times-jogo">

          <div style="
            padding:12px;
            background:white;
            border:1px solid #ddd;
            border-radius:8px;
          ">

            <strong>🔵 Time A</strong>

            <ul style="
              margin:10px 0 0 18px;
              padding:0;
            ">

              ${composicao.timeA.map(j => `
                <li style="margin-bottom:5px;">
                  ${j.nome}

                  <span style="
                    color:#666;
                    font-size:13px;
                  ">
                    (${j.posicao || "Sem posição"})
                  </span>
                </li>
              `).join("")}

            </ul>

          </div>


          <div style="
            padding:12px;
            background:white;
            border:1px solid #ddd;
            border-radius:8px;
          ">

            <strong>🔴 Time B</strong>

            <ul style="
              margin:10px 0 0 18px;
              padding:0;
            ">

              ${composicao.timeB.map(j => `
                <li style="margin-bottom:5px;">
                  ${j.nome}

                  <span style="
                    color:#666;
                    font-size:13px;
                  ">
                    (${j.posicao || "Sem posição"})
                  </span>
                </li>
              `).join("")}

            </ul>

          </div>

        </div>

        <div style="
          margin-top:12px;
          color:#666;
          font-size:13px;
        ">
          Equilíbrio: ${composicao.resultado.total}
        </div>

      </div>
    `
  }

}


// ==================================================
// DESAFIO → 1 TIME
// ==================================================

if(tipoJogo === "desafio"){

  const confirmados =
    presencasJogo.filter(
      p => p.resposta === "CONFIRMADO"
    )

  blocoComposicao = `
    <div style="
      margin:20px 0;
      padding:15px;
      background:#f8fafc;
      border:1px solid #e2e8f0;
      border-radius:10px;
    ">

      <h4 style="margin-top:0;">
        ⚽ Jogadores do Desafio
      </h4>

      ${
        confirmados.length === 0
        ? `
          <div style="color:#666;">
            Nenhum jogador confirmado ainda.
          </div>
        `
        : `
          <div style="
            padding:12px;
            background:white;
            border:1px solid #ddd;
            border-radius:8px;
          ">

            <strong>🔵 Equipe</strong>

            <ul style="
              margin:10px 0 0 18px;
              padding:0;
            ">

              ${confirmados.map(j => `
                <li style="margin-bottom:5px;">
                  ${j.nome}

                  <span style="
                    color:#666;
                    font-size:13px;
                  ">
                    (${j.posicao || "Sem posição"} • ${j.nivel || "Sem nível"})
                  </span>
                </li>
              `).join("")}

            </ul>

          </div>
        `
      }

    </div>
  `
}

    detalhe.innerHTML = `
      <div style="margin-bottom:15px;">

        <strong>
          📅 ${formatarDataBR(jogo.data)}
        </strong>

        <span style="margin-left:10px;">
          🕒 ${jogo.hora
            ? String(jogo.hora).substring(0,5)
            : "--:--"}
        </span>

        <span style="margin-left:10px;">
          📍 ${jogo.local}
        </span>

      </div>

      <div style="
        display:flex;
        gap:15px;
        flex-wrap:wrap;
        margin-bottom:15px;
      ">

        <span>🟡 Pendentes: ${pendentes}</span>
        <span>✅ Confirmados: ${confirmados}</span>
        <span>❌ Recusados: ${recusados}</span>

        <div style="
  display:flex;
  gap:10px;
  flex-wrap:wrap;
  margin-top:15px;
">

  <button
    ${jogo.competicao ? "data-abrir-sumula" : `onclick="event.stopPropagation(); finalizarJogo(${jogoId})"`}
    ${jogoJaAconteceu || jogo.competicao ? "" : "disabled"}
    style="
      background:#16a34a;
      color:white;
      border:none;
      padding:10px 16px;
      border-radius:8px;
      cursor:${jogoJaAconteceu || jogo.competicao ? "pointer" : "not-allowed"};
      opacity:${jogoJaAconteceu || jogo.competicao ? "1" : "0.5"};
    "
  >
    ${jogo.competicao ? (jogoJaAconteceu ? "Finalizar jogo" : "Ver suspensões") : "💾 Salvar Jogo"}
  </button>

  <button
    onclick="event.stopPropagation(); excluirJogoAgendado(${jogoId})"
    style="
      background:#dc2626;
      color:white;
      border:none;
      padding:10px 16px;
      border-radius:8px;
      cursor:pointer;
    "
  >
    🗑️ Excluir Jogo
  </button>

    <button
    onclick="event.stopPropagation(); gerarRelacaoJogadoresPDF(${jogoId})"
    style="
      background:#2563eb;
      color:white;
      border:none;
      padding:10px 16px;
      border-radius:8px;
      cursor:pointer;
    "
  >
    📄 Imprimir relação
  </button>

</div>

      </div>

            <h4>👥 Jogadores</h4>

      <div>

            </div>

      ${!jogo.competicao && jogo.status === "AGENDADO" ? `
        <div
  onclick="event.stopPropagation()"
  style="
    margin:15px 0;
    padding:15px;
    background:#f8fafc;
    border:1px solid #e2e8f0;
    border-radius:10px;
  "
>
          <h4 style="margin:0 0 12px;">➕ Adicionar convidado</h4>

          <div style="
  display:grid;
  grid-template-columns:repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap:10px;
  align-items:end;
">
            <div>
              <label for="nomeConvidado-${jogoId}"
                style="display:block; margin-bottom:5px; font-size:13px;">
                Nome
              </label>
              <input
                id="nomeConvidado-${jogoId}"
                type="text"
                maxlength="120"
                placeholder="Nome do convidado"
                style="width:100%; box-sizing:border-box; padding:10px; border:1px solid #cbd5e1; border-radius:7px;"
              >
            </div>

            
<div>
  <label
    for="posicaoConvidado-${jogoId}"
    style="display:block; margin-bottom:5px; font-size:13px;"
  >
    Posição
  </label>

  <select
    id="posicaoConvidado-${jogoId}"
    style="width:100%; box-sizing:border-box; padding:10px; border:1px solid #cbd5e1; border-radius:7px; background:white;"
  >
    <option value="">Selecione a posição</option>
    <option value="Goleiro">Goleiro</option>
    <option value="Zagueiro">Zagueiro</option>
    <option value="Lateral">Lateral</option>
    <option value="Meia">Meia</option>
    <option value="Atacante">Atacante</option>
  </select>
</div>


            <button
              type="button"
              onclick="event.preventDefault(); event.stopPropagation(); adicionarConvidado(${jogoId})"
  style="
  background:#2563eb;
  color:white;
  border:none;
  padding:10px 16px;
  border-radius:7px;
  cursor:pointer;
  height:42px;
  box-sizing:border-box;
  margin:0;
  position:relative;
  top:-1px;
  white-space:normal;
  grid-column:1 / -1;
  width:clamp(min(210px, 100%), 25%, 100%);
  height:42px;
  box-sizing:border-box;
  margin-top:0;
"
            >
              Adicionar convidado
            </button>
          </div>

          <small style="display:block; margin-top:8px; color:#64748b;">
            Atenção! O convidado será registrado somente neste jogo.
          </small>
        </div>
      ` : ""}

      ${blocoComposicao}


<h4>👥 ${jogo.competicao ? "Atletas inscritos" : "Mensalistas"} (${mensalistasJogo.length})</h4>

${mensalistasJogo.map(p => {

  let statusTexto =
    p.resposta === "CONFIRMADO"
      ? "✅ Confirmado"
      : p.resposta === "RECUSADO"
        ? "❌ Recusado"
        : "🟡 Pendente"

  let botoesAdmin = ""

  if(jogo.status === "AGENDADO"){

    botoesAdmin = `
      <div style="
        display:flex;
        gap:8px;
        flex-wrap:wrap;
        margin-top:8px;
      ">

        <button
          onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'CONFIRMADO', ${p.jogador_id})"
          style="background:#16a34a;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
        >✅ Confirmar</button>

        <button
          onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'RECUSADO', ${p.jogador_id})"
          style="background:#dc2626;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
        >❌ Recusar</button>

        ${
          p.resposta !== "PENDENTE"
          ? `
            <button
              onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'PENDENTE', ${p.jogador_id})"
              style="background:#6b7280;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
            >↩ Pendente</button>
          `
          : ""
        }

      </div>
    `
  }

  return `
    <div style="padding:10px 0;border-bottom:1px solid #eee;">
          <div class="resumo-presenca">
        <strong>${p.nome}</strong>
        <span>${statusTexto}</span>
        <span style="color:#666;font-size:13px;">
          ${p.resposta_em
            ? `📅 ${formatarDataBR(String(p.resposta_em).substring(0,10))}
               🕒 ${String(p.resposta_em).substring(11,16)}`
            : ""}
        </span>
      </div>
      ${botoesAdmin}
    </div>
  `
}).join("")}

<div ${jogo.competicao ? "hidden" : ""} style="margin-top:25px;padding-top:15px;border-top:2px solid #e5e7eb;">
  <h4>👤 Convidados (${convidadosJogo.length})</h4>

  ${
    convidadosJogo.length > 0
      ? convidadosJogo.map(p => {

          let statusTexto =
            p.resposta === "CONFIRMADO"
              ? "✅ Confirmado"
              : p.resposta === "RECUSADO"
                ? "❌ Recusado"
                : "🟡 Pendente"

          let botoesAdmin = ""

          if(jogo.status === "AGENDADO"){

            botoesAdmin = `
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">

                <button
                  onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'CONFIRMADO', null, ${p.convidado_id})"
                  style="background:#16a34a;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
                >✅ Confirmar</button>

                <button
                  onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'RECUSADO', null, ${p.convidado_id})"
                  style="background:#dc2626;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
                >❌ Recusar</button>

                ${
                  p.resposta !== "PENDENTE"
                  ? `
                    <button
                      onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'PENDENTE', null, ${p.convidado_id})"
                      style="background:#6b7280;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
                    >↩ Pendente</button>
                  `
                  : ""
                }

              </div>
            `
          }

          return `
            <div style="padding:10px 0;border-bottom:1px solid #eee;">
              <div class="resumo-presenca">
                <strong>${p.nome}</strong>
                <span>${statusTexto}</span>
                <span style="color:#666;font-size:13px;">
                  ${p.resposta_em
                    ? `📅 ${formatarDataBR(String(p.resposta_em).substring(0,10))}
                       🕒 ${String(p.resposta_em).substring(11,16)}`
                    : ""}
                </span>
              </div>
              ${botoesAdmin}
            </div>
          `
        }).join("")
      : `<p style="color:#64748b;font-size:14px;">Nenhum convidado adicionado a este jogo.</p>`
  }
</div>


      </div>
    `

    if(jogo.competicao){
      const acao = detalhe.querySelector("[data-abrir-sumula]")
      acao.onclick = e => {
        e.stopPropagation()
        sumulas.abrir(jogo.competicao,jogoId,jogoJaAconteceu)
      }
    }
    card.appendChild(detalhe)

  } catch(err){

    console.error(
      "ERRO AO ABRIR JOGO:",
      err
    )

    mostrarToast(
      "Erro ao abrir o jogo.",
      "error"
    )

  }
}

async function excluirJogoAgendado(jogoId){

  if(!confirm(
    "Deseja realmente excluir este jogo?\n\n" +
    "As respostas de presença também serão excluídas."
  )){
    return
  }

  try {

    const resultado = await apiDelete(
      `/jogos/${jogoId}`
    )

    if(!resultado || !resultado.ok){

      mostrarToast(
        resultado?.erro || "Não foi possível excluir o jogo.",
        "error"
      )

      return
    }

    mostrarToast("Jogo excluído com sucesso!")

    // Fecha qualquer detalhe aberto
    const detalhe = document.getElementById(
      `detalhe-jogo-${jogoId}`
    )

    if(detalhe){
      detalhe.remove()
    }

    // Atualiza a lista de jogos
    await carregarJogosAgendados()

  } catch(err){

    console.error(
      "ERRO AO EXCLUIR JOGO:",
      err
    )

    mostrarToast(
      "Erro ao excluir o jogo.",
      "error"
    )

  }
}

async function adicionarConvidado(jogoId){

  const campoNome = document.getElementById(
    `nomeConvidado-${jogoId}`
  )

  const campoPosicao = document.getElementById(
    `posicaoConvidado-${jogoId}`
  )

  const nome = campoNome?.value.trim() || ""
  const posicao = campoPosicao?.value.trim() || ""

  if(!nome){
    mostrarToast("Informe o nome do convidado.", "error")
    campoNome?.focus()
    return
  }

  try {

        console.log("Cadastrando convidado:", {
      jogoId,
      nome,
      posicao
    })

    const resultado = await apiPost(
      `/jogos/${jogoId}/convidados`,
      {
        nome,
        posicao
      }
    )

        console.log("Resposta do cadastro:", resultado)

    if(!resultado || !resultado.ok){
      mostrarToast(
        resultado?.erro ||
        "Não foi possível adicionar o convidado.",
        "error"
      )
      return
    }

    mostrarToast(
      "Convidado adicionado e confirmado com sucesso!"
    )

    const detalhe = document.getElementById(
      `detalhe-jogo-${jogoId}`
    )

    // Fecha o detalhe atual antes de reabri-lo
    if(detalhe){
      detalhe.remove()
    }

    // Reabre o detalhe para atualizar a lista
    await abrirJogo(jogoId)

  } catch(err){

    console.error(
      "ERRO AO ADICIONAR CONVIDADO:",
      err
    )

    mostrarToast(
      "Erro ao adicionar convidado.",
      "error"
    )

  }
}

async function responderPresenca(
  jogoId,
  resposta,
  jogadorId = null,
  convidadoId = null
){

  try {

    const dados = {
      resposta: resposta
    }
   
    // Quando o ADMIN estiver alterando a resposta
    // de um jogador específico
    if(jogadorId !== null && jogadorId !== undefined){
      dados.jogador_id = jogadorId
    }

    // Quando o ADMIN estiver alterando a resposta
    // de um convidado específico
    if(convidadoId !== null && convidadoId !== undefined){
      dados.convidado_id = convidadoId
    }

    const resultado = await apiPut(
      `/jogos/${jogoId}/presenca`,
      dados
    )

    if(!resultado || !resultado.ok){

      mostrarToast(
        resultado?.erro ||
        "Não foi possível registrar a resposta.",
        "error"
      )

      return
    }

    mostrarToast(
      resposta === "CONFIRMADO"
        ? "Presença confirmada!"
        : "Convite recusado."
    )

    // Fecha o detalhe atual
    const detalhe = document.getElementById(
      `detalhe-jogo-${jogoId}`
    )

    if(detalhe){
      detalhe.remove()
    }

    // Reabre para mostrar a resposta atualizada
    await abrirJogo(jogoId)

  } catch(err){

    console.error(
      "ERRO AO RESPONDER PRESENÇA:",
      err
    )

    mostrarToast(
      "Erro ao registrar resposta.",
      "error"
    )

  }
}

// ==================================================
// FINALIZAR JOGO
// ==================================================


async function finalizarJogo(jogoId){

  try {

    // Busca novamente os dados atuais do jogo
    const resultado =
      await apiGet(`/jogos/${jogoId}/presencas`)

    const jogo = resultado.jogo
    const presencasJogo = resultado.presencas || []

    if(jogo.competicao){
      return sumulas.abrir(jogo.competicao,jogoId,true)
    }
    // Participantes que confirmaram presença
    const confirmados =
      presencasJogo.filter(
        p => p.resposta === "CONFIRMADO"
      )

    // Identifica jogadores cadastrados e convidados
    // Jogador cadastrado: envia o ID numérico
    // Convidado: envia o tipo e o ID do convidado
    const identificarParticipante = participante => {

      if(participante.convidado_id !== null &&
         participante.convidado_id !== undefined){

        return {
          tipo: "CONVIDADO",
          id: Number(participante.convidado_id)
        }

      }

      return Number(participante.jogador_id)

    }

    const presentesReais =
      confirmados.map(identificarParticipante)

    let composicaoFinal

    // ==============================================
    // DESAFIO
    // ==============================================

    if(
      String(jogo.tipo_jogo || "rachao").toLowerCase()
      === "desafio"
    ){

      composicaoFinal = {
        equipes: {
          1: presentesReais
        }
      }

    }

    // ==============================================
    // RACHÃO
    // ==============================================

    else {

      const composicao =
        gerarComposicaoEquilibrada(
          presencasJogo
        )

      // Menos de 2 confirmados
      if(!composicao){

        composicaoFinal = {
          equipes: {
            1: presentesReais,
            2: []
          }
        }

      } else {

        composicaoFinal = {

          equipes: {

            1: composicao.timeA.map(
              identificarParticipante
            ),

            2: composicao.timeB.map(
              identificarParticipante
            )

          }

        }

      }

    }

    // ==============================================
    // ENVIA PARA O BACKEND
    // ==============================================

    const resposta =
      await apiPut(
        `/jogos/${jogoId}/finalizar`,
        {
          presentesReais,
          composicao: composicaoFinal
        }
      )

    if(!resposta || !resposta.ok){

      mostrarToast(
        resposta?.erro ||
        "Não foi possível finalizar o jogo.",
        "error"
      )

      return
    }

    mostrarToast(
      "Jogo finalizado com sucesso!"
    )

    // Atualiza jogos agendados
    await carregarJogosAgendados()

    // Atualiza histórico
    await carregarHistorico()

  } catch(err){

    console.error(
      "ERRO AO FINALIZAR JOGO:",
      err
    )

    mostrarToast(
      "Erro ao finalizar o jogo. Verifique os dados e tente novamente.",
      "error"
    )

  }

}

// ==================================================
// MOTOR DE EQUILÍBRIO DOS TIMES
// ==================================================

function pesoNivel(nivel){

  const valor = String(nivel || "").toLowerCase()

  if(valor === "ouro") return 3
  if(valor === "prata") return 2
  if(valor === "bronze") return 1

  return 0
}

// --------------------------------------------------
// EMBARALHAR
// --------------------------------------------------

function embaralharJogadores(lista){

  const copia = [...lista]

  for(let i = copia.length - 1; i > 0; i--){

    const j = Math.floor(Math.random() * (i + 1))

    const temp = copia[i]
    copia[i] = copia[j]
    copia[j] = temp

  }

  return copia
}

// --------------------------------------------------
// CONTAR POSIÇÕES
// --------------------------------------------------

function contarPosicoes(time){

  const contagem = {}

  for(const jogador of time){

    const posicao =
      String(jogador.posicao || "").trim()

    // Jogador sem posição não entra
    // no cálculo de equilíbrio das posições.
    if(!posicao){
      continue
    }

    if(!contagem[posicao]){
      contagem[posicao] = 0
    }

    contagem[posicao]++

  }

  return contagem
}

// --------------------------------------------------
// CALCULAR DESEQUILÍBRIO
// --------------------------------------------------

function calcularDesequilibrioTimes(timeA, timeB){

  // ----------------------------------------------
  // QUANTIDADE
  // ----------------------------------------------

  const diferencaQuantidade =
    Math.abs(timeA.length - timeB.length)

  let penalidadeQuantidade = 0

  // Diferença maior que 1 nunca deve acontecer
  if(diferencaQuantidade > 1){
    penalidadeQuantidade = 100000
  }

  // ----------------------------------------------
  // POSIÇÕES
  // ----------------------------------------------

  const posicoesA = contarPosicoes(timeA)
  const posicoesB = contarPosicoes(timeB)

  const todasPosicoes = new Set([
    ...Object.keys(posicoesA),
    ...Object.keys(posicoesB)
  ])

  let penalidadePosicao = 0
  let diferencaPosicoes = 0

  for(const posicao of todasPosicoes){

    const quantidadeA =
      posicoesA[posicao] || 0

    const quantidadeB =
      posicoesB[posicao] || 0

    const diferenca =
      Math.abs(quantidadeA - quantidadeB)

    diferencaPosicoes += diferenca

    // Diferença 1 = 20
    // Diferença 2 = 80
    // Diferença 3 = 180
    penalidadePosicao +=
      (diferenca * diferenca) * 20

  }

  // ----------------------------------------------
  // NÍVEL
  // ----------------------------------------------

  let nivelA = 0
  let nivelB = 0

  for(const jogador of timeA){
    nivelA += pesoNivel(jogador.nivel)
  }

  for(const jogador of timeB){
    nivelB += pesoNivel(jogador.nivel)
  }

  const diferencaNivel =
    Math.abs(nivelA - nivelB)

  const penalidadeNivel =
    (diferencaNivel * diferencaNivel) * 5


  // ----------------------------------------------
  // RESULTADO
  // ----------------------------------------------

  const total =
    penalidadeQuantidade +
    penalidadePosicao +
    penalidadeNivel

  return {

    total,

    quantidade: {
      timeA: timeA.length,
      timeB: timeB.length,
      diferenca: diferencaQuantidade
    },

    posicoes: {
      diferenca: diferencaPosicoes,
      penalidade: penalidadePosicao
    },

    nivel: {
      timeA: nivelA,
      timeB: nivelB,
      diferenca: diferencaNivel,
      penalidade: penalidadeNivel
    }

  }

}

// --------------------------------------------------
// CRIA DIVISÃO INICIAL
// --------------------------------------------------

function criarDivisaoInicial(jogadores){

  const quantidadeA =
    Math.ceil(jogadores.length / 2)

  const quantidadeB =
    Math.floor(jogadores.length / 2)

  let timeA = []
  let timeB = []

  // Embaralha para não repetir sempre a mesma divisão
  const ordem =
    embaralharJogadores(jogadores)

  // Coloca jogadores mais fortes primeiro
  // mantendo alguma aleatoriedade
  ordem.sort((a, b) => {

    const nivelA = pesoNivel(a.nivel)
    const nivelB = pesoNivel(b.nivel)

    return nivelB - nivelA

  })


  for(const jogador of ordem){

    if(timeA.length >= quantidadeA){

      timeB.push(jogador)
      continue

    }

    if(timeB.length >= quantidadeB){

      timeA.push(jogador)
      continue

    }

    const resultadoA =
      calcularDesequilibrioTimes(
        [...timeA, jogador],
        [...timeB]
      )

    const resultadoB =
      calcularDesequilibrioTimes(
        [...timeA],
        [...timeB, jogador]
      )

    if(resultadoA.total <= resultadoB.total){

      timeA.push(jogador)

    } else {

      timeB.push(jogador)

    }

  }

  return {
    timeA,
    timeB
  }

}


// --------------------------------------------------
// MELHORA A DIVISÃO ATRAVÉS DE TROCAS
// --------------------------------------------------

function melhorarDivisao(timeAInicial, timeBInicial){

  let timeA = [...timeAInicial]
  let timeB = [...timeBInicial]

  let atual =
    calcularDesequilibrioTimes(
      timeA,
      timeB
    )

  let melhorou = true
  let tentativas = 0

  while(melhorou && tentativas < 100){

    melhorou = false
    tentativas++

    let melhorTroca = null
    let melhorPontuacao = atual.total


    for(let i = 0; i < timeA.length; i++){

      for(let j = 0; j < timeB.length; j++){

        const novoA = [...timeA]
        const novoB = [...timeB]

        const jogadorA = novoA[i]
        const jogadorB = novoB[j]

        novoA[i] = jogadorB
        novoB[j] = jogadorA

        const resultado =
          calcularDesequilibrioTimes(
            novoA,
            novoB
          )

        if(resultado.total < melhorPontuacao){

          melhorPontuacao = resultado.total

          melhorTroca = {
            timeA: novoA,
            timeB: novoB,
            resultado
          }

        }

      }

    }


    if(melhorTroca){

      timeA = melhorTroca.timeA
      timeB = melhorTroca.timeB
      atual = melhorTroca.resultado

      melhorou = true

    }

  }

  return {
    timeA,
    timeB,
    resultado: atual
  }

}


// --------------------------------------------------
// GERA A MELHOR COMPOSIÇÃO ENCONTRADA
// --------------------------------------------------

function gerarComposicaoEquilibrada(jogadoresConfirmados){

  if(!Array.isArray(jogadoresConfirmados)){
    return null
  }

  if(jogadoresConfirmados.length < 2){
    return null
  }

  const jogadores =
    jogadoresConfirmados.filter(
      jogador =>
        jogador &&
        jogador.resposta === "CONFIRMADO"
    )


  if(jogadores.length < 2){
    return null
  }


  let melhor = null


  // Faz várias tentativas para encontrar
  // uma combinação ainda melhor.
  const quantidadeTentativas =
    Math.min(60, Math.max(20, jogadores.length * 2))


  for(let tentativa = 0;
      tentativa < quantidadeTentativas;
      tentativa++){

    const inicial =
      criarDivisaoInicial(jogadores)

    const resultado =
      melhorarDivisao(
        inicial.timeA,
        inicial.timeB
      )

    if(
      !melhor ||
      resultado.resultado.total < melhor.resultado.total
    ){

      melhor = resultado

    }

  }

  if(!melhor){
    return null
  }

  return {

    timeA: melhor.timeA,
    timeB: melhor.timeB,

    resultado: melhor.resultado

  }

}

// ==================================================
// TESTE TEMPORÁRIO DO MOTOR
// ==================================================

async function testarComposicaoJogo(jogoId){

  try {

    const resultado = await apiGet(
      `/jogos/${jogoId}/presencas`
    )

    const presencasConfirmadas =
      (resultado.presencas || []).filter(
        p => p.resposta === "CONFIRMADO"
      )

    console.log(
      "JOGADORES CONFIRMADOS:",
      presencasConfirmadas
    )

    const composicao =
      gerarComposicaoEquilibrada(
        presencasConfirmadas
      )

    console.log(
      "COMPOSIÇÃO ENCONTRADA:",
      composicao
    )

    return composicao

  } catch(err){

    console.error(
      "ERRO NO TESTE DA COMPOSIÇÃO:",
      err
    )

  }

}

window.testarComposicaoJogo = testarComposicaoJogo

async function carregarHistorico(){

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  historicoJogos = (await apiGet(`/jogos/${turmaId}`))
  .filter(jogo => jogo.status === "FINALIZADO")

  mostrarHistorico()
}

function mostrarHistorico(){

  let lista = document.getElementById("historicoJogos")

  lista.innerHTML = ""

  historicoJogos.sort(
    (a, b) => new Date(b.data) - new Date(a.data)
  )

  for(let i = historicoJogos.length - 1; i >= 0; i--){

    let jogo = historicoJogos[i]

    let dataFormatada =
      formatarDataBR(jogo.data)

    let composicao =
      Array.isArray(jogo.composicao)
        ? jogo.composicao
        : []

    let tipoJogo =
      String(jogo.tipo_jogo || "rachao").toLowerCase()

    let equipe1 =
      composicao.filter(
        j => Number(j.equipe) === 1
      )

    let equipe2 =
      composicao.filter(
        j => Number(j.equipe) === 2
      )


    // ==================================================
    // COMPOSIÇÃO
    // ==================================================

    let blocoComposicao = ""

    if(composicao.length === 0){

      blocoComposicao = `
        <details>
          <summary style="
            cursor:pointer;
            font-weight:bold;
            padding:8px 0;
          ">
            ⚽ Composição
          </summary>

          <div style="
            margin-top:10px;
            color:#666;
          ">
            Composição não registrada para este jogo.
          </div>
        </details>
      `

    }

    else if(tipoJogo === "desafio"){

      blocoComposicao = `
        <details open>
          <summary style="
            cursor:pointer;
            font-weight:bold;
            padding:8px 0;
          ">
            ⚽ Equipe do Desafio
          </summary>

          <div style="
            margin-top:10px;
            padding:12px;
            background:white;
            border:1px solid #ddd;
            border-radius:8px;
          ">

            <ul style="
              margin:0 0 0 18px;
              padding:0;
            ">

              ${equipe1.map(j => `
                <li style="margin-bottom:5px;">
                  ${j.jogador_nome}

                  <span style="
                    color:#666;
                    font-size:13px;
                  ">
                    (${j.posicao || "Sem posição"})
                  </span>
                </li>
              `).join("")}

            </ul>

          </div>

        </details>
      `

    }

    else {

      blocoComposicao = `
        <details open>

          <summary style="
            cursor:pointer;
            font-weight:bold;
            padding:8px 0;
          ">
            ⚽ Composição do Rachão
          </summary>

          <div class="times-jogo" style="margin-top:10px;">

            <div style="
              padding:12px;
              background:white;
              border:1px solid #ddd;
              border-radius:8px;
            ">

              <strong>🔵 Time A</strong>

              <ul style="
                margin:10px 0 0 18px;
                padding:0;
              ">

                ${equipe1.map(j => `
                  <li style="margin-bottom:5px;">
                    ${j.jogador_nome}

                    <span style="
                      color:#666;
                      font-size:13px;
                    ">
                      (${j.posicao || "Sem posição"})
                    </span>
                  </li>
                `).join("")}

              </ul>

            </div>


            <div style="
              padding:12px;
              background:white;
              border:1px solid #ddd;
              border-radius:8px;
            ">

              <strong>🔴 Time B</strong>

              <ul style="
                margin:10px 0 0 18px;
                padding:0;
              ">

                ${equipe2.map(j => `
                  <li style="margin-bottom:5px;">
                    ${j.jogador_nome}

                    <span style="
                      color:#666;
                      font-size:13px;
                    ">
                      (${j.posicao || "Sem posição"})
                    </span>
                  </li>
                `).join("")}

              </ul>

            </div>

          </div>

        </details>
      `
    }


    // ==================================================
    // HISTÓRICO
    // ==================================================

    lista.innerHTML += `
      <div class="historico-card">

        <div
          class="historico-header"
          onclick="toggleJogo(${i})"
          style="cursor:pointer;"
        >

          <strong>
            📅 ${dataFormatada}
          </strong>

          <span>
  ${
    String(jogo.tipo_jogo || "rachao").toLowerCase() === "desafio"
      ? "🔵 DESAFIO"
      : "🟢 RACHÃO"
  }
</span>

          <span>
            📍 ${jogo.local}
          </span>

        </div>

        <div
          class="historico-body"
          id="jogo-${i}"
          style="display:none;"
        >

          <details>

            <summary style="
              cursor:pointer;
              font-weight:bold;
              padding:8px 0;
            ">
              ✅ Presentes (${jogo.presentes.length})
            </summary>

            <ul style="
              margin:10px 0 10px 18px;
            ">
              ${jogo.presentes
                .map(p => `<li>${p}</li>`)
                .join("")}
            </ul>

          </details>


          <details>

            <summary style="
              cursor:pointer;
              font-weight:bold;
              padding:8px 0;
            ">
              ❌ Faltaram (${jogo.faltaram.length})
            </summary>

            <ul style="
              margin:10px 0 10px 18px;
            ">
              ${jogo.faltaram
                .map(f => `<li>${f}</li>`)
                .join("")}
            </ul>

          </details>


          <div style="
            margin-top:10px;
          ">
            ${blocoComposicao}
          </div>


        </div>

      </div>
    `
  }
}

async function removerJogo(id){

  console.log("CLICOU REMOVER:", id)

  if(!id){
    mostrarToast("ID inválido")
    return
  }

  await apiDelete(`/jogos/${id}`)

  await carregarHistorico()

}

//RANKING//

async function carregarRanking(){

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  // 🔥 GARANTE QUE HISTÓRICO ESTÁ CARREGADO
  if(historicoJogos.length === 0){
    await carregarHistorico()
  }

  let dados = await apiGet(`/ranking/${turmaId}`)

  console.log("DADOS RANKING:", dados)

  ranking = {}

  for(let i = 0; i < dados.length; i++){
    ranking[dados[i].nome] = dados[i].presencas
  }

  mostrarRanking()
}

function mostrarRanking(){

  let lista = document.getElementById("rankingPresenca")

  if(!lista) return

  lista.innerHTML = ""

  // 🔥 USA O RANKING GLOBAL (DO BACKEND)
  let rankingArray = []

  for(let nome in ranking){
    rankingArray.push({
      nome: nome,
      presencas: ranking[nome]
    })
  }

  rankingArray.sort((a,b) => b.presencas - a.presencas)

 // let limite = mostrarTodosRanking ? rankingArray.length : 3
 let limite = mostrarTodosRanking
  ? rankingArray.length
  : Math.min(8, rankingArray.length)

  for(let i=0; i < limite; i++){

    let posicao = i + 1

    let medalha = ""
    if(posicao === 1) medalha = "🥇"
    else if(posicao === 2) medalha = "🥈"
    else if(posicao === 3) medalha = "🥉"

lista.innerHTML += `
  <li class="ranking-item">

    <div class="ranking-header" onclick="toggleRanking(${i})">

      <div class="ranking-left">
        <span class="ranking-pos">${medalha} ${posicao}º</span>
        <span class="ranking-nome">${rankingArray[i].nome}</span>
      </div>
      
      <div class="ranking-right">
        <span class="ranking-pontos">${rankingArray[i].presencas} jogos</span>
      </div>


    </div>

    <!-- 🔥 ESCONDIDO POR PADRÃO -->
    <div class="ranking-body" id="ranking-${i}">
      ${gerarGraficoJogador(rankingArray[i].nome)}
    </div>

  </li>
`
  }
if(rankingArray.length > 3){

  lista.innerHTML += `
    <div style="text-align:center; margin-top:10px;">
      <button onclick="toggleRankingLista()" style="padding:8px 16px; border:none; border-radius:8px; cursor:pointer;">
        ${mostrarTodosRanking ? "🔼 Ocultar" : "🔽 Ver mais"}
      </button>
    </div>
  `
}
}

async function removerRanking(nome){

  // 🔥 VALIDA PERMISSÃO PRIMEIRO
  let pode = await usuarioTemPermissao("ranking", "excluir")

  if(!pode){
    mostrarToast("Você não tem autorização para excluir ranking", "error")
    return
  }

  // 🔥 CONFIRMAÇÃO
  if(!confirm("Deseja remover esse jogador do ranking?")) return

  console.log("🗑️ REMOVENDO:", nome)

  await apiDelete(`/ranking/${encodeURIComponent(nome)}`)

  // 🔥 ATUALIZA DO BANCO
  await carregarRanking()
}

async function excluirHistorico(id){

  // 🔥 VALIDA PERMISSÃO
  let pode = await usuarioTemPermissao("historico", "excluir")

  if(!pode){
    mostrarToast("Você não tem autorização para excluir histórico", "error")
    return
  }

  // 🔥 CONFIRMAÇÃO
  if(!confirm("Deseja excluir este histórico?")) return

  await apiDelete(`/jogos/${id}`)

  mostrarToast("Histórico removido com sucesso!")

  // 🔥 ATUALIZA TELA
  await carregarHistorico()
}

function toggleRanking(index){

  let el = document.getElementById("ranking-" + index)

  if(el.style.display === "none" || el.style.display === ""){
    el.style.display = "block"
  } else {
    el.style.display = "none"
  }
}

function gerarGraficoJogador(nome){

  let meses = {}

  for(let jogo of historicoJogos){

    let data = new Date(jogo.data)
    let mes = data.toLocaleString("pt-BR", { month: "short" })

    let presentes = jogo.presentes || []

    if(typeof presentes === "string"){
      try{
        presentes = JSON.parse(presentes)
      }catch{
        presentes = []
      }
    }

    if(!meses[mes]){
      meses[mes] = { total: 0, presencas: 0 }
    }

    meses[mes].total++

    if(presentes.includes(nome)){
      meses[mes].presencas++
    }
  }

  let html = ""

  for(let mes in meses){

    let total = meses[mes].total
    let pres = meses[mes].presencas

    let percentual = total > 0 ? Math.round((pres / total) * 100) : 0

html += `
  <div style="margin-bottom:10px;">
    
    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
      <small>${mes}</small>
      <strong>${percentual}%</strong>
    </div>

    <div class="barra">
      <div class="progresso" style="width:${percentual}%"></div>
    </div>

  </div>
`
  }

  return html
}

async function mostrarSecao(secao){

  // 🔥 BLOQUEIO DE CONFIGURAÇÕES
  if(secao === "configuracoes"){

    let pode = await usuarioTemPermissao("configuracoes", "acessar")

    if(!pode){
      mostrarToast("Sem acesso a configurações", "error")
      return
    }
  }

  // 🔥 ESCONDE TODAS AS SEÇÕES
  document.querySelectorAll(".secao").forEach(s => {
    s.style.display = "none"
  })

  // 🔥 MOSTRA A SEÇÃO SELECIONADA
  const ativa = document.getElementById(secao)

  if(!ativa){
    console.error("Seção não encontrada:", secao)
    return
  }

  ativa.style.display = "block"

  // 🔥 CARREGAMENTOS ESPECÍFICOS
  if(secao === "jogos"){
    await carregarJogosAgendados()
  }

  if(secao === "ranking"){
    await carregarRanking()
  }

  if(secao === "historico"){
    await carregarHistorico()
  }

}

function toggleJogo(index){

  let el = document.getElementById("jogo-" + index)

  if(el.style.display === "none"){
    el.style.display = "block"
  } else {
    el.style.display = "none"
  }
}

function toggleRankingLista(){
  mostrarTodosRanking = !mostrarTodosRanking
  mostrarRanking()
}

function toggleCadastroJogo(){

  let formulario = document.getElementById("formularioCadastroJogo")
  let titulo = document.getElementById("tituloCadastroJogo")

  if(!formulario || !titulo) return

  let aberto = formulario.style.display === "block"

  formulario.style.display = aberto ? "none" : "block"

  if(!aberto) sumulas.carregar()
  titulo.textContent = aberto
    ? "▶ Cadastrar novo jogo"
    : "▼ Cadastrar novo jogo"
}

function toggleJogosAgendados(){

  let lista = document.getElementById("listaJogosAgendados")
  let titulo = document.getElementById("tituloJogosAgendados")

  if(!lista || !titulo) return

  let aberto = lista.style.display === "block"

  lista.style.display = aberto ? "none" : "block"

  titulo.textContent = aberto
    ? "▶ Jogos Agendados"
    : "▼ Jogos Agendados"
}