// O servidor confirma o perfil por turma. Esta camada só controla a interface.
const acessos = (() => {
  const el = id => document.getElementById(id)
  const ler = chave => JSON.parse(localStorage.getItem(chave))
  const perfis = {ADMIN:"Administrador", JOGADOR:"Jogador"}
  const nomePerfil = u => u.perfil==="ADMIN" && u.jogador_id ? "Administrador e jogador" : perfis[u.perfil]
  const participa = () => el("perfilUsuario").value==="JOGADOR" || el("adminAtleta").checked
  let atual = null, edicao = null, versao = 0, consulta = 0
  // A preferência é desta aba e só vale para o vínculo confirmado pelo servidor.
  const chaveVisao = () => [atual.turma_id,atual.usuario_turma_id,atual.jogador_id].join("/")
  const duplo = () => atual?.perfil==="ADMIN" && !!atual.jogador_id
  const jogador = () => atual?.perfil==="JOGADOR" || (duplo() && sessionStorage.getItem("visaoAtleta")===chaveVisao())
  const administrador = () => atual?.perfil==="ADMIN" && !jogador()
  const turmaId = () => atual?.turma_id

  function trocarVisao() {
    if (!duplo() || !pertence(atual)) return
    if (jogador()) sessionStorage.removeItem("visaoAtleta")
    else sessionStorage.setItem("visaoAtleta",chaveVisao())
    location.reload()
  }

  function botaoVisao() {
    el("trocarVisao").hidden = !duplo()
    el("rotuloVisao").textContent = jogador() ? "Voltar à gestão" : "Visão do jogador"
  }
  const pertence = s => !!s && atual===s && Number(ler("turmaSelecionada")?.turma_id)===Number(s.turma_id)
  const criar = (tag, texto) => {
    const n=document.createElement(tag)
    n.textContent=texto || ""
    return n
  }

  function limpar() {
    versao++
    consulta++
    atual = edicao = null
    el("trocarVisao").hidden = true
    meuPainel.limpar()
    if (el("dialogAcesso").open) el("dialogAcesso").close()
    el("formAcesso").reset()
    el("listaUsuarios").replaceChildren()
    el("tabelaAcessos").hidden=true
    for(const id of ["estadoUsuarios","turmaAcessos","alvoAcesso","avisoAcesso","erroAcesso"]) el(id).textContent=""
  }

  async function sincronizar() {
    const v=++versao
    const token=localStorage.getItem("token")
    const turmas=await apiGet("/turmas")
    if (v!==versao || token!==localStorage.getItem("token")) return null
    if (!Array.isArray(turmas)) throw Error("Não foi possível verificar os vínculos.")
    const disponiveis=turmas.filter(t=>["ADMIN","JOGADOR"].includes(t.perfil))
    const salva=ler("turmaSelecionada")
    atual=disponiveis.find(t=>Number(t.turma_id)===Number(salva?.turma_id)) || null
    localStorage.setItem("turmasUsuario",JSON.stringify(disponiveis))
    if (atual) localStorage.setItem("turmaSelecionada",JSON.stringify(atual))
    else localStorage.removeItem("turmaSelecionada")
    return {turma:atual, turmas:disponiveis}
  }

  function podeVer(secao) {
    if (secao==="meuPainel") return pertence(atual) && jogador()
    return pertence(atual) && (administrador() || ["jogadores","jogos","ranking","historico"].includes(secao))
  }

  function botao(label,acao) {
    const b=criar("button",label)
    b.type="button"
    b.className="bt-claro"
    b.onclick=acao
    return b
  }

  async function listar() {
    const s=atual,v=++consulta
    if (!pertence(s) || !administrador()) return
    el("turmaAcessos").textContent=s.turma_nome
    el("tabelaAcessos").hidden=true
    el("estadoUsuarios").textContent="Carregando usuários…"
    el("listaUsuarios").replaceChildren()
    try {
      const lista=await apiGet("/usuarios/"+s.turma_id)
      if (!pertence(s) || v!==consulta) return
      for (const u of lista) {
        const tr=criar("tr")
        const nome=criar("td",u.nome)
        if (u.jogador_nome && u.jogador_nome!==u.nome) nome.appendChild(criar("small",u.jogador_nome))
        const perfil=criar("td")
        const etiqueta=criar("span",nomePerfil(u))
        etiqueta.className=u.perfil==="ADMIN" ? "perfil-admin" : "perfil-atleta"
        perfil.appendChild(etiqueta)
        const opcoes=criar("td")
        if(Number(u.usuario_turma_id)===Number(s.usuario_turma_id)) {
          nome.appendChild(criar("small","Seu acesso"))
          opcoes.append(botao(u.jogador_id ? "Meu atleta" : "Vincular meu atleta",()=>abrir(u)))
        }
        else opcoes.append(botao("Editar perfil",()=>abrir(u)),botao("Remover",()=>abrir(u,true)))
        tr.append(nome,criar("td",u.email || u.cpf || "—"),perfil,opcoes)
        el("listaUsuarios").appendChild(tr)
      }
      el("estadoUsuarios").textContent=lista.length ? "" : "Nenhum usuário nesta turma."
      el("tabelaAcessos").hidden=!lista.length
    } catch {
      if (pertence(s) && v===consulta) el("estadoUsuarios").textContent="Não foi possível listar os acessos. Abra a aba novamente."
    }
  }

  function preencher() {
    const atleta=jogadores.find(j=>Number(j.id)===Number(el("jogadorUsuario").value))
    el("nomeUsuario").value=atleta?.nome || ""
    el("emailUsuario").value=atleta?.email || ""
    el("cpfUsuario").value=atleta?.cpf || ""
  }

  function campos() {
    const {usuario,remover,proprio}=edicao
    const admin=el("perfilUsuario").value==="ADMIN"
    const jogador=participa()
    el("perfilUsuario").disabled=proprio
    el("opcaoAdminAtleta").hidden=!admin
    el("textoAdminAtleta").textContent=proprio?"Também jogo nesta turma":"Também joga nesta turma"
    const nova=el("modoAcesso").value==="criar"
    el("erroAcesso").textContent=""
    el("dadosAcesso").hidden=remover
    el("dadosAcesso").disabled=remover
    el("campoModo").hidden=!!usuario
    el("campoAtleta").hidden=!jogador
    el("jogadorUsuario").required=jogador
    el("jogadorUsuario").disabled=!jogador
    el("campoNomeUsuario").hidden=!!usuario || jogador || !nova
    el("nomeUsuario").required=!el("campoNomeUsuario").hidden
    el("identificacaoAcesso").hidden=!!usuario
    for(const id of ["emailUsuario","cpfUsuario"]) {
      el(id).disabled=!!usuario
      el(id).readOnly=jogador
    }
    if (jogador) preencher()
    el("salvarAcesso").textContent=remover ? "Remover da turma" : usuario ? "Salvar perfil" : nova ? "Criar conta" : "Vincular conta"
    el("salvarAcesso").classList.toggle("remover-vinculo",remover)
    let aviso = jogador ? "Os dados de acesso vêm do cadastro do atleta." : "Informe o e-mail ou CPF."
    if (!nova) aviso+=" A pessoa continuará usando o mesmo login e senha."
    if (usuario) aviso=remover ? "A pessoa perderá o acesso somente a esta turma. A conta, o cadastro do atleta e as outras turmas serão mantidos." :
      "A mudança de perfil vale somente para esta turma."
    if (!remover && admin) {
      if (proprio) {
        el("salvarAcesso").textContent=jogador ? "Salvar vínculo" : "Desvincular atleta"
        el("salvarAcesso").disabled=!jogador && !usuario.jogador_id
        aviso="Seu acesso de administrador será mantido."
      } else {
        aviso+=" O administrador terá acesso completo a esta turma."
      }
      if (jogador && usuario) aviso+=" O CPF ou e-mail do atleta deve coincidir com o da conta."
      if (!jogador && usuario?.jogador_id) aviso+=" O atleta será desvinculado da conta. Seu cadastro e histórico serão preservados."
    }
    el("avisoAcesso").textContent=aviso
  }

  function abrir(usuario=null,remover=false) {
    if (!administrador() || !pertence(atual) || edicao) return
    const proprio=!!usuario && Number(usuario.usuario_turma_id)===Number(atual.usuario_turma_id)
    if (proprio && remover) return
    edicao={usuario,remover,proprio,turma:atual}
    el("formAcesso").reset()
    el("alvoAcesso").textContent=[usuario?.nome,atual.turma_nome].filter(Boolean).join(" · ")
    el("tituloAcesso").textContent=proprio?"Meu atleta":remover?"Remover acesso?":usuario?"Editar perfil":"Adicionar usuário"
    el("perfilUsuario").value=usuario?.perfil || "JOGADOR"
    el("jogadorUsuario").value=usuario?.jogador_id || ""
    el("adminAtleta").checked=proprio || !!usuario?.jogador_id
    el("modoAcesso").value="vincular"
    el("modoAcesso").onchange=campos
    function atualizarParticipacao() {
      if (!participa()) {
        for (const id of ["nomeUsuario","emailUsuario","cpfUsuario"]) el(id).value=""
      }
      campos()
    }
    el("perfilUsuario").onchange=()=>{
      if (el("perfilUsuario").value==="ADMIN") {
        el("adminAtleta").checked=!!el("jogadorUsuario").value || !!usuario?.jogador_id
      }
      atualizarParticipacao()
    }
    el("adminAtleta").onchange=atualizarParticipacao
    el("jogadorUsuario").onchange=campos
    el("cancelarAcesso").onclick=el("fecharAcesso").onclick=fechar
    el("dialogAcesso").oncancel=e=>{e.preventDefault();fechar()}
    el("formAcesso").onsubmit=salvar
    bloquear(false)
    campos()
    el("dialogAcesso").showModal()
  }

  function fechar() {
    if (edicao?.ocupado) return
    el("dialogAcesso").close()
    el("formAcesso").reset()
    edicao=null
  }

  function bloquear(ocupado) {
    edicao.ocupado=ocupado
    el("dadosAcesso").disabled=ocupado || edicao.remover
    for(const id of ["salvarAcesso","cancelarAcesso","fecharAcesso"]) el(id).disabled=ocupado
  }

  async function salvar(e) {
    e.preventDefault()
    const ed=edicao
    if(!ed || ed.ocupado || !pertence(ed.turma) || !administrador()) return
    const url="/usuarios/"+ed.turma.turma_id+(ed.usuario?"/"+ed.usuario.usuario_turma_id:"")
    const dados={perfil:el("perfilUsuario").value,modo:el("modoAcesso").value}
    dados.jogador_id=participa() ? Number(el("jogadorUsuario").value) : null
    if (!ed.remover && participa() && !dados.jogador_id) {
      el("erroAcesso").textContent="Selecione um atleta ativo da turma."
      return
    }
    if (!participa() && !ed.usuario) {
      dados.email=el("emailUsuario").value.trim()
      dados.cpf=el("cpfUsuario").value.trim()
      if (dados.modo==="criar") dados.nome=el("nomeUsuario").value.trim()
      if (!dados.cpf && !dados.email) {
        el("erroAcesso").textContent="Informe o e-mail ou CPF da conta."
        return
      }
    }
    bloquear(true)
    el("erroAcesso").textContent=""
    try {
      if(ed.remover) await apiDelete(url)
      else if(ed.usuario) await apiPut(url,dados)
      else await apiPost(url,dados)
      if(edicao!==ed || !pertence(ed.turma)) return
      bloquear(false)
      fechar()
      if (ed.proprio) {
        // Atualize a sessão pelo servidor, inclusive o seletor de turmas.
        let lista
        try { lista=await sincronizar() } catch { location.reload(); return }
        if (!lista) return
        if (!lista.turma || lista.turma.usuario_turma_id!==ed.turma.usuario_turma_id || !administrador()) {
          location.reload()
          return
        }
        el("tipoConta").textContent=nomePerfil(lista.turma)
        botaoVisao()
        mostrarToast(lista.turma.jogador_id ? "Atleta vinculado ao seu acesso." : "Atleta desvinculado. Seu acesso foi mantido.")
        if (lista.turma.jogador_id && lista.turma.tipo_gestao==="mensalistas") await verificarAvaliacoesPendentes()
      } else {
        mostrarToast(ed.remover?"Acesso removido desta turma.":ed.usuario?"Perfil atualizado nesta turma.":
          dados.modo==="criar"?"Conta criada.":"Conta vinculada à turma.")
      }
      await listar()
    } catch(erro) {
      if(edicao!==ed || !pertence(ed.turma)) return
      bloquear(false)
      el("erroAcesso").textContent=erro?.erro || erro?.message || "Não foi possível salvar o acesso."
    }
  }
  return {limpar,sincronizar,administrador,jogador,turmaId,trocarVisao,botaoVisao,podeVer,nomePerfil,abrir,listar}
})()

