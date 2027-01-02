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
  const equipe = () => atual?.tipo_gestao === "equipe_amadora"
  const mensalista = () => atual?.tipo_gestao === "mensalistas"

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
    agendaPessoal.limpar()
    medalhasAtleta.limpar()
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
    if (secao==="minhasConquistas") return pertence(atual) && jogador() && !!atual.jogador_id
    if (secao==="meuPainel" || secao==="minhaAgenda") return pertence(atual) && jogador()
    return pertence(atual) && (administrador() || ["jogadores","jogos","ranking","historico"].includes(secao))
  }

  function botao(label,acao) {
    const b=criar("button",label)
    b.type="button"
    b.className="bt-claro"
    b.onclick=acao
    return b
  }

  const situacoes={ativo:"Conta ativada",pendente:"Convite pendente",expirado:"Convite expirado",
    enviando:"Enviando convite",falhou:"Falha no envio",inicial:"Primeiro acesso"}
  const dataAcesso=iso=>new Date(iso).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"})
  function conviteDaConta(u,contato,acoes,s,v){
    if(!u.situacao) return
    const expira=Date.parse(u.convite_ate)
    const estado=u.situacao==="pendente" && expira<=Date.now()?"expirado":u.situacao
    const etiqueta=criar("span",situacoes[estado])
    etiqueta.className="bv-situacao bv-"+estado
    const info=criar("small")
    info.className="bv-quando"
    info.appendChild(etiqueta)
    contato.appendChild(info)
    if(estado==="ativo") contato.appendChild(criar("small",u.ultimo_acesso_em?
      "Último acesso aqui em "+dataAcesso(u.ultimo_acesso_em):"Sem acesso registrado nesta turma"))
    if(estado==="pendente") contato.appendChild(criar("small","Até "+dataAcesso(u.convite_ate)))
    if(estado==="ativo" || estado==="enviando") return
    if(!u.email){contato.appendChild(criar("small","Conta sem e-mail"));return}
    const rotulo=estado==="inicial"?"Enviar convite":"Reenviar convite"
    const enviar=botao(rotulo,async()=>{
      if(enviar.disabled || !pertence(s) || v!==consulta || !administrador()) return
      enviar.disabled=true
      enviar.textContent="Enviando…"
      try{
        const r=await apiPost("/usuarios/"+s.turma_id+"/"+u.usuario_turma_id+"/convite",{})
        if(!pertence(s) || v!==consulta) return
        mostrarToast(r.mensagem)
        await listar()
      }catch(e){
        if(pertence(s) && v===consulta) mostrarToast(e.erro || "Não foi possível reenviar o convite.","error")
      }finally{
        enviar.disabled=false
        enviar.textContent=rotulo
      }
    })
    enviar.title="Envia um link pessoal válido por 48 horas e substitui o convite anterior desta turma."
    acoes.appendChild(enviar)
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
        const contato=criar("td",u.email || u.cpf || "—")
        conviteDaConta(u,contato,opcoes,s,v)
        if(Number(u.usuario_turma_id)===Number(s.usuario_turma_id)) {
          nome.appendChild(criar("small","Seu acesso"))
          opcoes.append(botao(u.jogador_id ? "Meu atleta" : "Vincular meu atleta",()=>abrir(u)))
        }
        else opcoes.append(botao("Editar perfil",()=>abrir(u)),botao("Remover",()=>abrir(u,true)))
        tr.append(nome,contato,perfil,opcoes)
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
    if(!usuario) aviso+=" Se a conta tiver e-mail, enviaremos um convite pessoal válido por 48 horas. O acesso a esta turma será liberado após o aceite."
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
      let retorno
      if(ed.remover) await apiDelete(url)
      else if(ed.usuario) await apiPut(url,dados)
      else retorno=await apiPost(url,dados)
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
          (dados.modo==="criar"?"Conta criada. ":"Conta vinculada à turma. ")+(retorno?.convite || ""))
      }
      await listar()
    } catch(erro) {
      if(edicao!==ed || !pertence(ed.turma)) return
      bloquear(false)
      el("erroAcesso").textContent=erro?.erro || erro?.message || "Não foi possível salvar o acesso."
    }
  }
  return {limpar,sincronizar,administrador,jogador,equipe,mensalista,turmaId,atletaVinculado:()=>!!atual?.jogador_id,turmaNome:()=>atual?.turma_nome,trocarVisao,botaoVisao,podeVer,nomePerfil,abrir,listar}
})()

// Coleção pessoal da turma selecionada. As oito metas usam apenas o histórico apurado.
const medalhasAtleta=(()=>{
  const el=id=>document.getElementById("mc"+id)
  const ativa=()=>document.getElementById("minhasConquistas").classList.contains("ativa") &&
    acessos.podeVer("minhasConquistas")
  const grupos=[
    ["Partidas disputadas",[
      ["Estreante","Jogue sua primeira partida.","presencas",1,"1"],
      ["Veterano","Participe de 50 jogos.","presencas",50,"50"],
      ["Centenário","Participe de 100 jogos.","presencas",100,"100"]
    ]],
    ["Presenças seguidas",[
      ["Presença VIP","Jogue 5 partidas seguidas.","sequencia",5,"5"],
      ["Fominha","Jogue 10 partidas seguidas.","sequencia",10,"10"]
    ]],
    ["Escolha da turma",[
      ["Craque","Seja eleito craque de uma partida.","titulos",1,"★"],
      ["Lenda","Seja eleito craque da partida 10 vezes.","titulos",10,"10×"],
      ["Rei do Mês","Conquiste o título de craque do mês.","meses",1,"♛"]
    ]]
  ]
  const criar=(tag,classe,texto)=>{
    const n=document.createElement(tag)
    if(classe) n.className=classe
    if(texto!=null) n.textContent=texto
    return n
  }
  let versao=0
  function limpar(){
    versao++
    el("Dados").hidden=true
    el("Atualizar").disabled=false
    el("Lista").replaceChildren()
    for(const id of ["Turma","Estado","Total","Chamada","Proxima","Faltam","Jogos","Atual","Recorde"]) el(id).textContent=""
    el("Anel").style.removeProperty("--progresso")
  }
  function andamento([nome,regra,campo,meta,selo],d){
    const ganhou=(campo==="sequencia"?d.recorde:d[campo])>=meta
    const pontos=ganhou?meta:d[campo]
    return {nome,regra,campo,meta,selo,ganhou,pontos}
  }
  function cartao({nome,regra,meta,selo,ganhou,pontos}){
    const box=criar("article","mc-medalha"+(ganhou?" mc-ganhou":""))
    const medalha=criar("span","mc-distintivo",selo)
    medalha.setAttribute("aria-hidden","true")
    const info=criar("div")
    info.append(criar("h3",null,nome),criar("p",null,regra))
    const rodape=criar("div","mc-rodape")
    const rotulo=criar("div","mc-rotulo")
    rotulo.append(criar("span",null,ganhou?"Conquistada":pontos?"Em progresso":"A conquistar"),
      criar("span",null,pontos+" / "+meta))
    const barra=criar("progress")
    barra.setAttribute("aria-label",nome)
    barra.max=meta
    barra.value=pontos
    rodape.append(rotulo,barra)
    box.append(medalha,info,rodape)
    return box
  }
  function exibir(d){
    if(!["presencas","sequencia","recorde","titulos","meses"].every(k=>Number.isSafeInteger(d?.[k]) && d[k]>=0)
      || d.sequencia>d.recorde || d.recorde>d.presencas) throw Error()
    const todas=[]
    for(const [grupo,metas] of grupos){
      const grade=criar("div","mc-grade")
      for(const meta of metas){
        const item=andamento(meta,d)
        todas.push(item)
        grade.append(cartao(item))
      }
      el("Lista").append(criar("h2","mc-grupo",grupo),grade)
    }
    const obtidas=todas.filter(m=>m.ganhou).length
    el("Total").textContent=obtidas+" / "+todas.length
    el("Anel").style.setProperty("--progresso",100*obtidas/todas.length+"%")
    el("Jogos").textContent=d.presencas
    el("Atual").textContent=d.sequencia
    el("Recorde").textContent=d.recorde
    const proxima=todas.filter(m=>!m.ganhou).sort((a,b)=>b.pontos/b.meta-a.pontos/a.meta || a.meta-b.meta)[0]
    el("Chamada").textContent=proxima?"Próxima conquista":"Todas as medalhas"
    el("Proxima").textContent=proxima?.nome || "Coleção completa!"
    el("Faltam").textContent=proxima?.regra || "Você conquistou as oito medalhas desta turma."
    if(proxima?.pontos){
      const n=proxima.meta-proxima.pontos
      el("Faltam").textContent=proxima.campo==="titulos"?
        "Seja eleito craque da partida mais "+n+(n===1?" vez.":" vezes."):
        (n===1?"Falta 1 partida":"Faltam "+n+" partidas")+(proxima.campo==="sequencia"?" sem faltar.":".")
    }
    el("Estado").textContent=""
    el("Dados").hidden=false
  }
  async function carregar(){
    limpar()
    const turma=acessos.turmaId(),token=localStorage.getItem("token"),v=versao
    if(!turma || !token || !ativa()) return
    const atual=()=>v===versao && turma===acessos.turmaId() && token===localStorage.getItem("token") && ativa()
    el("Turma").textContent=[acessos.turmaNome(),"Todas as temporadas"].filter(Boolean).join(" · ")
    el("Atualizar").disabled=true
    el("Estado").textContent="Consultando suas conquistas…"
    try{
      const dados=await apiGet("/meu-painel/"+turma+"/conquistas")
      if(atual()) exibir(dados)
    }catch(e){
      if(atual()) el("Estado").textContent=e?.erro || "Não foi possível carregar suas conquistas. Toque em Atualizar para tentar novamente."
    }finally{
      if(atual()) el("Atualizar").disabled=false
    }
  }
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden && ativa()) carregar()
  })
  window.addEventListener("storage",e=>{
    if(!e.key || e.key==="token" || e.key==="turmaSelecionada") limpar()
  })
  return {carregar,limpar}
})()