// O painel mostra apenas a partida pessoal. O servidor decide quem pode responder.
const meuPainel = (() => {
  const el = id => document.getElementById(id)
  let versao = 0, timer, jogo, fim, enviando
  const ativo = () => el("meuPainel").classList.contains("ativa") && acessos.jogador()

  // O histórico carrega separado do próximo jogo para manter a confirmação disponível.
  const participacoes = (() => {
    let consulta = 0, pagina = 1
    const periodo = () => el("periodoAtleta").value
    const criar = (tag,texto) => {
      const n = document.createElement(tag)
      if (texto != null) n.textContent = texto
      return n
    }

    function limpar() {
      consulta++
      el("resumoParticipacoes").hidden = el("avisoParticipacoes").hidden = true
      el("partidasAtleta").replaceChildren()
      for (const id of ["taxaFrequencia","presencasAtleta","ausenciasAtleta","baseFrequencia","semRegistroAtleta",
        "sequenciaAtleta","faixaAtleta","estadoParticipacoes"]) el(id).textContent = ""
      el("anelFrequencia").style.removeProperty("--frequencia")
      if (!acessos.jogador()) {
        el("periodoAtleta").value = "ano"
        pagina = 1
      }
    }

    function mensagem(texto,repetir=false) {
      el("resumoParticipacoes").hidden = true
      el("avisoParticipacoes").hidden = false
      el("estadoParticipacoes").textContent = texto
      el("repetirParticipacoes").hidden = !repetir
    }

    function linha(j) {
      const item = criar("li")
      const data = new Date(j.data+"T12:00:00")
      const dia = criar("time")
      dia.dateTime = j.data
      dia.append(criar("strong",String(data.getDate()).padStart(2,"0")),
        criar("span",data.toLocaleDateString("pt-BR",{month:"short"}).replace(".","")))
      const texto = criar("div")
      const c = j.competicao
      const rival = j.adversario_nome || c?.adversario
      const tipo = j.tipo_jogo?.toLowerCase()==="desafio" ? "Desafio" : "Rachão"
      texto.appendChild(criar("strong",rival ? "Contra "+rival : tipo))
      if (c) {
        const rodada = /^\d+$/.test(c.rodada) ? c.rodada+"ª rodada" : c.rodada
        texto.appendChild(criar("small",[c.nome,rodada].filter(Boolean).join(" · ")))
      }
      texto.appendChild(criar("small",[data.getFullYear(),j.hora?.slice(0,5),j.local].filter(Boolean).join(" · ")))
      const estado = criar("span",j.presente_real===true ? "Presente" : j.presente_real===false ? "Ausente" : "Sem registro")
      estado.className = j.presente_real===true ? "mp-foi" : j.presente_real===false ? "mp-faltou" : "mp-indefinido"
      item.append(dia,texto,estado)
      return item
    }

    function exibir(dados) {
      const {total,presencas,ausencias,sequencia,jogos,tamanho} = dados
      const apurados = presencas+ausencias
      const semRegistro = total-apurados
      const taxa = apurados ? 100*presencas/apurados : 0
      el("anelFrequencia").style.setProperty("--frequencia",taxa+"%")
      el("taxaFrequencia").textContent = apurados ? taxa.toLocaleString("pt-BR",{maximumFractionDigits:1})+"%" : "—"
      el("presencasAtleta").textContent = presencas
      el("ausenciasAtleta").textContent = ausencias
      el("baseFrequencia").textContent = apurados ? "Frequência calculada em "+apurados+(apurados===1?" partida finalizada.":" partidas finalizadas.")
        : "Ainda não há presenças apuradas neste período."
      el("semRegistroAtleta").hidden = !semRegistro
      el("semRegistroAtleta").textContent = semRegistro===1 ? "1 partida sem registro ficou fora do cálculo."
        : semRegistro+" partidas sem registro ficaram fora do cálculo."
      el("sequenciaAtleta").textContent = !apurados ? "—" : sequencia===1 ? "1 presença" : sequencia+" presenças seguidas"
      const inicio = (dados.pagina-1)*tamanho
      el("faixaAtleta").textContent = (inicio+1)+"–"+(inicio+jogos.length)+" de "+total
      el("partidasAtleta").replaceChildren(...jogos.map(linha))
      el("paginasAtleta").hidden = total<=tamanho
      el("recentesAtleta").disabled = inicio===0
      el("antigasAtleta").disabled = inicio+jogos.length>=total
      el("avisoParticipacoes").hidden = true
      el("resumoParticipacoes").hidden = false
    }

    async function carregar(destino=pagina,rolar=false) {
      if (!ativo() || el("dadosAtleta").hidden) return
      const v = ++consulta
      pagina = destino
      const atual = () => v===consulta && ativo()
      if (rolar) {
        el("recentesAtleta").disabled = el("antigasAtleta").disabled = true
        el("faixaAtleta").textContent = "Carregando…"
      } else mensagem("Carregando suas partidas…")
      try {
        const dados = await apiGet("/meu-painel/"+acessos.turmaId()+"/participacoes?periodo="+periodo()+"&pagina="+pagina)
        if (!atual()) return
        if (!Array.isArray(dados?.jogos)) throw Error()
        if (!dados.total) {
          pagina = 1
          return mensagem("Nenhuma partida finalizada com seu nome na lista neste período.")
        }
        if (!dados.jogos.length && destino>1) return carregar(1)
        exibir(dados)
        if (rolar && el("historicoAtleta").getBoundingClientRect().top<0) {
          el("historicoAtleta").scrollIntoView({block:"start"})
        }
      } catch {
        if (atual()) mensagem("Não foi possível carregar suas partidas.",true)
      }
    }

    return {limpar,carregar,mudar:passo=>carregar(Math.max(1,pagina+passo),true)}
  })()

  function limpar() {
    versao++
    participacoes.limpar()
    clearTimeout(timer)
    jogo = null
    enviando = false
    el("dadosAtleta").hidden = el("estadoAtleta").hidden = el("partidaAtleta").hidden = true
    for (const id of ["clubeAtleta","fotoAtleta","nomeAtleta","detalhesAtleta","torneioAtleta","timesAtleta",
      "quandoAtleta","ondeAtleta","statusAtleta","prazoAtleta","erroAtleta","mensagemAtleta"]) el(id).replaceChildren()
  }

  function aviso(texto,repetir=false) {
    el("dadosAtleta").hidden = true
    el("mensagemAtleta").textContent = texto
    el("repetirPainel").hidden = !repetir
    el("estadoAtleta").hidden = false
  }

  function escudos() {
    if (!ativo() || el("dadosAtleta").hidden) return
    el("clubeAtleta").replaceChildren(clubes.identificacao())
    if (jogo) el("timesAtleta").replaceChildren(clubes.times(jogo))
  }

  function perfil(a) {
    const nome = a.nome?.trim() || "Atleta"
    const foto = el("fotoAtleta")
    foto.textContent = nome.split(/\s+/).slice(0,2).map(n=>n[0]).join("").toUpperCase()
    if (a.foto_url) {
      const img = new Image()
      img.alt = ""
      img.onerror = () => img.remove()
      img.src = a.foto_url
      foto.appendChild(img)
    }
    el("nomeAtleta").textContent = "Olá, " + nome + "!"
    el("detalhesAtleta").textContent = [
      a.posicao, a.numero_camisa != null ? "Camisa " + a.numero_camisa : ""
    ].filter(Boolean).join("  ·  ")
  }

  function presenca() {
    const sim = jogo.resposta === "CONFIRMADO", nao = jogo.resposta === "RECUSADO"
    const status = el("statusAtleta")
    status.dataset.resposta = jogo.resposta
    status.textContent = enviando ? "Salvando…" : sim ? "Presença confirmada" : nao ? "Você não vai" : "Aguardando sua resposta"
    el("vouAtleta").hidden = sim
    el("naoVouAtleta").hidden = nao
    el("naoVouAtleta").textContent = sim ? "Alterar para “Não vou”" : "Não vou"
    el("vouAtleta").disabled = el("naoVouAtleta").disabled = enviando
    prazo()
  }

  function prazo() {
    clearTimeout(timer)
    if (!ativo() || !jogo) return
    const ms = fim - Date.now()
    if (ms <= 0) {
      el("vouAtleta").disabled = el("naoVouAtleta").disabled = true
      el("prazoAtleta").textContent = "Prazo encerrado."
      if (!enviando) timer = setTimeout(carregar,1000)
      return
    }
    const minutos = Math.ceil(ms / 60000)
    const dias = Math.floor(minutos/1440), horas = Math.floor(minutos/60)%24
    const tempo = dias ? dias+(dias===1?" dia":" dias")+(horas?" e "+horas+" h":"")
      : horas ? horas+" h"+(minutos%60?" e "+minutos%60+" min":"") : ms<60000 ? "menos de 1 min" : minutos+" min"
    el("prazoAtleta").textContent = "Você tem " + tempo + " para " + (jogo.resposta==="PENDENTE" ? "responder." : "alterar sua resposta.")
    timer = setTimeout(prazo,Math.min(ms,30000))
  }

  async function carregar() {
    if (!ativo() || enviando) return
    limpar()
    const v = versao, inicio = Date.now()
    aviso("Carregando seu painel…")
    try {
      const dados = await apiGet("/meu-painel/"+acessos.turmaId())
      if (v!==versao || !ativo()) return
      if (!dados.atleta) return aviso("Seu cadastro de atleta está inativo ou indisponível. Fale com o administrador da turma.")
      perfil(dados.atleta)
      jogo = dados.jogo
      el("semPartida").hidden = !!jogo
      el("estadoAtleta").hidden = true
      el("dadosAtleta").hidden = false
      escudos()
      participacoes.carregar()
      if (!jogo) return
      const c = jogo.competicao
      const rodada = /^\d+$/.test(c?.rodada) ? c.rodada+"ª rodada" : c?.rodada
      el("torneioAtleta").textContent = c ? [c.nome,c.temporada,rodada].filter(Boolean).join(" · ")
        : jogo.tipo_jogo?.toLowerCase()==="desafio" ? "Desafio" : "Rachão"
      const dia = new Date(jogo.data+"T12:00:00").toLocaleDateString("pt-BR",{weekday:"short",day:"2-digit",month:"short",year:"numeric"})
      el("quandoAtleta").textContent = dia + (jogo.hora ? " às "+jogo.hora.slice(0,5) : "")
      el("ondeAtleta").textContent = jogo.local || "Local a definir"
      fim = inicio + Number(jogo.prazo_ms)
      el("partidaAtleta").hidden = false
      presenca()
    } catch {
      if (v===versao && ativo()) aviso("Não foi possível carregar seu painel.",true)
    }
  }

  async function responder(resposta) {
    if (!ativo() || !jogo || enviando || !["CONFIRMADO","RECUSADO"].includes(resposta)) return
    if (Date.now() >= fim) return carregar()
    const v = versao
    enviando = true
    el("erroAtleta").textContent = ""
    presenca()
    try {
      const resultado = await apiPut("/jogos/"+jogo.id+"/presenca",{resposta})
      if (v!==versao || !ativo()) return
      jogo.resposta = resultado.presenca.resposta
      mostrarToast(jogo.resposta==="CONFIRMADO" ? "Presença confirmada." : "Ausência informada.")
    } catch (e) {
      if (v===versao && ativo()) el("erroAtleta").textContent = e?.erro || (e instanceof TypeError ? "" : e?.message) || "Não foi possível salvar. Tente novamente."
    } finally {
      if (v===versao) {
        enviando = false
        if (ativo()) presenca()
      }
    }
  }

  document.addEventListener("visibilitychange",()=>{
    if (!document.hidden && ativo() && !enviando) carregar()
  })
  return {carregar,limpar,responder,escudos,participacoes}
})()

async function usuarioTemPermissao(){
  return acessos.administrador()
}

async function validarPermissao(modulo, acao){

  let pode = await usuarioTemPermissao(modulo, acao)

  if(!pode){
    mostrarToast("Você não tem autorização para essa ação", "error")
    return false
  }

  return true
}