// Agenda de todas as turmas onde esta conta joga. A consulta não troca a turma selecionada.
const agendaPessoal = (() => {
  const el = id => document.getElementById(id)
  const ativa = () => el("minhaAgenda").classList.contains("ativa") && acessos.podeVer("minhaAgenda")
  const respostas = {PENDENTE:"A confirmar",CONFIRMADO:"Confirmado",ESPERA:"Na fila",RECUSADO:"Não vou"}
  const dia = new Intl.DateTimeFormat("pt-BR",{dateStyle:"full",timeZone:"America/Sao_Paulo"})
  let jogos=[], versao=0, relogio=0, timer, sessao
  const agora=()=>Date.now()+relogio
  function criar(tag,texto,classe) {
    const no=document.createElement(tag)
    if(texto) no.textContent=texto
    if(classe) no.className=classe
    return no
  }

  // Datas UTC calculadas a partir do instante do servidor, mesmo em celulares de outro fuso.
  const utc=ms=>new Date(ms).toISOString().replace(/[-:]/g,"").slice(0,15)+"Z"
  function evento(j,titulo,detalhe) {
    const inicio=Date.parse(j.inicio)
    return {
      titulo,detalhe,local:[j.local,j.local_endereco].filter(Boolean).join(" · "),
      inicio:utc(inicio),fim:utc(inicio+3600000)
    }
  }
  function arquivo(j,e) {
    const texto=s=>String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,"")
      .replace(/[\\;,]/g,"\\$&").replace(/\r\n?|\n/g,"\\n")
    // iCalendar limita cada linha a 75 bytes, incluindo o espaço de continuação.
    const utf8=new TextEncoder()
    function dobrar(linha) {
      let bytes=0,saida=""
      for(const c of linha){
        const n=utf8.encode(c).length
        if(bytes+n>75){saida+="\r\n ";bytes=1}
        saida+=c
        bytes+=n
      }
      return saida
    }
    const linhas=[
      "BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//SYNGEST//Minha agenda//PT-BR","CALSCALE:GREGORIAN",
      "BEGIN:VEVENT","UID:jogo-"+j.turma_id+"-"+j.id+"@syngest.tec.br","DTSTAMP:"+utc(agora()),
      "DTSTART:"+e.inicio,"DTEND:"+e.fim,"SUMMARY:"+texto(e.titulo),"DESCRIPTION:"+texto(e.detalhe),
      "LOCATION:"+texto(e.local),"END:VEVENT","END:VCALENDAR",""
    ]
    return linhas.map(dobrar).join("\r\n")
  }
  function baixar(j,e) {
    try {
      const blob=new Blob([arquivo(j,e)],{type:"text/calendar;charset=utf-8"})
      const link=criar("a")
      link.href=URL.createObjectURL(blob)
      link.download="syngest-"+j.data+"-"+j.id+".ics"
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    } catch {
      mostrarToast("Não foi possível baixar o arquivo. Tente pelo Google Agenda.","error")
    }
  }
  function partida(j) {
    const c=j.competicao
    const rival=j.adversario_nome || c?.adversario
    const rodada=/^\d+$/.test(c?.rodada) ? c.rodada+"ª rodada" : c?.rodada
    const detalhe=c ? [c.nome,c.temporada,rodada].filter(Boolean).join(" · ")
      : j.tipo_jogo?.toLowerCase()==="desafio" || rival ? "Desafio" : "Rachão"
    const titulo=rival ? j.turma+" x "+rival : j.turma
    const card=criar("article")
    const hora=criar("time",j.hora || "A definir")
    hora.dateTime=j.inicio
    const info=criar("div")
    const linha=criar("div",null,"ag-linha")
    const fila=j.resposta==="ESPERA" && j.posicao_fila
    const situacao=criar("span",fila ? j.posicao_fila+"º na fila" : respostas[j.resposta] || "A confirmar","ag-situacao")
    situacao.dataset.resposta=j.resposta
    linha.append(criar("h3",titulo),situacao)
    info.append(linha,criar("p",detalhe),criar("p",j.local || "Local a definir","ag-local"))
    locaisJogo.exibir(info,j)
    if(j.hora){
      const e=evento(j,rival ? titulo : detalhe+" · "+titulo,detalhe+" · Confira o jogo no SYNGEST.")
      const acoes=criar("div",null,"ag-acoes")
      const google=criar("a","Google Agenda ↗","ag-google")
      google.href="https://calendar.google.com/calendar/render?"+new URLSearchParams({
        action:"TEMPLATE",text:e.titulo,dates:e.inicio+"/"+e.fim,location:e.local,details:e.detalhe
      })
      google.rel="noopener noreferrer"
      google.target="_blank"
      const ics=criar("button","Baixar .ics")
      ics.type="button"
      ics.onclick=()=>baixar(j,e)
      google.setAttribute("aria-label","Adicionar "+titulo+" ao Google Agenda")
      ics.setAttribute("aria-label","Baixar .ics de "+titulo)
      acoes.append(google,ics)
      info.append(acoes)
    }
    card.append(hora,info)
    return card
  }

  function filtrar() {
    if(!ativa() || sessao!==localStorage.getItem("token")) return limpar()
    clearTimeout(timer)
    const instante=agora()
    jogos=jogos.filter(j=>Date.parse(j.inicio)>instante)
    if(jogos.length){
      // Retira o jogo quando ele começa, sem consultar o servidor a cada minuto.
      timer=setTimeout(filtrar,Math.min(2147483647,Date.parse(jogos[0].inicio)-instante+100))
    }
    const seletor=el("turmaMinhaAgenda")
    const turma=seletor.value
    const turmas=new Map(jogos.map(j=>[String(j.turma_id),j.turma]))
    const opcoes=[...turmas].sort((a,b)=>a[1].localeCompare(b[1],"pt-BR"))
    seletor.replaceChildren(new Option("Todas as turmas",""),...opcoes.map(([id,nome])=>new Option(nome,id)))
    seletor.value=turmas.has(turma) ? turma : ""
    const resposta=el("presencaMinhaAgenda").value
    const visiveis=jogos.filter(j=>(!seletor.value || String(j.turma_id)===seletor.value) &&
      (!resposta || j.resposta===resposta))
    el("filtrosMinhaAgenda").hidden=!jogos.length
    el("limparMinhaAgenda").hidden=!seletor.value && !resposta
    el("notaMinhaAgenda").hidden=!visiveis.some(j=>j.hora)
    const n=visiveis.length
    el("estadoMinhaAgenda").textContent=!jogos.length ? "Você ainda não tem jogos agendados." :
      !n ? "Nenhum jogo com esses filtros." : n===1 ? "1 jogo" : n+" jogos"
    const lista=document.createDocumentFragment()
    let anterior
    for(const j of visiveis){
      if(anterior!==j.data){
        const data=dia.format(new Date(j.inicio))
        lista.append(criar("h2",data[0].toUpperCase()+data.slice(1)))
        anterior=j.data
      }
      lista.append(partida(j))
    }
    el("listaMinhaAgenda").replaceChildren(lista)
  }
  function redefinir() {
    el("turmaMinhaAgenda").value=""
    el("presencaMinhaAgenda").value=""
    filtrar()
  }
  function limpar() {
    versao++
    clearTimeout(timer)
    sessao=null
    jogos=[]
    el("turmaMinhaAgenda").replaceChildren(new Option("Todas as turmas",""))
    el("presencaMinhaAgenda").value=""
    el("listaMinhaAgenda").replaceChildren()
    el("estadoMinhaAgenda").textContent=""
    el("atualizarMinhaAgenda").disabled=false
    el("filtrosMinhaAgenda").hidden=el("notaMinhaAgenda").hidden=true
  }
  async function carregar() {
    if(!ativa()) return
    const token=localStorage.getItem("token"), turma=acessos.turmaId()
    if(!token || token!==sessao) limpar()
    if(!token) return
    const v=++versao
    sessao=token
    const atual=()=>v===versao && ativa() && turma===acessos.turmaId() && token===localStorage.getItem("token")
    el("atualizarMinhaAgenda").disabled=true
    el("estadoMinhaAgenda").textContent="Atualizando agenda…"
    try {
      const dados=await apiGet("/minha-agenda")
      if(!atual()) return
      if(!Array.isArray(dados?.jogos) || !Number.isFinite(dados.agora)) throw Error()
      jogos=dados.jogos
      relogio=dados.agora-Date.now()
      filtrar()
    } catch {
      if(!atual()) return
      limpar()
      el("estadoMinhaAgenda").textContent="Não foi possível carregar a agenda. Toque em Atualizar para tentar de novo."
    } finally {
      if(v===versao) {
        if(atual()) el("atualizarMinhaAgenda").disabled=false
        else limpar()
      }
    }
  }
  function atualizar() {
    if(ativa() && !document.hidden) return carregar()
  }
  document.addEventListener("visibilitychange",atualizar)
  window.addEventListener("storage",e=>{
    if(!e.key || e.key==="token" || e.key==="turmaSelecionada") limpar()
  })
  return {carregar,atualizar,limpar,filtrar,redefinir}
})()

// Painel do atleta vinculado à turma atual. O servidor valida o acesso.
const meuPainel = (() => {
  const el = id => document.getElementById(id)
  let versao = 0, timer, jogo, fim, enviando
  const ativo = () => el("meuPainel").classList.contains("ativa") && acessos.jogador()

  const criar = (tag,texto) => {
    const n = document.createElement(tag)
    if (texto != null) n.textContent = texto
    return n
  }

  const aniversario = (() => {
    const vinculo = "syngest.aniversario.usuario"
    const usuario = () => String(JSON.parse(localStorage.getItem("usuarioLogado") || "null")?.id || "")
    let ocupado = false

    function chaveAplicacao(base64) {
      const bin = atob(base64.replace(/-/g,"+").replace(/_/g,"/"))
      return Uint8Array.from(bin,c=>c.charCodeAt(0))
    }

    // O cache é compartilhado com o service worker mesmo com a tela fechada.
    async function guardarAssinatura(assinatura) {
      try {
        if (!assinatura) return await caches.delete("syngest-aniversario-v1")
        const cache = await caches.open("syngest-aniversario-v1")
        await cache.put("/aniversario/assinatura",new Response(assinatura))
      return true
    } catch { return false }
    }

    async function cancelar(inscricao,token) {
      await guardarAssinatura(null)
      if (!inscricao) return
      const endpoint = inscricao.endpoint
      const pedido = token ? fetch(API+"/notificacoes/aniversario/desativar",{
        method:"POST",keepalive:true,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
        body:JSON.stringify({endpoint})
      }).then(r=>r.ok).catch(()=>false) : Promise.resolve(false)
      const removida = await inscricao.unsubscribe().catch(()=>false)
      if (!removida && !await pedido) throw Error("Confira a conexão e desative novamente.")
    }

    // O aparelho não deve continuar vinculado ao sair ou ao entrar com outra conta.
    async function desconectar(troca=false) {
      const dono = localStorage.getItem(vinculo)
      if (!dono || (troca && dono===usuario())) return
      const token = dono===usuario() ? localStorage.getItem("token") : null
      localStorage.removeItem(vinculo)
      try {
        const reg = await navigator.serviceWorker?.getRegistration()
        await cancelar(await reg?.pushManager?.getSubscription(),token)
      } catch { /* A saída continua mesmo se o navegador estiver indisponível. */ }
    }

    // Não envie jogos a versões antigas que tratavam todo push como aniversário.
    async function compativel(reg,versao="syngest-avisos-v2"){
      if(!reg.active || typeof MessageChannel==="undefined") return false
      return new Promise(resolve=>{
        const canal=new MessageChannel()
        const fim=ok=>{clearTimeout(timer);canal.port1.close();resolve(ok)}
        const timer=setTimeout(()=>fim(false),1800)
        canal.port1.onmessage=e=>fim(e.data===versao)
        try {reg.active.postMessage(versao,[canal.port2])}
        catch {fim(false)}
      })
    }

    // Sem caixa de permissão. Reutiliza apenas aparelhos já autorizados pelo jogador.
    async function carregar(){
      if(ocupado || typeof navigator==="undefined" || !window.isSecureContext ||
        !navigator.serviceWorker || !window.PushManager || window.Notification?.permission!=="granted") return
      const conta=usuario(), turma=acessos.turmaId(), token=localStorage.getItem("token")
      if(!conta || !token || !turma || !acessos.atletaVinculado()) return
      const valida=()=>conta===usuario() && token===localStorage.getItem("token") &&
        turma===acessos.turmaId() && window.Notification?.permission==="granted"
      const url=API+"/meu-painel/"+turma+"/aniversario"
      const headers={Authorization:"Bearer "+token}
      let nova
      ocupado=true
      try {
        const reg=await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register("/service-worker.js")
        if(!reg.active) await Promise.race([navigator.serviceWorker.ready,
          new Promise((_,falha)=>setTimeout(()=>falha(Error()),12000))])
        if(!valida() || !reg.pushManager) return
        const existente=await reg.pushManager.getSubscription()
        if(!valida() || (existente && localStorage.getItem(vinculo)!==conta)) return
        const res=await fetch(url,{headers,cache:"no-store"})
        if(!res.ok || !valida()) return
        const config=await res.json()
        const mensalidades=await compativel(reg,"syngest-avisos-v3")
        const jogos=mensalidades || await compativel(reg)
        if(!valida() || (!config.tem_data && !jogos)) return
        if(!existente){
          if(!reg.pushManager.permissionState) return
          const opcoes={userVisibleOnly:true,applicationServerKey:chaveAplicacao(config.publica)}
          const permissao=await reg.pushManager.permissionState(opcoes)
          if(permissao!=="granted" || !valida()) return
          nova=await reg.pushManager.subscribe(opcoes)
        }
        if(!valida()) return
        if(!await guardarAssinatura(config.assinatura) || !valida()) return
        if(existente && !jogos) return
        const salvo=await fetch(url,{
          method:"PUT",headers:{...headers,"Content-Type":"application/json"},
          body:JSON.stringify({endpoint:(existente || nova).endpoint,publica:config.publica,jogos,mensalidades,respostaRapida:jogos})
        })
        if(!salvo.ok || !valida()) return
        localStorage.setItem(vinculo,conta)
        nova=null
        // A resposta rápida expira com a sessão. A saída já limpa este cache.
        const dados=await salvo.json()
        if(!valida()) return
        const cache=await caches.open("syngest-aniversario-v1")
        const caminho="/notificacoes/permissao-presenca"
        if(!valida()) return
        if(!dados.autorizacao) return await cache.delete(caminho)
        await cache.put(caminho,new Response(JSON.stringify({autorizacao:dados.autorizacao,expira:dados.expira})))
        if(!valida()) await cache.delete(caminho)
      } catch {
        // Falhas de rede ou de suporte ao push não interrompem o painel.
      } finally {
        if(nova) await cancelar(nova,token).catch(()=>{})
        ocupado=false
      }
    }

    return {carregar,desconectar}
  })()

  const mensalidades = (() => {
    let consulta = 0, dados = null, proximaConsulta
    const ano = () => el("anoMensalidadesAtleta")

    // Este diálogo só apresenta o Pix da competência atual. A baixa é feita no Financeiro.
    const pix = (()=>{
      const janela=el("pagamentoPix"), botao=el("pagarMensalidade"), campo=el("codigoPixAtleta")
      let aberto=null
      function limparCodigo(){
        aberto=null
        campo.value=""
        el("qrPixAtleta").width=390
        el("conteudoPixAtleta").hidden=true
        el("carregandoPixAtleta").hidden=false
        for(const id of ["valorPixAtleta","mesPixAtleta","beneficiarioPixAtleta","turmaPixAtleta","bancoPixAtleta","estadoCopiaPix"]) el(id).textContent=""
      }
      function fechar(){
        if(janela.open) janela.close()
        limparCodigo()
      }
      function valido(p){
        return p && p===aberto && janela.open && !document.hidden && ativo() && acessos.mensalista()
          && acessos.podeVer("meuPainel") && p.turma===acessos.turmaId() && p.token===localStorage.getItem("token")
          && p.versao===dados?.pix_versao && p.referencia===dados.referencia && p.valor===Number(dados.valor_mensalidade)
      }
      function atualizar(pendente){
        botao.hidden=!(pendente && dados?.pix_versao>0 && Number(dados.valor_mensalidade)>0)
        recibo.atualizar(!botao.hidden)
        el("erroPixAtleta").textContent=""
        if(aberto && (botao.hidden || !valido(aberto))) fechar()
      }
      async function abrir(){
        if(!dados || botao.hidden || janela.open || !ativo() || !acessos.mensalista() || !acessos.podeVer("meuPainel")) return
        limparCodigo()
        el("erroPixAtleta").textContent=""
        const referencia=dados.referencia, versao=dados.pix_versao, valor=Number(dados.valor_mensalidade)
        const p=aberto={turma:acessos.turmaId(),token:localStorage.getItem("token"),referencia,versao,valor}
        janela.showModal()
        janela.scrollTop=0
        try{
          const r=await apiPost("/meu-painel/"+p.turma+"/mensalidades/pix",{referencia,versao,valor})
          if(!valido(p)) return
          if(r.referencia!==referencia || r.versao!==versao || r.valor!==valor ||
             typeof r.codigo!=="string" || !/^000201.+6304[0-9A-F]{4}$/.test(r.codigo)) throw Error()
          desenharQrPix(el("qrPixAtleta"),r.matriz)
          campo.value=r.codigo
          el("turmaPixAtleta").textContent=r.turma
          el("mesPixAtleta").textContent=el("mesDoAviso").textContent
          el("valorPixAtleta").textContent=formatarMoeda(valor)
          el("beneficiarioPixAtleta").textContent=r.beneficiario
          el("bancoPixAtleta").textContent=r.instituicao || ""
          el("conteudoPixAtleta").hidden=false
          el("carregandoPixAtleta").hidden=true
        }catch(e){
          if(!valido(p)) return
          fechar()
          botao.hidden=true
          const erro=e?.erro || "Não foi possível gerar o código Pix. Tente novamente."
          el("erroPixAtleta").textContent=erro
          await carregar(true)
          if(!aberto && botao.hidden===false && p.turma===acessos.turmaId() && ativo()) el("erroPixAtleta").textContent=erro
        }
      }
      async function copiar(){
        const p=aberto
        if(!valido(p) || !campo.value) return
        try{
          await navigator.clipboard.writeText(campo.value)
          if(valido(p)) el("estadoCopiaPix").textContent="Código copiado. Cole no Pix do seu banco."
        }catch{
          if(!valido(p)) return
          campo.focus()
          campo.select()
          campo.setSelectionRange(0,campo.value.length)
          el("estadoCopiaPix").textContent="Selecione Copiar no aparelho ou use Ctrl+C."
        }
      }
      botao.onclick=abrir
      el("copiarPixAtleta").onclick=copiar
      el("fecharPixAtleta").onclick=fechar
      janela.onclose=()=>{if(!janela.open) limparCodigo()}
      campo.onclick=()=>campo.select()
      document.addEventListener("visibilitychange",()=>{if(document.hidden && aberto) fechar()})
      return {atualizar}
    })()

    const recibo=(()=>{
      const abrir=el("jaPaguei"),janela=el("enviarRecibo"),arquivo=el("arquivoRecibo")
      const enviar=el("mandarRecibo"),previa=el("previaRecibo"),erro=el("erroRecibo")
      let sessao=null,url=null
      function liberar(){
        if(url) URL.revokeObjectURL(url)
        url=null
        previa.hidden=true
        previa.removeAttribute("src")
        enviar.disabled=true
      }
      function fechar(){
        sessao=null
        if(janela.open) janela.close()
        arquivo.value=""
        erro.textContent=el("dadosRecibo").textContent=""
        liberar()
      }
      function valida(s){
        return s && s===sessao && ativo() && acessos.podeVer("meuPainel") && acessos.mensalista() &&
          s.turma===acessos.turmaId() && s.token===localStorage.getItem("token") &&
          s.ref===dados?.referencia && s.valor===Number(dados.valor_mensalidade) && s.versao===dados.pix_versao
      }
      function atualizar(disponivel){
        abrir.hidden=!disponivel
        abrir.textContent=disponivel && dados.comprovantes?.[dados.referencia]?.situacao==="recusado" ? "Reenviar comprovante" : "Já realizei o pagamento"
        if(!disponivel || !valida(sessao)) fechar()
      }
      function iniciar(){
        if(abrir.hidden || !dados || !ativo() || !acessos.podeVer("meuPainel") || !acessos.mensalista() || janela.open) return
        if(el("pagamentoPix").open) el("fecharPixAtleta").click()
        fechar()
        const s=sessao={turma:acessos.turmaId(),token:localStorage.getItem("token"),ref:dados.referencia,
          valor:Number(dados.valor_mensalidade),versao:dados.pix_versao}
        el("dadosRecibo").textContent=el("clubeAtleta").textContent+" · "+el("mesDoAviso").textContent+" · "+formatarMoeda(s.valor)
        arquivo.disabled=el("sairRecibo").disabled=false
        enviar.textContent="Enviar para análise"
        janela.showModal()
        janela.scrollTop=0
      }
      arquivo.onchange=()=>{
        liberar()
        erro.textContent=""
        const f=arquivo.files[0]
        if(!valida(sessao) || !f) return
        if(!["image/jpeg","image/png","image/webp"].includes(f.type) || !f.size || f.size>5242880){
          erro.textContent="Selecione uma imagem JPG, PNG ou WebP de até 5 MB."
          arquivo.value=""
          return
        }
        const atual=url=URL.createObjectURL(f)
        previa.onload=()=>{if(atual===url){previa.hidden=false;enviar.disabled=false}}
        previa.onerror=()=>{if(atual===url){liberar();erro.textContent="Não foi possível ler esta imagem. Escolha outra."}}
        previa.src=url
      }
      enviar.onclick=async()=>{
        const s=sessao,f=arquivo.files[0]
        if(!valida(s) || s.enviando || !f || !url || enviar.disabled) return
        s.enviando=enviar.disabled=arquivo.disabled=el("sairRecibo").disabled=true
        erro.textContent=""
        enviar.textContent="Enviando…"
        try {
          const query=new URLSearchParams({referencia:s.ref,valor:s.valor,versao:s.versao})
          const r=await fetch(API+"/meu-painel/"+s.turma+"/mensalidades/comprovante?"+query,{
            method:"POST",headers:{Authorization:"Bearer "+s.token,"Content-Type":f.type},body:f,signal:AbortSignal.timeout(45000)})
          const resultado=await r.json()
          if(!valida(s)) return
          if(!r.ok || !resultado.ok) throw resultado
          fechar()
          pix.atualizar(false)
          mostrarToast("Comprovante enviado. Aguarde a confirmação do administrador.")
          clubes.atualizarCentral()
          await carregar(true)
        }catch(e){
          if(!valida(s)) return
          erro.textContent=e?.erro || "Não foi possível confirmar o envio. Confira seu painel antes de reenviar."
          enviar.textContent="Enviar para análise"
          s.enviando=enviar.disabled=arquivo.disabled=el("sairRecibo").disabled=false
          await carregar(true)
        }
      }
      abrir.onclick=el("jaPagueiPix").onclick=iniciar
      el("sairRecibo").onclick=fechar
      janela.oncancel=e=>{if(sessao?.enviando) e.preventDefault()}
      janela.onclose=()=>{if(!janela.open) fechar()}
      document.defaultView?.addEventListener("storage",()=>{if(sessao && !valida(sessao)) fechar()})
      return {atualizar}
    })()

    function limpar() {
      consulta++
      dados = null
      pix.atualizar(false)
      clearTimeout(proximaConsulta)
      el("destinoMensal").hidden=true
      el("consultaMensalidades").open = false
      el("consultaMensalidades").hidden = true
      el("bloqueioAtleta").hidden=true
      el("bloqueioAtleta").textContent=""
      el("avisoMensalidades").removeAttribute("data-situacao")
      el("mesDoAviso").textContent = el("iconeMensalidade").textContent = ""
      for (const id of ["mensalidadesAtleta","avisoMensalidades","extratoMensalidades","anoMensalidadesAtleta"]) el(id).hidden = true
      for (const id of ["anoMensalidadesAtleta","mensagemMensalidades","referenciaAtleta","situacaoMensalidade",
        "detalheMensalidade","totalPagoAtleta","totalPendenteAtleta","notaMensalidades","listaMensalidades"]) el(id).replaceChildren()
      el("detalheExtrato").open = false
    }

    function exibir() {
      if (!dados) return
      const a = Number(ano().value)
      const {linhas,total,pendentes} = cobrancas.extrato(dados,a)
      const valor = Number(dados.valor_mensalidade)
      const mensal = cobrancas.meses[Number(dados.referencia.slice(-2))-1]
      const corrente = a===Number(dados.referencia.slice(0,4))
      const atual = linhas.find(l=>l.mes===mensal)
      const situacao = el("situacaoMensalidade")
      el("referenciaAtleta").textContent = corrente ? mensal+" de "+a : "Resumo de "+a
      const isento = corrente ? dados.mensalista_isento : linhas.length>0 && linhas.every(l=>l.situacao==="Isento")
      situacao.textContent = corrente && atual?.situacao==="Sem cobrança" ? "Sem cobrança" : isento ? "Mensalista isento" : corrente ? atual?.situacao || "Sem cobrança"
        : pendentes ? "Pendente" : "Sem pendências"
      situacao.dataset.estado = isento || atual?.situacao==="Sem cobrança" ? "Isento" : situacao.textContent==="Pendente" ? "Pendente" : "Pago"
      el("detalheMensalidade").textContent = isento || (corrente && atual?.situacao==="Sem cobrança") ? "Sem cobrança de mensalidade."
        : !corrente ? "Situação do ano selecionado."
        : atual?.situacao==="Pago" ? "Pagamento de "+formatarMoeda(atual.valor)+" registrado."
        : valor>0 ? "Mensalidade de "+formatarMoeda(valor) : "Valor ainda não definido pela turma."
      el("totalPagoAtleta").textContent = formatarMoeda(total)
      const qtd = pendentes+(pendentes===1 ? " mês" : " meses")
      el("totalPendenteAtleta").textContent = !pendentes ? formatarMoeda(0)
        : valor>0 ? formatarMoeda(pendentes*valor) : qtd
      el("notaMensalidades").textContent = pendentes
        ? qtd+" em aberto. "+(valor>0 ? "Estimativa pelo valor atual da turma. Confira valores anteriores com o administrador."
          : "O administrador ainda precisa salvar o valor da mensalidade.")
        : isento ? "Os pagamentos já registrados continuam disponíveis no histórico." : "Nenhuma pendência no ano selecionado."
      if(corrente && atual?.situacao==="Pendente" && dados.comprovantes?.[dados.referencia]?.situacao==="pendente"){
        situacao.textContent="Em análise"
        situacao.dataset.estado="Em análise"
        el("detalheMensalidade").textContent="O valor permanece em aberto até a confirmação."
      }
      const lista = el("listaMensalidades")
      lista.replaceChildren()
      for (const l of linhas) {
        const item = criar("li")
        item.dataset.referencia=cobrancas.chave(l.mes,a)
        const mes = criar("div")
        mes.append(criar("strong",l.mes))
        if (l.data) mes.append(criar("small","Pago em "+l.data.slice(0,10).split("-").reverse().join("/")))
        const envio=l.situacao==="Pendente" && dados.comprovantes?.[cobrancas.chave(l.mes,a)]
        const emAnalise=envio?.situacao==="pendente"
        if(envio?.situacao==="recusado") mes.append(criar("small","Comprovante recusado. "+(envio.motivo || "Consulte o administrador.")))
        const selo = criar("span",emAnalise ? "Em análise" : l.situacao)
        selo.dataset.estado = emAnalise ? "Em análise" : l.situacao
        item.append(mes,selo,criar("strong",l.valor==null ? "—" : formatarMoeda(l.valor)))
        lista.append(item)
      }
      el("detalheExtrato").hidden = !linhas.length
    }

    // Só a competência do servidor define o aviso, inclusive ao consultar outro ano.
    function mostrarMes(d) {
      const ref = d.referencia
      const anoAtual = Number(ref.slice(0,4))
      const mes = cobrancas.meses[Number(ref.slice(-2))-1]
      const hoje = d.hoje || new Date().toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"})
      const pago = d.pagamentos.some(p=>p.mes===mes && cobrancas.anoDe(p)===anoAtual)
      let estado, texto, icone
      const pausa=d.meses_sem_cobranca?.find(p=>p.referencia===ref)
      const dia=Math.min(Number(d.dia_vencimento)||10,new Date(Date.UTC(anoAtual,Number(ref.slice(-2)),0)).getUTCDate())
      if(pausa){
        estado="ferias"; icone="i"
        texto=pausa.motivo.toLowerCase()==="férias"
          ? "Sua turma está de férias. Não haverá cobrança de mensalidade neste mês."
          : "Não haverá cobrança de mensalidade neste mês. Motivo: "+pausa.motivo
        if(pago) texto+=" Seu pagamento já registrado continua no histórico."
      } else if (cobrancas.isento(d,ref)) {
        estado="isento"; icone="✓"; texto="Você está isento da mensalidade deste mês."
      } else if (pago) {
        estado="pago"; icone="✓"; texto=d.bloqueio_mensalidade ? "A mensalidade deste mês está paga." : "Você está com a mensalidade em dia."
      } else if (!cobrancas.inicio(d) || cobrancas.inicio(d)>ref) {
        estado="isento"; icone="i"; texto="Sem cobrança neste mês."
      } else if (hoje.slice(0,7)===ref && Number(hoje.slice(-2))>=dia) {
        estado="atraso"; icone="!"; texto="Você está com a mensalidade deste mês em atraso."
      } else {
        estado="aberto"; icone="!"; texto="Atenção! Você possui uma mensalidade em aberto."
      }
      const envio=d.comprovantes?.[ref]
      if(estado==="aberto" || estado==="atraso"){
        if(envio?.situacao==="pendente"){
          estado="analise"; icone="…"; texto="Aguardando confirmação. O administrador vai conferir seu comprovante."
        }else if(envio?.situacao==="recusado"){
          texto+=" Comprovante recusado. "+(envio.motivo || "Consulte o administrador.")+" Se já pagou, não faça outro Pix."
        }
      }
      el("avisoMensalidades").dataset.situacao = estado
      el("mesDoAviso").textContent = (estado==="ferias" ? "Sem cobrança · " : "")+mes+" de "+anoAtual
      el("iconeMensalidade").textContent = icone
      if (el("mensagemMensalidades").textContent!==texto) el("mensagemMensalidades").textContent = texto
      const aviso=el("bloqueioAtleta")
      aviso.hidden=!d.bloqueio_mensalidade
      aviso.textContent=d.bloqueio_mensalidade
        ? "Confirmações e fila de espera bloqueadas. Há uma pendência de "+d.bloqueio_mensalidade+". Consulte o histórico e regularize com o administrador."
        : ""
      if(jogo && !el("partidaAtleta").hidden) presenca()
      return estado==="aberto" || estado==="atraso"
    }

    async function carregar(atualizar=false) {
      const turma = acessos.turmaId()
      const visivel = () => ativo() && acessos.mensalista() && turma===acessos.turmaId() && !el("dadosAtleta").hidden
      if (!visivel()) return
      if (!atualizar) {
        limpar()
        el("mensalidadesAtleta").hidden = el("avisoMensalidades").hidden = false
        el("mensagemMensalidades").textContent = "Consultando sua mensalidade…"
        el("repetirMensalidades").hidden = true
      }
      const v = ++consulta
      const atual = () => v===consulta && visivel()
      try {
        const d = await apiGet("/meu-painel/"+turma+"/mensalidades")
        if (!atual()) return
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(d?.referencia) || !Array.isArray(d.pagamentos)) throw Error()
        const anterior = ano().value
        const mesmoMes = d.referencia===dados?.referencia
        dados = d
        const pendente = mostrarMes(d)
        pix.atualizar(pendente)
        ano().replaceChildren()
        const anoAtual = Number(d.referencia.slice(0,4))
        const anos = new Set([anoAtual,...d.pagamentos.map(cobrancas.anoDe).filter(Boolean)])
        const primeiro = Number(cobrancas.inicio(d).slice(0,4)) || anoAtual
        for (let a=anoAtual;a>=primeiro;a--) anos.add(a)
        for (const a of [...anos].sort((a,b)=>b-a)) {
          const item = criar("option",String(a))
          item.value = String(a)
          ano().append(item)
        }
        ano().value = mesmoMes && anos.has(Number(anterior)) ? anterior : String(anoAtual)
        exibir()
        ano().hidden = anos.size<2
        el("consultaMensalidades").hidden = el("extratoMensalidades").hidden = false
        // Atualiza a pendência no painel aberto sem interromper a resposta ao jogo.
        proximaConsulta = setTimeout(()=>{
          if (atual() && !document.hidden) carregar(true)
        },pendente || d.bloqueio_mensalidade || d.comprovantes?.[d.referencia]?.situacao==="pendente" ? 60000 : 15*60000)
      } catch {
        if (!atual()) return
        limpar()
        el("mensalidadesAtleta").hidden = el("avisoMensalidades").hidden = false
        el("mensagemMensalidades").textContent = "Não foi possível consultar a mensalidade deste mês."
        el("repetirMensalidades").hidden = false
        if(jogo && !el("partidaAtleta").hidden) presenca()
      }
    }

    async function abrirAviso(ref){
      if(!ativo() || !acessos.mensalista() || el("dadosAtleta").hidden) return
      const turma=acessos.turmaId()
      if(!dados) await carregar(true)
      if(turma!==acessos.turmaId() || !dados || !ativo()) return
      const painel=el("mensalidadesAtleta")
      let destino=painel
      if(ref!==dados.referencia){
        const nota=el("destinoMensal")
        nota.textContent="Este aviso é de "+ref.split("-").reverse().join("/")+". O Pix do painel é exclusivo do mês atual."
        nota.hidden=false
        if(ref<dados.referencia){
          const a=ref.slice(0,4)
          if(Array.from(ano().options).some(op=>op.value===a)){
            ano().value=a
            exibir()
            el("consultaMensalidades").open=true
            const linha=el("listaMensalidades").querySelector('[data-referencia="'+ref+'"]')
            if(linha){linha.dataset.aviso="true";destino=linha}
          }
        }
      }
      destino.scrollIntoView({block:"center"})
    }

    return {limpar,carregar,exibir,abrirAviso,bloqueado:()=>!!dados?.bloqueio_mensalidade}
  })()

  const competicoes = (() => {
    let consulta = 0, copas = []
    const titulo = c => [c.nome,c.temporada].filter(Boolean).join(" · ")
    const numeros = ["jogos","gols","amarelos","vermelhos"]

    function limpar() {
      consulta++
      copas = []
      for (const id of ["competicoesAtleta","boletimAtleta","avisoCopasAtleta","alertaDisciplinaAtleta"]) el(id).hidden = true
      for (const id of ["alertaDisciplinaAtleta","escolhaCopaAtleta","nomeCopaAtleta","situacaoCopaAtleta",
        "cicloAtleta","rodadasAtleta","estadoCopasAtleta"]) el(id).replaceChildren()
      for (const campo of numeros) el(campo+"CopaAtleta").textContent = ""
      el("historicoCopaAtleta").open = false
    }

    function mensagem(texto,repetir=false) {
      el("avisoCopasAtleta").hidden = false
      el("estadoCopasAtleta").textContent = texto
      el("repetirCopasAtleta").hidden = !repetir
    }

    // O aviso acompanha o jogo exibido, independentemente da competição selecionada.
    function alertar(c) {
      if (!c || c.situacao==="SEM_SUSPENSAO") return
      const aviso = el("alertaDisciplinaAtleta")
      aviso.dataset.situacao = c.situacao
      if (c.incompleto || String(c.proximo_id)!==String(jogo.id)) {
        aviso.textContent = "Há partidas pendentes nesta competição. Confirme sua situação com o administrador."
        aviso.dataset.situacao = "PENDENTE"
      } else if (c.suspensao) {
        aviso.textContent = "Você está suspenso para esta partida. Fale com o administrador antes de confirmar presença."
      } else if (c.situacao==="PENDURADO") {
        aviso.textContent = "Você está pendurado. Mais um amarelo gera suspensão."
      } else return
      aviso.hidden = false
    }

    function rodada(r) {
      const item = criar("li")
      const detalhe = criar("div")
      const fase = /^\d+$/.test(r.rodada) ? r.rodada+"ª rodada" : r.rodada
      const data = new Date(r.data+"T12:00:00").toLocaleDateString("pt-BR")
      detalhe.append(criar("strong",r.adversario ? "Contra "+r.adversario : "Partida"),
        criar("small",[fase,data].filter(Boolean).join(" · ")))
      const registros = []
      if (r.participou) {
        if (r.gols) registros.push(r.gols+(r.gols===1 ? " gol" : " gols"))
        if (r.amarelos) registros.push(r.amarelos+(r.amarelos===1 ? " amarelo" : " amarelos"))
        if (r.vermelhos) registros.push(r.vermelhos+(r.vermelhos===1 ? " vermelho" : " vermelhos"))
        if (!registros.length) registros.push("Sem gols ou cartões")
      }
      if (r.suspenso) registros.push(r.participou ? "Jogou suspenso · suspensão mantida" : "Cumpriu 1 jogo de suspensão")
      item.append(detalhe,criar("span",registros.join(" · ")))
      return item
    }

    function selecionar(id) {
      const c = copas.find(item=>String(item.id)===String(id))
      if (!c) return
      el("nomeCopaAtleta").hidden = copas.length>1
      el("nomeCopaAtleta").textContent = titulo(c)
      el("escolhaCopaAtleta").value = String(c.id)
      el("escolhaCopaAtleta").hidden = copas.length<2
      const status = el("situacaoCopaAtleta")
      status.dataset.situacao = c.situacao
      status.textContent = c.suspensao ? "Suspenso por "+c.suspensao+(c.suspensao===1 ? " jogo" : " jogos")
        : c.incompleto ? "Súmula pendente" : c.limite==null ? "Aguardando regulamento"
        : c.situacao==="PENDURADO" ? "Pendurado" : "Sem suspensão registrada"
      el("cicloAtleta").textContent = c.incompleto ? "Faltam súmulas. Os números e a situação disciplinar podem mudar."
        : c.limite==null ? "O administrador ainda precisa confirmar as regras."
        : c.limite===0 ? "Sem suspensão por acúmulo de amarelos."
        : "Amarelos no ciclo atual · "+c.ciclo+" de "+c.limite
      for (const campo of numeros) el(campo+"CopaAtleta").textContent = String(c[campo])
      el("historicoCopaAtleta").open = false
      el("historicoCopaAtleta").hidden = !c.rodadas.length
      el("semRodadasAtleta").hidden = !!c.rodadas.length
      el("rodadasAtleta").replaceChildren(...c.rodadas.map(rodada))
    }

    async function carregar() {
      if (!ativo() || !acessos.equipe() || el("dadosAtleta").hidden) return
      limpar()
      const v = consulta
      const atual = () => v===consulta && ativo() && acessos.equipe() && !el("dadosAtleta").hidden
      el("competicoesAtleta").hidden = false
      mensagem("Carregando suas competições…")
      try {
        const lista = await apiGet("/meu-painel/"+acessos.turmaId()+"/competicoes")
        if (!atual()) return
        if (!Array.isArray(lista)) throw Error()
        if (!lista.length) return mensagem("Você ainda não está inscrito em nenhuma competição desta equipe.")
        copas = lista
        const proxima = jogo?.competicao && copas.find(c=>String(c.id)===String(jogo.competicao.id))
        if (copas.length>1) {
          for (const c of copas) {
            const opcao = criar("option",titulo(c))
            opcao.value = String(c.id)
            el("escolhaCopaAtleta").append(opcao)
          }
        }
        selecionar((proxima || copas[0]).id)
        alertar(proxima)
        el("avisoCopasAtleta").hidden = true
        el("boletimAtleta").hidden = false
      } catch {
        if (atual()) mensagem("Não foi possível carregar suas competições.",true)
      }
    }

    return {limpar,carregar,selecionar}
  })()

  // O histórico carrega separado do próximo jogo para manter a confirmação disponível.
  const participacoes = (() => {
    let consulta = 0, pagina = 1
    const periodo = () => el("periodoAtleta").value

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

  const editorPerfil = (() => {
    const campo = chave => el(chave+"MeuPerfil")
    const janela=campo("dialog"), form=campo("form"), arquivo=campo("arquivo")
    const chaves=["telefone","nascimento","posicao"]
    let sessao=null

    function atual(s) {
      return s && s===sessao && janela.open && s.token===localStorage.getItem("token") &&
        s.turma===acessos.turmaId() && ativo() && acessos.podeVer("meuPainel")
    }

    function fechar(recarregar=true) {
      const pendente=recarregar && atual(sessao) && sessao.atualizar
      sessao=null
      if (janela.open) janela.close()
      form.reset()
      campo("posicao").querySelector("[data-anterior]")?.remove()
      campo("campos").hidden=true
      for (const k of ["turma","nome","avatar","estado","erro"]) campo(k).replaceChildren()
      if (pendente) carregar()
    }

    function erro(texto) {
      campo("erro").textContent=texto
      if (texto) campo("erro").scrollIntoView({block:"nearest"})
    }

    function mudancas(s) {
      const d={}
      for (const k of chaves) {
        const valor=campo(k).value.trim()
        if (valor!==s.inicial[k]) d[k]=valor || null
      }
      if (s.foto!==undefined) d.foto=s.foto
      return d
    }

    function controles() {
      const s=sessao
      const ocupado=!!s?.salvando
      campo("campos").disabled=ocupado
      campo("cancelar").disabled=campo("fechar").disabled=ocupado
      campo("salvar").disabled=ocupado || !s?.dados || !!s.lendo || !Object.keys(mudancas(s)).length
      campo("salvar").textContent=ocupado ? "Salvando…" : "Salvar alterações"
    }

    function previa(s) {
      const a=s.dados
      const foto=s.foto===undefined ? a.foto_url : s.foto
      const avatar=campo("avatar")
      avatar.textContent=(a.nome?.trim() || "Atleta").split(/\s+/).slice(0,2).map(n=>n[0]).join("").toUpperCase()
      if (foto) {
        const img=new Image()
        img.alt=""
        img.onerror=()=>img.remove()
        img.src=foto
        avatar.appendChild(img)
      }
      campo("escolher").hidden=!a.pode_enviar_foto
      campo("escolher").textContent=foto || (s.foto===undefined && a.tem_foto) ? "Trocar foto" : "Adicionar foto"
      campo("remover").hidden=!a.pode_enviar_foto || !a.tem_foto || s.foto!==undefined
      campo("desfazer").hidden=s.foto===undefined
      campo("dica").textContent=s.foto===null ? "A foto será removida ao salvar."
        : s.foto ? "Nova foto. Salve para confirmar."
        : !a.pode_enviar_foto ? "Alteração de foto indisponível."
        : a.tem_foto && !foto ? "Prévia indisponível. Sua foto continua salva." : "JPG, PNG ou WebP de até 5 MB."
      controles()
    }

    function definirFoto(valor) {
      const s=sessao
      if (!atual(s) || !s.dados || s.salvando) return
      s.lendo=null
      s.foto=valor
      erro("")
      previa(s)
    }

    arquivo.onchange=()=>{
      const s=sessao, foto=arquivo.files?.[0]
      arquivo.value=""
      if (!foto || !atual(s) || !s.dados?.pode_enviar_foto || s.salvando) return
      s.lendo=null
      controles()
      if (!["image/jpeg","image/png","image/webp"].includes(foto.type) || !foto.size || foto.size>5*1024*1024)
        return erro("Escolha uma imagem JPG, PNG ou WebP de até 5 MB.")
      erro("")
      const leitor=new FileReader()
      s.lendo=leitor
      controles()
      leitor.onload=()=>{ if (atual(s) && s.lendo===leitor) definirFoto(leitor.result) }
      leitor.onerror=leitor.onabort=()=>{
        if (!atual(s) || s.lendo!==leitor) return
        s.lendo=null
        controles()
        erro("Não foi possível ler essa foto. Escolha outra imagem.")
      }
      leitor.readAsDataURL(foto)
    }

    async function abrir() {
      if (!ativo() || !acessos.podeVer("meuPainel") || !acessos.atletaVinculado() || el("dadosAtleta").hidden) return
      if (janela.open) return
      const turma=acessos.turmaId()
      const s=sessao={turma,token:localStorage.getItem("token"),rota:"/meu-painel/"+turma+"/perfil",inicial:{}}
      campo("turma").textContent=acessos.turmaNome()
      campo("estado").textContent="Carregando seu perfil…"
      campo("repetir").hidden=true
      campo("salvar").hidden=false
      controles()
      janela.showModal()
      try {
        const a=await apiGet(s.rota)
        if (!atual(s)) return
        s.dados=a
        campo("nome").textContent=[a.nome,a.numero_camisa!=null ? "Camisa "+a.numero_camisa : ""].filter(Boolean).join(" · ")
        campo("nascimento").max=a.hoje
        const lista=campo("posicao")
        if (a.posicao && !Array.from(lista.options).some(o=>o.value===a.posicao)) {
          const anterior=new Option(a.posicao,a.posicao)
          anterior.dataset.anterior="1"
          lista.add(anterior)
        }
        for (const k of chaves) {
          campo(k).value=a[k] || ""
          s.inicial[k]=campo(k).value.trim()
        }
        campo("estado").textContent=""
        campo("campos").hidden=false
        previa(s)
      } catch (e) {
        if (!atual(s)) return
        campo("estado").textContent=""
        campo("repetir").hidden=false
        campo("salvar").hidden=true
        erro(e?.erro || "Não foi possível carregar seu perfil.")
      }
    }

    form.onsubmit=async evento=>{
      evento.preventDefault()
      const s=sessao
      if (!atual(s) || !s.dados || s.salvando || s.lendo) return
      const d=mudancas(s)
      if (!Object.keys(d).length) return
      s.salvando=true
      controles()
      erro("")
      try {
        const salvo=await apiPut(s.rota,{...d,versao:s.dados.versao})
        if (!atual(s)) return
        perfil(salvo,salvo.aniversario_hoje===true)
        fechar()
        mostrarToast("Perfil atualizado com sucesso.")
      } catch (e) {
        if (!atual(s)) return
        s.salvando=false
        controles()
        erro(e?.erro || (!(e instanceof TypeError) && e?.message) || "Não foi possível salvar. Tente novamente.")
      }
    }

    form.oninput=form.onchange=()=>{ if (atual(sessao)) controles() }
    campo("escolher").onclick=()=>arquivo.click()
    campo("remover").onclick=()=>definirFoto(null)
    campo("desfazer").onclick=()=>definirFoto(undefined)
    campo("repetir").onclick=()=>{fechar(false);abrir()}
    campo("cancelar").onclick=campo("fechar").onclick=()=>{if (!sessao?.salvando) fechar()}
    janela.oncancel=e=>{e.preventDefault();if (!sessao?.salvando) fechar()}
    el("abrirMeuPerfil").onclick=abrir
    window.addEventListener("storage",e=>{
      if (sessao && (!e.key || ["token","turmaSelecionada"].includes(e.key)) && !atual(sessao)) fechar(false)
    })
    return {
      limpar:()=>fechar(false),
      adiarAtualizacao(){
        if (!atual(sessao)) return false
        sessao.atualizar=true
        return true
      }
    }
  })()

  function limpar() {
    versao++
    editorPerfil.limpar()
    participacoes.limpar()
    competicoes.limpar()
    mensalidades.limpar()
    el("votosAtleta").hidden = true
    el("votosAtleta").textContent = ""
    clearTimeout(timer)
    fecharLista()
    el("vagasAtleta").replaceChildren()
    jogo = null
    enviando = false
    el("dadosAtleta").hidden = el("estadoAtleta").hidden = el("partidaAtleta").hidden = true
    for (const id of ["clubeAtleta","fotoAtleta","nomeAtleta","detalhesAtleta","torneioAtleta","timesAtleta",
      "quandoAtleta","horaAtleta","ondeAtleta","statusAtleta","prazoAtleta","erroAtleta","mensagemAtleta"]) el(id).replaceChildren()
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

  function perfil(a,aniversarioHoje) {
    el("votosAtleta").hidden=true
    el("votosAtleta").textContent=""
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
    el("nomeAtleta").textContent = aniversarioHoje ? "Feliz aniversário, "+nome+"! 🎉" : "Olá, "+nome+"!"
    if (aniversarioHoje) {
      const turma = acessos.turmaNome()?.trim()
      const votos = el("votosAtleta")
      votos.textContent = (turma ? turma+" te deseja " : "Desejamos a você ")+
        "muita saúde, bons jogos e um ano cheio de conquistas!"
      votos.hidden = false
    }
    el("detalhesAtleta").textContent = [
      a.posicao, a.numero_camisa != null ? "Camisa " + a.numero_camisa : ""
    ].filter(Boolean).join("  ·  ")
  }

  // O painel usa a mesma visão de jogador da tela Jogos. A lista só abre sob demanda.
  let consultaFila, revisaoFila=0, lendoLista=false
  const botaoLista=el("verConfirmadosAtleta")
  const painelLista=el("confirmadosAtleta")
  const lista=el("nomesConfirmadosAtleta")
  const avisoLista=el("avisoConfirmadosAtleta")
  const repetirLista=el("repetirConfirmadosAtleta")

  function pararFila(){
    clearTimeout(consultaFila)
    revisaoFila++
  }

  function fecharLista(){
    pararFila()
    lendoLista=false
    painelLista.hidden=true
    botaoLista.setAttribute("aria-expanded","false")
    avisoLista.textContent=""
    repetirLista.hidden=true
    lista.replaceChildren()
  }

  function exibirConfirmados(pessoas){
    lista.replaceChildren()
    repetirLista.hidden=true
    for(const pessoa of pessoas){
      const item=criar("li")
      item.append(criar("span",pessoa.nome || "Atleta"))
      if(pessoa.tipo_participante==="CONVIDADO") item.append(criar("small","Convidado"))
      lista.append(item)
    }
    const n=pessoas.length
    avisoLista.textContent=n===0 ? "Ninguém confirmou presença ainda." :
      n===1 ? "1 presença confirmada" : n+" presenças confirmadas"
  }

  async function consultarPresencas(manual){
    if(!ativo() || !jogo || enviando || lendoLista) return
    if(Date.now()>=fim) return carregar()
    pararFila()
    const id=jogo.id, turma=acessos.turmaId(), atual=revisaoFila
    const valida=()=>atual===revisaoFila && ativo() && !enviando && jogo?.id===id && turma===acessos.turmaId()
    if(manual){
      lendoLista=true
      painelLista.hidden=false
      botaoLista.setAttribute("aria-expanded","true")
      avisoLista.textContent="Consultando presenças…"
      repetirLista.hidden=true
      lista.replaceChildren()
    }
    try {
      const dados=await apiGet("/jogos/"+id+"/presencas?visao=jogador",{silencioso:true,valida})
      if(!valida()) return
      if(String(dados.jogo?.id)!==String(id) || String(dados.jogo.turma_id)!==String(turma) ||
         !Array.isArray(dados.presencas) || !Array.isArray(dados.confirmados)) throw Error()
      const p=dados.presencas[0]
      if(!p || dados.jogo.status!=="AGENDADO" || dados.jogo.ocorreu || Date.now()>=fim) return carregar()
      const promovido=jogo.resposta==="ESPERA" && p.resposta==="CONFIRMADO"
      jogo.resposta=p.resposta
      jogo.posicao_fila=p.posicao_fila
      jogo.vagas=dados.jogo.vagas
      if(!painelLista.hidden) exibirConfirmados(dados.confirmados)
      lendoLista=false
      presenca()
      if(promovido) mostrarToast("Abriu uma vaga e sua presença foi confirmada!")
    } catch {
      if(!valida()) return
      lendoLista=false
      if(!painelLista.hidden){
        lista.replaceChildren()
        avisoLista.textContent="Não foi possível consultar as presenças."
        repetirLista.hidden=false
      }
      acompanharFila()
    }
  }

  botaoLista.onclick=()=>{
    if(painelLista.hidden) return consultarPresencas(true)
    fecharLista()
    acompanharFila()
  }
  repetirLista.onclick=()=>{
    botaoLista.focus()
    return consultarPresencas(true)
  }

  // A consulta periódica continua restrita a quem está na fila de espera.
  function acompanharFila(){
    if(lendoLista) return
    pararFila()
    if(!ativo() || document.hidden || enviando || jogo?.resposta!=="ESPERA" || Date.now()>=fim) return
    const atual=revisaoFila
    consultaFila=setTimeout(()=>{
      if(atual===revisaoFila && !document.hidden) return consultarPresencas(false)
    },30000)
  }

  function presenca() {
    const sim = jogo.resposta === "CONFIRMADO", nao = jogo.resposta === "RECUSADO"
    const status = el("statusAtleta")
    botaoLista.disabled = enviando
    status.dataset.resposta = jogo.resposta
    const espera=jogo.resposta==="ESPERA"
    el("vagasAtleta").innerHTML=vagasJogo.resumo(jogo.vagas)
    el("vagasAtleta").hidden=!jogo.vagas
    status.textContent = enviando ? "Salvando…" : sim ? "Presença confirmada" : nao ? "Você não vai"
      : espera ? vagasJogo.posicao(jogo) : mensalidades.bloqueado() ? "Confirmação bloqueada" : "Aguardando sua resposta"
    el("vouAtleta").hidden = sim || espera
    el("vouAtleta").textContent = vagasJogo.lotado(jogo.vagas) ? "Entrar na fila" : "Confirmar presença"
    el("naoVouAtleta").hidden = nao
    el("naoVouAtleta").textContent = espera ? "Sair da fila" : sim ? "Alterar para “Não vou”" : "Não vou"
    acompanharFila()
    el("vouAtleta").disabled = enviando || mensalidades.bloqueado()
    el("naoVouAtleta").disabled = enviando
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
    if(jogo.resposta==="ESPERA") el("prazoAtleta").textContent="Se abrir uma vaga, você entra automaticamente. Tempo restante de "+tempo+"."
    else
    el("prazoAtleta").textContent = "Você tem " + tempo + " para " + (jogo.resposta==="PENDENTE" ? "responder." : "alterar sua resposta.")
    timer = setTimeout(prazo,Math.min(ms,30000))
  }

  async function carregar() {
    if (!ativo() || enviando || editorPerfil.adiarAtualizacao()) return
    limpar()
    const v = versao, inicio = Date.now()
    aviso("Carregando seu painel…")
    try {
      const dados = await apiGet("/meu-painel/"+acessos.turmaId())
      if (v!==versao || !ativo()) return
      if (!dados.atleta) return aviso("Seu cadastro de atleta está inativo ou indisponível. Fale com o administrador da turma.")
      perfil(dados.atleta,dados.aniversario_hoje===true)
      jogo = dados.jogo
      el("semPartida").hidden = !!jogo
      el("estadoAtleta").hidden = true
      el("dadosAtleta").hidden = false
      escudos()
      aniversario.carregar()
      participacoes.carregar()
      if (acessos.equipe()) competicoes.carregar()
      if (acessos.mensalista()) mensalidades.carregar()
      if (!jogo) return
      const c = jogo.competicao
      const rodada = /^\d+$/.test(c?.rodada) ? c.rodada+"ª rodada" : c?.rodada
      el("torneioAtleta").textContent = c ? [c.nome,c.temporada,rodada].filter(Boolean).join(" · ")
        : jogo.tipo_jogo?.toLowerCase()==="desafio" ? "Desafio" : "Rachão"
      const data = new Date(jogo.data+"T12:00:00")
      const formato = {weekday:"long",day:"numeric",month:"long"}
      if (data.getFullYear()!==new Date().getFullYear()) formato.year="numeric"
      const dia = Number.isNaN(data.getTime()) ? "Data a definir" : data.toLocaleDateString("pt-BR",formato)
      el("quandoAtleta").textContent = dia[0].toUpperCase()+dia.slice(1)
      el("horaAtleta").hidden = !jogo.hora
      el("horaAtleta").textContent = jogo.hora?.slice(0,5) || ""
      el("ondeAtleta").textContent = jogo.local || "Local a definir"
      el("rotaAtleta").replaceChildren()
      locaisJogo.exibir(el("rotaAtleta"),jogo)
      fim = inicio + Number(jogo.prazo_ms)
      el("partidaAtleta").hidden = false
      presenca()
    } catch {
      if (v===versao && ativo()) aviso("Não foi possível carregar seu painel.",true)
    }
  }

  async function responder(resposta) {
    if (!ativo() || !jogo || enviando || !["CONFIRMADO","RECUSADO"].includes(resposta)) return
    if (resposta==="CONFIRMADO" && mensalidades.bloqueado()) return mensalidades.carregar(true)
    if (Date.now() >= fim) return carregar()
    const v = versao
    enviando = true
    fecharLista()
    el("erroAtleta").textContent = ""
    presenca()
    try {
      const resultado = await apiPut("/jogos/"+jogo.id+"/presenca",{resposta})
      if (v!==versao || !ativo()) return
      const p=resultado.presenca
      jogo.resposta=p.resposta
      jogo.vagas=p.vagas
      jogo.posicao_fila=p.posicao_fila
      mostrarToast(vagasJogo.mensagem(p))
    } catch (e) {
      if (v===versao && ativo()) el("erroAtleta").textContent = e?.erro || (e instanceof TypeError ? "" : e?.message) || "Não foi possível salvar. Tente novamente."
      if (v===versao && ativo() && acessos.mensalista()) mensalidades.carregar(true)
    } finally {
      if (v===versao) {
        enviando = false
        if (ativo()) presenca()
      }
    }
  }

  document.addEventListener("visibilitychange",()=>{
    if (!document.hidden && ativo() && !enviando) {
      // O seletor de fotos pode ocultar o app no celular. Preserve o anexo ao voltar.
      if(el("enviarRecibo").open) mensalidades.carregar(true)
      else carregar()
    }
  })
  return {carregar,limpar,responder,escudos,participacoes,competicoes,mensalidades,aniversario}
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