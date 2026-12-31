let historicoJogos = []
let jogosAgendados = []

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
    el("rodadaJogo").parentElement.hidden = !ativo
    if(!ativo) el("rodadaJogo").value=""
    if(typeof clubes!=="undefined") clubes.selecionarRival()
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
    if(c) card.appendChild(criar("p",nomeCopa(c)+" · "+c.rodada,"identificacao-copa"))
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
      const marcados=j.eventos.reduce((n,e)=>n+e.gols,0)
      const resultado=j.placar_a==null ? marcados+" gol(s) dos atletas" : j.placar_a+" × "+j.placar_b
      d.appendChild(criar("summary",titulo+" · "+resultado))
      if(j.placar_a>marcados) d.appendChild(criar("p","Gols contra do adversário: "+(j.placar_a-marcados)))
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
      erro.textContent="Adicione um atleta ou confirme que não houve gols nem cartões para os atletas."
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
      // A súmula inclui quem jogou mesmo sem gols ou cartões.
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
    const golsContra=el("golsContraSumula").valueAsNumber
    const {a,b}=s.fechamentoJogo.placar
    if(!Number.isInteger(golsContra) || golsContra<0 || total("gols")+golsContra!==a){
      el("erroLancamento").textContent="O placar indica "+a+" gol(s) da equipe. Confira os gols dos atletas e os gols contra do adversário."
      el("golsContraSumula").focus()
      return
    }
    if(golsContra) dados.push(["Gols contra do adversário",golsContra,"—","—"])
    dados.push(["Total da equipe",a,total("amarelos"),total("vermelhos")])
    tabela(resumo,["Atleta","Gols","Amarelos","Vermelhos"],dados)
    el("criteriosConferencia").textContent=[
      "Placar final: "+a+" × "+b,
      zerar?"Zerar amarelos antes do jogo":"Manter o acúmulo de amarelos",
      simultaneos==="somar"?"Somar suspensões simultâneas":"Aplicar a maior suspensão simultânea"
    ].join(" · ")
    s.revisao={golsContra,eventos,zerar,simultaneos,semOcorrencias:s.campos.size===0}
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
    const respostas=new Map(s.fechamentoJogo.conferencia.map(p=>[p.id,p.resposta]))
    if(presencas.length!==respostas.size || presencas.some(p=>respostas.get(p.id)!==p.resposta)){
      aviso("A lista mudou. Feche a conferência e reabra o jogo para atualizar as presenças.")
      return
    }
    const ids=new Set(s.fechamentoJogo.presentesReais)
    s.atletas=presencas.filter(p=>ids.has(Number(p.jogador_id)))
    if(!s.atletas.length || s.atletas.length!==ids.size){ aviso("Reabra o jogo e confira a lista de atletas."); return }
    el("golsContraSumula").value="0"
    el("placarSumula").textContent="Placar da partida: "+s.fechamentoJogo.placar.a+" × "+s.fechamentoJogo.placar.b+" · "+s.atletas.length+" em campo"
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
  async function abrir(c,id,ocorreu,fechamentoJogo){
    if(!abaCompeticao.permitida() || sessao) return
    const s={id,ocorreu,fechamentoJogo,turma:turma(),competicaoId:c.id,rota:rota(turma(),c.id)}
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
      const resultado=await apiPut("/jogos/"+s.id+"/finalizar",{
        ...s.fechamentoJogo,
        sumula:{origem:"manual",competicaoId:s.competicaoId,versao:s.versao,
          conferida:true,golsContra:s.revisao.golsContra,eventos,semOcorrencias,zerar,simultaneos,
          cienteSuspensos:el("cienteSuspenso").checked}
      })
      if(!atual(s)) return
      if(!resultado.ok) throw new Error(resultado.erro || "Não foi possível finalizar o jogo.")
      fechar()
      fechamento.fechar()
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

// Locais de jogo. Contatos e observações ficam restritos ao cadastro do administrador.
const locaisJogo=(()=>{
  const el=id=>document.getElementById(id)
  const turma=()=>Number(acessos.turmaId())
  const pode=()=>turma()>0 && acessos.administrador()
  const rota=()=>"/locais-jogo/"+turma()
  const titulo=l=>[l.nome,l.campo].filter(Boolean).join(" · ")
  const endereco=l=>[l.logradouro || l.nome,l.numero,l.complemento,l.bairro,l.cidade,l.uf,
    l.cep?.replace(/^(\d{5})(\d{3})$/,"$1-$2")].filter(Boolean).join(", ")
  const entrada=id=>el("local"+id)
  const seletor=id=>el("campo"+id)
  const destinos=["Jogo","Semanal","Troca"]
  const textoHTML=valor=>String(valor??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  let lista=[],consulta=0,edicao=null,troca=null
  function no(tag,texto,classe){
    const n=document.createElement(tag)
    if(texto) n.textContent=texto
    if(classe) n.className=classe
    return n
  }
  function maps(nome,lat,lng){
    const alvo=Number.isFinite(lat) && Number.isFinite(lng) ? lat+","+lng : nome?.trim()
    if(!alvo) return ""
    const params=new URLSearchParams({api:"1",destination:alvo})
    return "https://www.google.com/maps/dir/?"+params
  }
  function caminho(jogo){
    const alvo=maps(jogo.local_endereco || jogo.local,jogo.local_latitude,jogo.local_longitude)
    if(!alvo) return null
    const link=no("a","Como chegar ↗","local-rota")
    link.href=alvo
    link.target="_blank"
    link.rel="noopener noreferrer"
    link.title="Abrir rota no Google Maps"
    link.onclick=e=>e.stopPropagation()
    return link
  }
  function exibir(area,jogo,alterar=false){
    const link=caminho(jogo)
    const linha=no("div",null,"local-acesso")
    if(jogo.local_endereco) linha.append(no("span",jogo.local_endereco))
    if(link) linha.append(link)
    if(alterar && pode() && jogo.status==="AGENDADO"){
      const editar=no("button","Alterar horário ou local","local-botao")
      editar.type="button"
      editar.onclick=e=>{e.stopPropagation();abrirTroca(jogo)}
      linha.append(editar)
    }
    if(linha.childElementCount) area.append(linha)
  }
  function desenhar(){
    el("estadoLocais").textContent=lista.length?"":"Cadastre o primeiro campo para reutilizar o endereço nos jogos."
    el("listaLocais").replaceChildren(...lista.map(l=>{
      const card=no("article",null,"local-card")
      const info=no("div")
      const cab=no("div",null,"local-titulo")
      cab.append(no("strong",titulo(l)))
      if(l.padrao || !l.ativo) cab.append(no("small",l.ativo?"Padrão":"Inativo",l.ativo?"local-padrao":"local-inativo"))
      info.append(cab,no("p",endereco(l)))
      if(l.telefone) info.append(no("p",l.telefone))
      const acoes=no("div",null,"local-acoes")
      const botao=no("button",l.ativo?"Editar":"Editar ou reativar","local-botao")
      botao.type="button"
      botao.onclick=()=>editar(l)
      acoes.append(caminho({local_endereco:endereco(l),local_latitude:l.latitude,local_longitude:l.longitude}),botao)
      card.append(info,acoes)
      return card
    }))
  }
  function sinalizar(id){
    const sel=seletor(id), manual=entrada(id)
    const l=lista.find(l=>l.ativo && l.id===Number(sel.value))
    const botao=el("editarLocal"+id)
    if(botao){
      botao.hidden=!l || !pode()
      botao.onclick=botao.hidden ? null : ()=>editar(l,id)
    }
    const avulso=sel.value===""
    manual.hidden=!avulso
    manual.required=avulso
    el("endereco"+id).textContent=l ? endereco(l) : avulso ? "" : "Local indisponível. Escolha outro campo ou informe um local avulso."
  }
  function selecionar(id,atual=null){
    const sel=seletor(id)
    const fixo=atual?.local_id
    const chave=atual ? (fixo ?? "") : (lista.find(l=>l.padrao && l.ativo)?.id ?? "")
    const opcoes=lista.filter(l=>l.ativo).map(l=>new Option(titulo(l)+" — "+l.cidade+(l.padrao?" (padrão)":""),String(l.id)))
    if(chave && !opcoes.some(o=>o.value===String(chave))){
      const o=new Option("Selecione outro local","indisponivel")
      o.disabled=true
      opcoes.push(o)
    }
    sel.replaceChildren(...opcoes,new Option("Informar local avulso",""))
    sel.value=String(chave)
    entrada(id).value=fixo ? "" : atual?.local || ""
    sel.onchange=()=>{sel.dataset.escolhido="1";sinalizar(id)}
    entrada(id).oninput=()=>{sel.dataset.escolhido="1"}
    sel.dataset.escolhido=atual?"1":""
    sinalizar(id)
  }
  function ler(id){
    const sel=seletor(id)
    const l=lista.find(l=>l.ativo && l.id===Number(sel.value))
    return {local_id:l?.id??null, local:sel.value ? (l ? titulo(l) : "") : entrada(id).value.trim()}
  }
  function atualizar(id){
    const sel=seletor(id)
    const atual=sel.dataset.escolhido ? {local_id:sel.value || null,local:entrada(id).value} : null
    selecionar(id,atual)
  }
  async function carregar(){
    if(!pode()) return
    const t=turma(),v=++consulta
    el("estadoLocais").textContent="Consultando locais…"
    try {
      const dados=await apiGet(rota())
      if(v!==consulta || turma()!==t || !pode()) return
      if(!Array.isArray(dados)) throw Error()
      lista=dados
      desenhar()
      atualizar("Jogo")
      if(el("modalProgramacao").open) atualizar("Semanal")
      if(troca) atualizar("Troca")
      el("alertaLocais").textContent=""
    } catch {
      if(v!==consulta || turma()!==t) return
      el("estadoLocais").textContent="Não foi possível atualizar os locais. Abra esta aba novamente para tentar."
      el("alertaLocais").textContent="Não foi possível atualizar os locais. Você pode informar o local avulso."
    }
  }
  function lerCadastro(form){
    const dados=Object.fromEntries(new FormData(form))
    const ponto=dados.ponto.trim()
    const par=ponto.match(/^([+-]?\d+(?:\.\d+)?)\s*[,; ]\s*([+-]?\d+(?:\.\d+)?)$/)
    delete dados.ponto
    const latitude=par ? Number(par[1]) : null, longitude=par ? Number(par[2]) : null
    const invalido=ponto && (!par || Math.abs(latitude)>90 || Math.abs(longitude)>180)
    form.elements.ponto.setCustomValidity(invalido?"Cole a latitude e a longitude no formato -26.0800, -53.0500.":"")
    return {...dados,latitude,longitude,padrao:form.elements.padrao.checked,ativo:form.elements.ativo.checked}
  }
  function editar(l=null,origem=null){
    if(!pode() || edicao) return
    const estado=edicao={t:turma(),salvando:false}
    const modal=el("modalLocal"),form=el("formLocal"),campos=form.elements
    const erro=el("erroLocal"),btn=form.querySelector('[type="submit"]')
    form.reset()
    btn.disabled=false
    erro.textContent=""
    el("tituloLocal").textContent=l?"Editar local":"Cadastrar local"
    el("controleAtivoLocal").hidden=el("avisoEdicaoLocal").hidden=!l
    if(l){
      for(const campo of campos){
        if(campo.type==="checkbox") campo.checked=!!l[campo.name]
        else if(campo.name) campo.value=l[campo.name]??""
      }
      if(l.latitude!=null && l.longitude!=null) campos.ponto.value=l.latitude+", "+l.longitude
    }
    function previa(){
      if(!campos.ativo.checked) campos.padrao.checked=false
      campos.padrao.disabled=!campos.ativo.checked
      const d=lerCadastro(form)
      const link=el("verMapaLocal")
      link.hidden=!campos.ponto.validity.valid || (!d.cidade.trim() && d.latitude==null)
      if(link.hidden) link.removeAttribute("href")
      else link.href=maps(endereco(d),d.latitude,d.longitude)
    }
    function fechar(){modal.close();edicao=null;form.reset()}
    form.oninput=previa
    previa()
    modal.oncancel=e=>{e.preventDefault();if(!estado.salvando) fechar()}
    form.querySelector("[data-voltar]").onclick=()=>{if(!estado.salvando) fechar()}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(estado!==edicao || estado.salvando || estado.t!==turma() || !pode()) return
      const dados=lerCadastro(form)
      if(!form.reportValidity()) return
      if(!dados.nome.trim() || !dados.cidade.trim()){erro.textContent="Informe o nome e a cidade.";return}
      erro.textContent=""
      btn.disabled=estado.salvando=true
      try{
        const salvo=l?await apiPut(rota()+"/"+l.id,dados):await apiPost(rota(),dados)
        if(estado!==edicao || estado.t!==turma() || !pode()) return
        if(!salvo?.id) throw Error("Não foi possível confirmar o cadastro.")
        consulta++
        lista=lista.filter(x=>x.id!==salvo.id)
        if(salvo.padrao) lista.forEach(x=>x.padrao=false)
        lista.unshift(salvo)
        desenhar()
        if(origem!=="Jogo") atualizar("Jogo")
        if(origem) selecionar(origem,{local_id:salvo.id})
        if(origem==="Troca" && troca) troca.tocouLocal=true
        if(origem && l && acessos.mensalista()){
          await agendaJogos.carregar(salvo.id)
          if(estado!==edicao || estado.t!==turma()) return
        }
        fechar()
        if(!origem || origem==="Jogo") mostrarToast(l?"Local atualizado.":"Local salvo.")
      } catch(err){
        if(estado===edicao){
          erro.textContent=err?.erro || err?.message || "Não foi possível salvar o local."
          btn.disabled=estado.salvando=false
        }
      }
    }
    modal.showModal()
    modal.scrollTop=0
  }
  function abrirTroca(jogo){
    if(!pode() || troca || Number(jogo.turma_id)!==turma()) return
    const estado=troca={t:turma(),salvando:false}
    const modal=el("modalTrocaLocal"),form=el("formTrocaLocal")
    const erro=el("erroTrocaLocal"),btn=form.querySelector('[type="submit"]')
    btn.disabled=false
    erro.textContent=""
    const hora=el("horaTrocaLocal"),anterior=String(jogo.hora||"").slice(0,5)
    el("anteriorTrocaLocal").textContent=formatarDataBR(jogo.data)+(anterior?" às "+anterior:"")+" · "+jogo.local
    hora.value=anterior
    hora.required=!!anterior
    const alterarLocal=()=>{estado.tocouLocal=true}
    form.oninput=e=>{if(e.target!==hora) alterarLocal()}
    selecionar("Troca",jogo)
    function fechar(){modal.close();troca=null}
    modal.oncancel=e=>{e.preventDefault();if(!estado.salvando) fechar()}
    form.querySelector("[data-voltar]").onclick=()=>{if(!estado.salvando) fechar()}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(troca!==estado || estado.t!==turma() || estado.salvando || !pode()) return
      const d=ler("Troca")
      const alterouHora=hora.value && hora.value!==anterior
      if(alterouHora){
        d.hora=hora.value
        if(!estado.tocouLocal && d.local_id===(jogo.local_id??null) && (d.local_id || d.local===jogo.local))
          d.manter_local=true
      }
      if(!d.local && !d.manter_local){erro.textContent="Escolha ou informe o local.";return}
      btn.disabled=estado.salvando=true
      try{
        await apiPut("/jogos/"+estado.t+"/"+jogo.id+"/local",d)
        if(troca!==estado || estado.t!==turma()) return
        fechar()
        mostrarToast("Partida atualizada.")
        await carregarJogosAgendados()
      } catch(err){
        if(troca===estado){
          erro.textContent=err?.erro || err?.message || "Não foi possível alterar o local."
          btn.disabled=estado.salvando=false
        }
      }
    }
    modal.showModal()
  }
  function limpar(){
    consulta++
    lista=[]
    edicao=troca=null
    for(const id of ["Local","TrocaLocal"]){
      if(el("modal"+id).open) el("modal"+id).close()
      el("form"+id).reset()
    }
    for(const id of destinos) selecionar(id)
    for(const id of ["listaLocais","estadoLocais","alertaLocais","rotaAtleta","anteriorTrocaLocal"]) el(id).replaceChildren()
  }
  return {carregar,limpar,ler,selecionar,editar,exibir,textoHTML}
})()

const agendaJogos = (() => {
  const el=id=>document.getElementById(id)
  const dias=["Domingo","Segunda-feira","Terça-feira","Quarta-feira","Quinta-feira","Sexta-feira","Sábado"]
  const turma=()=>Number(acessos.turmaId())
  const pode=()=>acessos.administrador() && acessos.mensalista()
  const rota=()=>"/programacoes-jogos/"+turma()
  const textoErro=e=>e?.erro || e?.message || "Não foi possível salvar. Confira a conexão."
  const dataBR=d=>String(d).slice(0,10).split("-").reverse().join("/")
  let consulta=0, aberta=null, timer
  function no(tag,texto,classe){
    const n=document.createElement(tag)
    if(texto!=null) n.textContent=texto
    if(classe) n.className=classe
    return n
  }
  function botao(texto,acao,classe){
    const b=no("button",texto,classe)
    b.type="button"
    b.onclick=()=>acao(b)
    return b
  }
  function fechar(){
    if(!aberta) return
    aberta.modal.close()
    aberta.form.reset()
    aberta=null
  }
  function limpar(){
    consulta++
    clearTimeout(timer)
    fechar()
    el("listaProgramacoes").replaceChildren()
    el("avisoProgramacoes").textContent=""
    el("programacaoSemanal").hidden=true
  }
  function dialogo(id,acao){
    const modal=el("modal"+id), form=el("form"+id)
    const s=aberta={modal,form,turma:turma(),salvando:false}
    const erro=el("erro"+id)
    erro.textContent=""
    const travar=valor=>{
      s.salvando=valor
      for(const campo of form.elements) campo.disabled=valor
    }
    travar(false)
    form.querySelector("[data-voltar]").onclick=fechar
    modal.oncancel=e=>{e.preventDefault();if(!s.salvando) fechar()}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(aberta!==s || s.salvando || s.turma!==turma() || !acessos.administrador()) return
      erro.textContent=""
      try {
        const operacao=acao()
        travar(true)
        const mensagem=await operacao
        if(aberta!==s || s.turma!==turma()) return
        travar(false)
        fechar()
        mostrarToast(mensagem)
      } catch(e){
        if(aberta===s){ travar(false); erro.textContent=textoErro(e) }
        return
      }
      await atualizar()
    }
    modal.showModal()
    modal.scrollTop=0
  }

  function ler(){
    return {
      dia_jogo:Number(el("diaPartidaSemanal").value),hora_jogo:el("horaPartidaSemanal").value,
      dia_publicacao:Number(el("diaPublicacaoSemanal").value),hora_publicacao:el("horaPublicacaoSemanal").value,
      ...locaisJogo.ler("Semanal"),limite_vagas:el("vagasSemanal").value===""?null:el("vagasSemanal").valueAsNumber
    }
  }
  function prever(p,agora=new Date()){
    const f=new Intl.DateTimeFormat("en-GB",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",
      year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"})
    const partes=Object.fromEntries(f.formatToParts(agora).map(x=>[x.type,x.value]))
    const data=new Date(Date.UTC(+partes.year,+partes.month-1,+partes.day))
    let diferenca=(p.dia_publicacao-data.getUTCDay()+7)%7
    if(!diferenca && p.hora_publicacao<partes.hour+":"+partes.minute) diferenca=7
    data.setUTCDate(data.getUTCDate()+diferenca)
    const publicacao=dataBR(data.toISOString())
    data.setUTCDate(data.getUTCDate()+(p.dia_jogo-p.dia_publicacao+7)%7)
    return "Publicação em "+publicacao+" às "+p.hora_publicacao+" · Jogo em "+dataBR(data.toISOString())+" às "+p.hora_jogo
  }
  function editar(p=null){
    if(!pode() || aberta) return
    const form=el("formProgramacao")
    form.reset()
    el("tituloProgramacao").textContent=p?"Editar programação":"Programar rachão"
    for(const [id,dia] of [["diaPartidaSemanal",p?.dia_jogo??4],["diaPublicacaoSemanal",p?.dia_publicacao??1]]){
      el(id).replaceChildren(...dias.map((d,i)=>new Option(d,String(i))))
      el(id).value=String(dia)
    }
    el("horaPartidaSemanal").value=p?.hora_jogo??"20:30"
    el("horaPublicacaoSemanal").value=p?.hora_publicacao??"18:00"
    locaisJogo.selecionar("Semanal",p)
    el("vagasSemanal").value=p?.limite_vagas??""
    function previa(){
      const d=ler()
      const invalida=d.dia_jogo===d.dia_publicacao && d.hora_publicacao>=d.hora_jogo
      const erro="No mesmo dia, publique antes do horário do jogo."
      el("horaPublicacaoSemanal").setCustomValidity(invalida?erro:"")
      el("previsaoSemanal").textContent=!d.hora_jogo || !d.hora_publicacao ? "Preencha os dois horários."
        : invalida ? erro : p && !p.ativa ? "A programação continuará pausada até você retomar." : prever(d)
    }
    form.oninput=previa
    previa()
    dialogo("Programacao",async()=>{
      const dados=ler()
      if(!dados.local) throw Error("Informe o local do jogo.")
      if(p) await apiPut(rota()+"/"+p.id,{...dados,versao:p.versao})
      else await apiPost(rota(),dados)
      return "Programação semanal salva."
    })
    aberta.regra=p
  }

  function cancelar(jogo,regra=null){
    if(aberta || !acessos.administrador() || Number(jogo.turma_id)!==turma()) return
    const dia=regra?.partida || jogo.data
    const hora=regra?.hora_jogo || String(jogo.hora || "").slice(0,5)
    const semanal=regra || jogo.programacao_id
    el("tipoCancelarPartida").textContent=semanal?"Rachão semanal":jogo.competicao?.nome || (jogo.tipo_jogo==="rachao"?"Rachão":"Amistoso")
    el("dadosCancelarPartida").textContent=dataBR(dia)+" às "+hora+" · "+jogo.local
    el("avisoCancelarPartida").textContent="O motivo ficará visível para a turma no histórico. Esta partida não contará como jogo ou falta."+
      (semanal?" Somente esta data será cancelada. A programação será mantida.":"")
    el("motivoCancelarPartida").value=""
    dialogo("CancelarPartida",async()=>{
      const motivo=el("motivoCancelarPartida").value.trim()
      if(!motivo) throw Error("Informe o motivo do cancelamento.")
      if(regra) await apiPut(rota()+"/"+regra.id+"/cancelar-data",{motivo,versao:regra.versao,data:dia})
      else await apiPut("/jogos/"+turma()+"/"+jogo.id+"/cancelar",{motivo})
      return "Partida cancelada. O motivo foi registrado no histórico."
    })
  }

  function linha(p){
    const card=no("article",null,"agenda-regra")
    const dados=no("div")
    dados.append(no("strong",dias[p.dia_jogo]+" às "+p.hora_jogo+" · "+p.local),
      no("p","Publicação semanal · "+dias[p.dia_publicacao]+" às "+p.hora_publicacao+
        (p.limite_vagas?" · "+p.limite_vagas+" vagas":" · Sem limite")))
    dados.append(no("span",p.ativa ? "Publica em "+dataBR(p.publicacao)+" · Jogo em "+dataBR(p.partida)
      : "Pausada · Os jogos publicados permanecem na agenda.",p.ativa?"agenda-datas":"agenda-pausa"))
    const acoes=no("div",null,"agenda-acoes")
    acoes.append(botao("Editar",()=>editar(p)),botao(p.ativa?"Pausar":"Retomar",async b=>{
      if(!pode() || turma()!==Number(p.turma_id)) return
      b.disabled=true
      try {
        await apiPut(rota()+"/"+p.id+"/estado",{ativa:!p.ativa,versao:p.versao})
        if(turma()!==Number(p.turma_id)) return
        mostrarToast(p.ativa?"Programação pausada. Os jogos já publicados foram mantidos.":"Programação retomada.")
        await atualizar()
      } catch(e){ b.disabled=false; mostrarToast(textoErro(e),"error") }
    }))
    if(p.ativa) acoes.append(botao("Cancelar "+dataBR(p.partida),()=>cancelar(p,p),"agenda-cancelar"))
    card.append(dados,acoes)
    return card
  }

  async function carregar(localEditado=null){
    clearTimeout(timer)
    const bloco=el("programacaoSemanal")
    if(!pode()){ bloco.hidden=true;return }
    const v=++consulta,t=turma()
    bloco.hidden=false
    el("novaProgramacao").onclick=()=>editar()
    const lista=el("listaProgramacoes"), aviso=el("avisoProgramacoes")
    aviso.textContent=""
    try {
      const regras=await apiGet(rota())
      if(v!==consulta || t!==turma() || !pode()) return
      // Editar o cadastro também atualiza as séries vinculadas. Mantenha o
      // rascunho e aceite a nova versão só se a alteração foi apenas no local.
      const anterior=aberta?.regra
      if(localEditado!=null && anterior?.local_id===localEditado){
        const nova=regras.find(r=>r.id===anterior.id)
        const campos=["turma_id","local_id","dia_jogo","hora_jogo","dia_publicacao",
          "hora_publicacao","publicacao","ativa","limite_vagas"]
        if(nova && nova.versao===anterior.versao+1 && campos.every(k=>nova[k]===anterior[k])){
          anterior.versao=nova.versao
        }
      }
      lista.replaceChildren(...regras.map(linha))
      const proxima=regras.find(p=>p.ativa)
      if(proxima){
        const ms=Date.parse(proxima.publicacao+"T"+proxima.hora_publicacao+":00-03:00")-Date.now()
        timer=setTimeout(()=>{
          if(t===turma() && v===consulta && el("jogos").classList.contains("ativa") && !aberta) atualizar()
        },Math.max(15000,ms+1500))
      }
    } catch(e){
      if(v===consulta && t===turma()){
        lista.replaceChildren()
        aviso.replaceChildren(no("span","Não foi possível consultar a programação. "),botao("Tentar novamente",carregar))
      }
    }
  }
  async function atualizar(){
    const t=turma()
    await carregar()
    if(t!==turma()) return
    await Promise.allSettled([carregarJogosAgendados(),carregarHistorico()])
  }

  function cancelado(jogo){
    const card=no("li",null,"historico-card partida-cancelada")
    card.id="cancelado-"+jogo.id
    const cab=no("div",null,"historico-header")
    cab.append(no("strong",dataBR(jogo.data)+" · "+String(jogo.hora || "").slice(0,5)),
      no("span",jogo.competicao?.nome || (jogo.programacao_id?"Rachão semanal":jogo.tipo_jogo==="desafio"?"Amistoso":"Rachão")),
      no("span","Cancelado","selo-cancelado"))
    const dados=[jogo.competicao?.rodada,jogo.adversario_nome || jogo.competicao?.adversario,jogo.local].filter(Boolean)
    const justificativa=no("p")
    justificativa.append(no("strong","Motivo do cancelamento"),no("span",jogo.motivo_cancelamento))
    card.append(cab,no("div",dados.join(" · ")),justificativa)
    return card
  }
  return {limpar,carregar,cancelar,cancelado}
})()

const vagasJogo = (() => {
  const lotado = v => !!v && v.ocupadas >= v.limite
  const posicao = p => p.posicao_fila+"º na fila de espera"
  function mensagem(p){
    if(p.resposta==="ESPERA") return "Você está em "+posicao(p)+"."
    if(p.resposta==="CONFIRMADO") return "Presença confirmada."
    return p.resposta==="RECUSADO" ? "Ausência informada." : "Resposta alterada para pendente."
  }
  function resumo(v){
    if(!v) return ""
    const livres = Math.max(0,v.limite-v.ocupadas)
    const texto = livres===0 ? "Lotado" : livres===1 ? "1 vaga livre" : livres+" vagas livres"
    return `<div class="ocupacao-jogo ${livres ? "" : "sem-vagas"}">
      <div class="vagas-legenda">
        <strong>${texto}</strong>
        <span>${v.ocupadas} de ${v.limite} vagas ocupadas</span>
        ${v.espera ? `<span>${v.espera} na fila</span>` : ""}
      </div>
      <progress max="${v.limite}" value="${v.ocupadas}" aria-label="Vagas ocupadas"></progress>
    </div>`
  }
  function atualizarCartao(card, jogo){
    if(!jogo.vagas) return
    const agendado=jogosAgendados.find(j=>Number(j.id)===Number(jogo.id))
    if(agendado) agendado.vagas=jogo.vagas
    card.querySelector(".ocupacao-jogo")?.remove()
    card.querySelector(".historico-header")?.insertAdjacentHTML("afterend",resumo(jogo.vagas))
  }
  function fila(detalhe,jogo,inscritos){
    if(!jogo.vagas) return
    const bloco=document.createElement("section")
    bloco.className="espera-jogo"
    bloco.onclick=e=>e.stopPropagation()
    const cab=document.createElement("div")
    const titulo=document.createElement("strong")
    const espera=inscritos.filter(p=>p.resposta==="ESPERA").sort((a,b)=>a.posicao_fila-b.posicao_fila)
    titulo.textContent="Fila de espera · "+espera.length
    const atualizar=document.createElement("button")
    atualizar.type="button"
    atualizar.textContent="Atualizar lista"
    atualizar.onclick=async()=>{
      atualizar.disabled=true
      detalhe.remove()
      await abrirJogo(jogo.id)
    }
    cab.append(titulo,atualizar)
    bloco.append(cab)
    const nota=document.createElement("p")
    nota.textContent="Se alguém desistir, a primeira pessoa da fila ganha a vaga automaticamente."
    bloco.append(nota)
    if(espera.length){
      const lista=document.createElement("ol")
      for(const p of espera){
        const item=document.createElement("li")
        item.textContent=p.nome+(p.convidado_id!=null ? " · Convidado" : "")
        lista.append(item)
      }
      bloco.append(lista)
    }
    detalhe.querySelector("[data-fila]")?.replaceWith(bloco)
  }
  return {lotado,posicao,mensagem,resumo,atualizarCartao,fila}
})()

async function criarJogo(){

  let pode = await usuarioTemPermissao("jogos", "criar")

  if(!pode){
    mostrarToast("Sem permissão", "error")
    return
  }

  let data = document.getElementById("dataJogo").value
  let hora = document.getElementById("horaJogo").value
  const {local,local_id}=locaisJogo.ler("Jogo")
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

    const campoVagas = document.getElementById("limiteVagas")
    const limite = turmaSelecionada.tipo_gestao==="mensalistas" && campoVagas.value!=="" ? campoVagas.valueAsNumber : null
    if(turmaSelecionada.tipo_gestao==="mensalistas" && (campoVagas.validity.badInput ||
      (limite!=null && (!Number.isInteger(limite) || limite<1 || limite>32767)))){
      mostrarToast("Informe a quantidade de vagas com um número inteiro positivo ou deixe em branco.","error")
      campoVagas.focus()
      return
    }
    const rival = clubes.vinculo()
    if (!rival) return
    const copa = sumulas.vinculo()
    if(!copa) return
    const resultado = await apiPost("/jogos", {
  data: data,
  hora: hora,
  local,local_id,
  turma_id: turmaId,
  tipo_jogo: tipoJogo,
      limite_vagas: limite,
      ...copa, ...rival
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
    locaisJogo.selecionar("Jogo")
    campoVagas.value = ""
    document.getElementById("competicaoJogo").value = ""
    sumulas.selecionar()
    clubes.selecionarRival(true)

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
    if (turmaId !== Number(JSON.parse(localStorage.getItem("turmaSelecionada"))?.turma_id)) return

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
        <span>📍 ${locaisJogo.textoHTML(jogo.local)}</span>
      </div>

      <span>
  🟡 AGENDADO
  ·
  ${String(jogo.tipo_jogo || "rachao").toLowerCase() === "desafio"
    ? "🔵 DESAFIO"
    : "🟢 RACHÃO"}
</span>
          ${jogo.programacao_id ? '<span class="selo-semanal">Semanal</span>' : ""}

    </div>

        ${vagasJogo.resumo(jogo.vagas)}
  </div>
`)
    sumulas.identificar(lista.lastElementChild,jogo.competicao)
    clubes.decorar(lista.lastElementChild,jogo)
    locaisJogo.exibir(lista.lastElementChild,jogo,true)
  }
}

function mostrarProximosJogosPainel(){
  clubes.painel()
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

    const ehJogador = acessos.jogador()
    const resultado = await apiGet(
      `/jogos/${jogoId}/presencas` + (ehJogador ? "?visao=jogador" : "")
    )

    const jogo = resultado.jogo
    vagasJogo.atualizarCartao(card,jogo)
    const presencasJogo = resultado.presencas || []
    const jogadoresConfirmados = resultado.confirmados || []

    const turmaSelecionada = JSON.parse(
      localStorage.getItem("turmaSelecionada")
    )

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
      const espera = presenca.resposta==="ESPERA"
      if(espera) respostaTexto = vagasJogo.posicao(presenca)+". Se abrir uma vaga, sua presença será confirmada automaticamente."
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

      const prazoAberto = jogo.status === "AGENDADO" && !jogo.ocorreu

      if(prazoAberto){

        botoes = `
          <div style="
            display:flex;
            gap:10px;
            flex-wrap:wrap;
            margin-top:15px;
          ">

            ${presenca.bloqueado_por_atraso && presenca.resposta!=="CONFIRMADO"
              ? '<span class="bloqueio-presenca">Confirmação e fila bloqueadas. Consulte as mensalidades no seu painel.</span>' : ""}
            <button ${presenca.bloqueado_por_atraso || espera || presenca.resposta==="CONFIRMADO" ? "hidden" : ""}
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
              ${vagasJogo.lotado(jogo.vagas) ? "Entrar na fila" : "Confirmar presença"}
            </button>

            <button ${presenca.resposta==="RECUSADO" ? "hidden" : ""}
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
              ${espera ? "Sair da fila" : presenca.resposta==="CONFIRMADO" ? "Cancelar presença" : "Recusar convite"}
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
            📍 ${locaisJogo.textoHTML(jogo.local)}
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
    // Só destaque o administrador se o seu atleta estiver na lista deste jogo.
    const minhaPresenca = mensalistasJogo.find(p =>
      resultado.meu_jogador_id != null && Number(p.jogador_id)===Number(resultado.meu_jogador_id))
    if (minhaPresenca) {
      mensalistasJogo.splice(mensalistasJogo.indexOf(minhaPresenca),1)
      mensalistasJogo.unshift(minhaPresenca)
    }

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

    const jogoJaAconteceu = jogo.ocorreu === true

// ==================================================
// COMPOSIÇÃO AUTOMÁTICA
// ==================================================

let blocoComposicao = ""

const tipoJogo =
  String(jogo.tipo_jogo || "rachao").toLowerCase()


// ==================================================
// RACHÃO → 2 TIMES
// ==================================================

    const composicao = tipoJogo === "rachao" ? gerarComposicaoEquilibrada(presencasJogo, jogoId) : null
    if(tipoJogo === "rachao"){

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
          📍 ${locaisJogo.textoHTML(jogo.local)}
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
          data-conferir-jogo type="button"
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
          ${jogo.competicao && !jogoJaAconteceu ? "Ver suspensões" : "Finalizar jogo"}
  </button>

        <button type="button" class="agenda-cancelar" data-cancelar-jogo>Cancelar partida</button>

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

        <div data-fila></div>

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
            ${vagasJogo.lotado(jogo.vagas) ? "Colocar convidado na fila" : "Adicionar convidado"}
            </button>
          </div>

          <small style="display:block; margin-top:8px; color:#64748b;">
          ${jogo.vagas ? "O convidado ocupa uma vaga neste jogo e segue a mesma ordem de espera." : "O convidado será registrado somente neste jogo."}
          </small>
        </div>
      ` : ""}

      ${blocoComposicao}


<h4>👥 ${jogo.competicao ? "Atletas inscritos" : turmaSelecionada.tipo_gestao==="mensalistas" ? "Mensalistas" : "Atletas"} (${mensalistasJogo.length})</h4>

${mensalistasJogo.map(p => {

  let statusTexto =
    p.resposta === "CONFIRMADO"
      ? "✅ Confirmado"
      : p.resposta === "RECUSADO"
        ? "❌ Recusado"
        : p.resposta==="ESPERA" ? vagasJogo.posicao(p) : "🟡 Pendente"

  let botoesAdmin = ""

  if(jogo.status === "AGENDADO"){

    botoesAdmin = `
      <div style="
        display:flex;
        gap:8px;
        flex-wrap:wrap;
        margin-top:8px;
      ">

        ${p.bloqueado_por_atraso && p.resposta!=="CONFIRMADO" ? '<span class="bloqueio-presenca">Bloqueio por mensalidade em atraso</span>' : ""}
        <button ${p.bloqueado_por_atraso || p.resposta==="ESPERA" || p.resposta==="CONFIRMADO" ? "hidden" : ""}
          onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'CONFIRMADO', ${p.jogador_id})"
          style="background:#16a34a;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
        >${vagasJogo.lotado(jogo.vagas) && p.resposta!=="CONFIRMADO" ? "Entrar na fila" : "✅ Confirmar"}</button>

        <button
          onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'RECUSADO', ${p.jogador_id})"
          style="background:#dc2626;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
        >${p.resposta==="ESPERA" ? "Retirar da fila" : "❌ Recusar"}</button>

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
    <div class="${p===minhaPresenca ? 'minha-presenca' : ''}" style="padding:10px 0;border-bottom:1px solid #eee;">
      ${p===minhaPresenca ? '<strong class="titulo-minha-presenca">Minha presença</strong>' : ''}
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
                : p.resposta==="ESPERA" ? vagasJogo.posicao(p) : "🟡 Pendente"

          let botoesAdmin = ""

          if(jogo.status === "AGENDADO"){

            botoesAdmin = `
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">

                <button ${p.resposta==="ESPERA" || p.resposta==="CONFIRMADO" ? "hidden" : ""}
                  onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'CONFIRMADO', null, ${p.convidado_id})"
                  style="background:#16a34a;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
                >${vagasJogo.lotado(jogo.vagas) && p.resposta!=="CONFIRMADO" ? "Entrar na fila" : "✅ Confirmar"}</button>

                <button
                  onclick="event.stopPropagation(); responderPresenca(${jogoId}, 'RECUSADO', null, ${p.convidado_id})"
                  style="background:#dc2626;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
                >${p.resposta==="ESPERA" ? "Retirar da fila" : "❌ Recusar"}</button>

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

    vagasJogo.fila(detalhe,jogo,presencasJogo)
    detalhe.querySelector("[data-cancelar-jogo]").onclick = e => {
      e.stopPropagation()
      agendaJogos.cancelar(jogo)
    }
    detalhe.querySelector("[data-conferir-jogo]").onclick = e => {
      e.stopPropagation()
      if(jogo.competicao && !jogoJaAconteceu) return sumulas.abrir(jogo.competicao,jogoId,false)
      if(jogoJaAconteceu) fechamento.abrir(jogo,presencasJogo,composicao)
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


    if(!resultado || !resultado.ok){
      mostrarToast(
        resultado?.erro ||
        "Não foi possível adicionar o convidado.",
        "error"
      )
      return
    }

    mostrarToast(resultado.resposta==="ESPERA" ? "Convidado em "+vagasJogo.posicao(resultado)+"." : "Convidado confirmado.")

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

    const p=resultado.presenca
    const admin=jogadorId!=null || convidadoId!=null
    mostrarToast(admin && p.resposta==="ESPERA" ? "Participante em "+vagasJogo.posicao(p)+"." : vagasJogo.mensagem(p))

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
      err?.message || err?.erro || "Erro ao registrar resposta.",
      "error"
    )

  }
}

// ==================================================
// FINALIZAR JOGO
// ==================================================


const fechamento = (() => {
  let sessao = null
  const el = id => document.getElementById(id)
  const modal = () => el("modalFechamento")
  const atual = s => sessao === s && acessos.administrador() && Number(acessos.turmaId()) === s.turma
  const identificar = p => p.convidado_id == null
    ? Number(p.jogador_id) : {tipo:"CONVIDADO", id:Number(p.convidado_id)}

  function fechar(){
    sessao = null
    if(modal().open) modal().close()
    el("listaFechamento").replaceChildren()
    el("formFechamento").reset()
  }

  function atualizar(s){
    const totais = [0, 0, 0]
    let faltam = 0
    for(const item of s.lista){
      if(item.time === null) faltam++
      else totais[item.time]++
    }
    const info = s.rachao ? ["Time A · "+totais[1], "Time B · "+totais[2]] : ["Em campo · "+totais[1]]
    info.push("Ausentes · "+totais[0])
    if(faltam) info.push("Pendentes · "+faltam)
    el("resumoFechamento").textContent = info.map(t=>t.replaceAll(" ","\u00a0")).join("   ")
    el("pendentesFechamento").hidden = !faltam
    el("pendentesFechamento").firstElementChild.textContent = faltam === 1
      ? "1 pessoa sem definição" : faltam+" pessoas sem definição"
    el("erroFechamento").textContent = ""
    el("conferiFechamento").checked = false
  }

  function linha(s, p, time){
    const div = document.createElement("div")
    div.className = "linha-presenca"
    const nome = document.createElement("strong")
    nome.textContent = (p.numero_camisa != null ? "#"+p.numero_camisa+" · " : "") + p.nome
    const detalhe = document.createElement("small")
    const convite = {CONFIRMADO:"Confirmou", RECUSADO:"Recusou", ESPERA:"Ficou na fila"}[p.resposta] || "Sem resposta"
    detalhe.textContent = [p.convidado_id != null ? "Convidado" : p.posicao, convite].filter(Boolean).join(" · ")
    nome.append(detalhe)
    const grupo = document.createElement("div")
    grupo.setAttribute("role", "group")
    grupo.setAttribute("aria-label", "Participação de "+nome.textContent)
    const item = {p, time, grupo, marcar(n){
      item.time = n
      div.classList.toggle("indefinido", n === null)
      for(const b of grupo.children) b.setAttribute("aria-pressed", String(Number(b.value) === n))
    }}
    const opcoes = s.rachao ? [[1,"Time A"],[2,"Time B"],[0,"Ausente"]] : [[1,"Jogou"],[0,"Ausente"]]
    for(const [n, texto] of opcoes){
      const b = document.createElement("button")
      b.type = "button"
      b.value = n
      b.textContent = texto
      b.onclick = () => { if(!s.enviando){ item.marcar(n); atualizar(s) } }
      grupo.append(b)
    }
    item.marcar(time)
    div.append(nome,grupo)
    el("listaFechamento").append(div)
    return item
  }

  function abrir(jogo, presencas, divisao){
    const turma = Number(jogo.turma_id)
    if(sessao || !acessos.administrador() || turma !== Number(acessos.turmaId())) return
    const rachao = (jogo.tipo_jogo || "rachao") === "rachao"
    const s = sessao = {jogo, turma, rachao, enviando:false}
    const tipo = jogo.competicao ? jogo.competicao.nome+" · "+jogo.competicao.rodada : rachao ? "Rachão" : "Amistoso"
    el("contextoFechamento").textContent = tipo+" · "+formatarDataBR(jogo.data)
    el("nomePlacarA").textContent = rachao ? "Time A" : acessos.turmaNome() || "Nossa equipe"
    el("nomePlacarB").textContent = rachao ? "Time B" : jogo.adversario_nome || jogo.competicao?.adversario || "Adversário"
    el("regraPlacar").textContent = rachao ? "Opcional" : "Obrigatório"
    el("dicaFechamento").textContent = rachao
      ? "Confira a divisão sugerida e ajuste os times como jogaram. As respostas ao convite ficam salvas."
      : "Confira quem entrou em campo. As respostas ao convite ficam salvas."
    el("placarA").required = el("placarB").required = !rachao
    el("placarA").oninput = el("placarB").oninput = () => atualizar(s)
    const timeB = new Set(divisao?.timeB.map(p=>p.id))
    s.lista = presencas.map(p => linha(s,p,p.resposta === "CONFIRMADO" ? (timeB.has(p.id) ? 2 : 1)
      : ["RECUSADO","ESPERA"].includes(p.resposta) ? 0 : null))
    el("ausentarPendentes").onclick = () => {
      for(const item of s.lista) if(item.time === null) item.marcar(0)
      atualizar(s)
    }
    s.acao = jogo.competicao ? "Avançar para a súmula" : "Confirmar e finalizar"
    el("salvarFechamento").textContent = s.acao
    el("formFechamento").onsubmit = ev => { ev.preventDefault(); salvar(s) }
    el("cancelarFechamento").onclick = () => { if(!s.enviando) fechar() }
    modal().oncancel = ev => { ev.preventDefault(); if(!s.enviando) fechar() }
    el("rolagemFechamento").inert = false
    el("conferiFechamento").disabled = el("salvarFechamento").disabled = el("cancelarFechamento").disabled = false
    atualizar(s)
    modal().showModal()
    el("rolagemFechamento").scrollTop = 0
  }

  async function salvar(s){
    if(!atual(s) || s.enviando) return
    const avisar = (texto,campo) => {
      el("erroFechamento").textContent = texto
      campo?.focus()
    }
    const a = el("placarA"), b = el("placarB")
    let placar = null
    if(!s.rachao || a.value || b.value){
      const invalido = [a,b].find(c=>!/^[0-9]{1,2}$/.test(c.value))
      if(invalido) return avisar("Preencha os dois lados do placar com números de 0 a 99.", invalido)
      placar = {a:Number(a.value), b:Number(b.value)}
    }
    const pendente = s.lista.find(item=>item.time === null)
    if(pendente) return avisar("Indique se "+pendente.p.nome+" jogou ou ficou ausente.", pendente.grupo.firstElementChild)
    const equipe = n => s.lista.filter(item=>item.time === n).map(item=>identificar(item.p))
    const equipes = {1:equipe(1)}
    if(s.rachao) equipes[2] = equipe(2)
    if(Object.values(equipes).some(time=>!time.length)){
      return avisar(s.rachao ? "Inclua pelo menos um participante em cada time." : "Indique pelo menos um atleta que jogou.")
    }
    if(!el("conferiFechamento").checked) return avisar("Confirme a conferência antes de continuar.", el("conferiFechamento"))
    const corpo = {
      conferencia:s.lista.map(({p})=>({id:p.id,resposta:p.resposta})),
      presentesReais:Object.values(equipes).flat(), composicao:{equipes}, placar
    }
    if(s.jogo.competicao) return sumulas.abrir(s.jogo.competicao, s.jogo.id, true, corpo)
    const bloquear = valor => {
      s.enviando = el("rolagemFechamento").inert = valor
      el("conferiFechamento").disabled = el("salvarFechamento").disabled = el("cancelarFechamento").disabled = valor
      el("salvarFechamento").textContent = valor ? "Salvando…" : s.acao
    }
    bloquear(true)
    try {
      const resultado = await apiPut("/jogos/"+s.jogo.id+"/finalizar",corpo)
      if(!atual(s)) return
      if(!resultado?.ok) throw new Error(resultado?.erro || "Não foi possível finalizar o jogo.")
    } catch(err){
      if(atual(s)){ bloquear(false); avisar(err.message || err.erro || "Confira a conexão e tente novamente.") }
      return
    }
    fechar()
    mostrarToast("Jogo finalizado. Confira o resultado no histórico.")
    await carregarJogosAgendados()
    await carregarHistorico()
    if(turmaDoJogadorMensalista()) await verificarAvaliacoesPendentes()
  }
  return {abrir,fechar}
})()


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

function embaralharJogadores(lista, aleatorio = Math.random){

  const copia = [...lista]

  for(let i = copia.length - 1; i > 0; i--){

    const j = Math.floor(aleatorio() * (i + 1))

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

function criarDivisaoInicial(jogadores, aleatorio){

  const quantidadeA =
    Math.ceil(jogadores.length / 2)

  const quantidadeB =
    Math.floor(jogadores.length / 2)

  let timeA = []
  let timeB = []

  // Embaralha para não repetir sempre a mesma divisão
  const ordem =
    embaralharJogadores(jogadores, aleatorio)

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

function gerarComposicaoEquilibrada(jogadoresConfirmados, jogoId){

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


  // Mesmo jogo e mesmos participantes geram a mesma sugestão ao reabrir.
  jogadores.sort((a,b)=>a.id-b.id)
  let semente = Number(jogoId) >>> 0
  const aleatorio = jogoId ? () => {
    semente = (Math.imul(1664525, semente) + 1013904223) >>> 0
    return semente / 4294967296
  } : Math.random

  let melhor = null


  // Faz várias tentativas para encontrar
  // uma combinação ainda melhor.
  const quantidadeTentativas =
    Math.min(60, Math.max(20, jogadores.length * 2))


  for(let tentativa = 0;
      tentativa < quantidadeTentativas;
      tentativa++){

    const inicial =
      criarDivisaoInicial(jogadores, aleatorio)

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

  const jogos = await apiGet(`/jogos/${turmaId}`)
  if (turmaId !== Number(JSON.parse(localStorage.getItem("turmaSelecionada"))?.turma_id)) return
  historicoJogos = jogos
  .filter(jogo => jogo.status === "FINALIZADO")
    .map(jogo => ({
      ...jogo,
      presentes: nomesHistorico(jogo.presentes),
      faltaram: nomesHistorico(jogo.faltaram)
    }))

  mostrarHistorico(jogos.filter(jogo=>jogo.status==="CANCELADO"))
}

// Registros antigos podem ter listas em texto ou sem preenchimento.
function nomesHistorico(valor){
  if(typeof valor === "string"){
    try { valor = JSON.parse(valor) } catch { return [] }
  }
  return Array.isArray(valor) ? valor.filter(nome => typeof nome === "string") : []
}

function itemNomeHistorico(nome){
  const item = document.createElement("li")
  item.textContent = nome
  return item.outerHTML
}

function resultadoHistorico(jogo, tipo){
  const {placar_a:a, placar_b:b} = jogo
  if(!Number.isInteger(a) || !Number.isInteger(b)) return '<span class="resultado-jogo sem">Sem placar</span>'
  if(tipo === "rachao") return `<span class="resultado-jogo">Time A ${a} × ${b} Time B</span>`
  const [estilo,texto] = a > b ? ["vitoria","Vitória"] : a < b ? ["derrota","Derrota"] : ["empate","Empate"]
  return `<span class="resultado-jogo ${estilo}">${texto} · ${a} × ${b}</span>`
}

function mostrarHistorico(cancelados=[]){

  let lista = document.getElementById("historicoJogos")

  lista.innerHTML = ""

  // A lista de resultados continua exclusiva de partidas disputadas.
  const ordem=(a,b)=>new Date(b.data)-new Date(a.data) ||
    String(b.hora||"").localeCompare(String(a.hora||"")) || b.id-a.id
  historicoJogos.sort(ordem)
  let indice=0
  for(const jogo of [...historicoJogos,...cancelados].sort(ordem)){
    if(jogo.status==="CANCELADO"){
      lista.append(agendaJogos.cancelado(jogo))
      continue
    }
    const i=indice++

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

    lista.insertAdjacentHTML("beforeend",`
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
          ${jogo.competicao ? "Competição" : tipoJogo === "desafio" ? "Amistoso" : "Rachão"}
</span>

        ${resultadoHistorico(jogo, tipoJogo)}
          <span>
            📍 ${locaisJogo.textoHTML(jogo.local)}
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
                  .map(itemNomeHistorico)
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
                  .map(itemNomeHistorico)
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
    `)
  }
  clubes.atualizarConfrontos()
}


//RANKING//

// Ranking de presença. A tela recebe somente os totais autorizados da turma.
const rankingPresencaUI = (() => {
  const el = id => document.getElementById(id)
  const node = (tag,classe,texto) => {
    const n = document.createElement(tag)
    if (classe) n.className = "rp-"+classe
    if (texto!=null) n.textContent = texto
    return n
  }
  const quantidade = (n,um,varios) => n+" "+(n===1?um:varios)
  const pontos = n => quantidade(n,"presença","presenças")
  const taxa = a => a.total ? Math.round(a.presencas*100/a.total)+"%" : "—"
  const periodoTexto = chave => {
    if (chave==="geral") return "Geral"
    if (chave.length===4) return chave
    const [ano,mes] = chave.split("-")
    return ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto",
      "Setembro","Outubro","Novembro","Dezembro"][Number(mes)-1]+" de "+ano
  }

  function limpar() {
    el("cpPainelPresenca").hidden = true
    for (const id of ["rpEscolha","rpMinha","rpPodio","rankingPresenca"]) el(id).replaceChildren()
    el("rpMais").hidden = true
    el("rpMais").onclick = null
    el("rpCriterio").textContent = ""
    el("rpLista").hidden = true
    el("rpResumo").textContent = ""
  }

  function filtros(dados,trocar,foco) {
    const {periodo,atual,meses} = dados
    const tipo = periodo==="geral" ? "Geral" : periodo.length===4 ? "Ano" : "Mes"
    const ref = periodo==="geral" ? atual : periodo
    const opcoes = [...new Set([atual,...meses])].sort().reverse()
    const ano = ref.slice(0,4)
    const mes = ref.length===7 ? ref : opcoes.find(m=>m.startsWith(ano+"-")) || atual
    for (const [chave,valor] of Object.entries({Geral:"geral",Ano:ano,Mes:mes})) {
      const btn = el("rp"+chave)
      btn.setAttribute("aria-pressed",String(tipo===chave))
      btn.onclick = ()=>{ if (periodo!==valor) return trocar(valor,btn.id) }
    }
    const select = el("rpEscolha")
    select.hidden = tipo==="Geral"
    if (!select.hidden) {
      select.setAttribute("aria-label",tipo==="Mes"?"Escolher mês":"Escolher ano")
      const valores = new Set(opcoes.map(m=>tipo==="Mes"?m:m.slice(0,4)))
      for (const v of valores) {
        const item = node("option",null,periodoTexto(v))
        item.value = v
        select.append(item)
      }
      select.value = periodo
      select.onchange = ()=>trocar(select.value,select.id)
    }
    if (foco) el(foco).focus({preventScroll:true})
  }

  function recado(a,ordem) {
    if (!a.posicao) return "Sua primeira presença no período já coloca você no ranking."
    if (a.posicao===1) return ordem[1]?.posicao===1 ?
      "Você divide a liderança. Continue em campo!" : "Você está na liderança. Mantenha o ritmo!"
    const acima = ordem[a.posicao-2]
    const falta = acima.presencas-a.presencas
    return (falta===1?"Falta 1 presença":"Faltam "+pontos(falta))+" para empatar com o "+acima.posicao+"º lugar."
  }

  function minhaPosicao({atletas,semPosicao}) {
    const box = el("rpMinha")
    const a = atletas.find(x=>x.meu) || (semPosicao && {...semPosicao,presencas:0,sequencia:0})
    box.hidden = !a
    if (!a) return
    const principal = node("div","destaque")
    principal.append(node("span",null,"Minha posição"),node("strong",null,a.posicao?a.posicao+"º lugar":"Sem posição"),
      node("p",null,recado(a,atletas)))
    box.append(principal)
    for (const [rotulo,valor] of [["Jogos disputados",a.presencas+" de "+a.total],["Presença",taxa(a)],
      ["Sequência atual",quantidade(a.sequencia,"jogo","jogos")]]) {
      const info = node("div","metrica")
      info.append(node("strong",null,valor),node("span",null,rotulo))
      box.append(info)
    }
  }

  function podium(atletas) {
    const area = el("rpPodio")
    area.hidden = !atletas.length
    for (const a of atletas.slice(0,3)) {
      const card = node("li","lider")
      card.setAttribute("data-posicao",a.posicao)
      const avatar = node("span","avatar",a.nome.trim().split(/\s+/).slice(0,2).map(n=>n.charAt(0)).join("").toUpperCase())
      avatar.setAttribute("aria-hidden","true")
      if (a.foto_url) {
        const img = node("img")
        img.alt = ""
        img.referrerPolicy = "no-referrer"
        img.onerror = ()=>img.remove()
        img.src = a.foto_url
        avatar.append(img)
      }
      const pessoa = node("div","pessoa")
      pessoa.append(node("strong",null,a.nome+(a.meu?" (você)":"")),node("span",null,pontos(a.presencas)))
      card.append(avatar,pessoa,node("b","selo",a.posicao+"º"))
      area.append(card)
    }
  }

  function linha(a) {
    const item = node("li",a.meu?"eu":"item")
    const detalhe = node("details")
    const titulo = node("summary")
    titulo.append(node("span","pos",a.posicao+"º"),node("strong",null,a.nome+(a.meu?" (você)":"")),
      node("span","jogos",a.presencas+" de "+a.total),node("span","taxa",taxa(a)))
    const corpo = node("div","detalhe")
    corpo.append(node("strong",null,"Sequência atual de "+quantidade(a.sequencia,"jogo","jogos")))
    for (const m of [...a.meses].reverse()) {
      const faixa = node("div","mes")
      const barra = node("progress")
      barra.max = m.total
      barra.value = m.presencas
      barra.setAttribute("aria-label","Presença em "+periodoTexto(m.mes))
      faixa.append(node("span",null,periodoTexto(m.mes)),barra,node("span",null,m.presencas+" de "+m.total+" · "+taxa(m)))
      corpo.append(faixa)
    }
    detalhe.append(titulo,corpo)
    item.append(detalhe)
    return item
  }

  function mostrar(dados,trocar,foco) {
    const {atletas,jogos,periodo} = dados
    const lista = el("rankingPresenca")
    const mais = el("rpMais")
    const resumo = el("rpResumo")
    el("cpPainelPresenca").hidden = false
    filtros(dados,trocar,foco)
    resumo.textContent = periodoTexto(periodo)+" · "+(jogos ? quantidade(jogos,"jogo finalizado","jogos finalizados")+
      (atletas.length?" · "+quantidade(atletas.length,"atleta com presença","atletas com presença"):" · Nenhuma presença registrada.")
      :"Nenhum jogo finalizado neste período.")
    minhaPosicao(dados)
    podium(atletas)
    if (!atletas.length) return
    el("rpLista").hidden = false
    const empate = atletas.some((a,i)=>a.posicao!==i+1)
    el("rpCriterio").textContent = "Apenas jogos finalizados com presença ou falta registrada para cada atleta entram no cálculo."+
      (empate?" Empates dividem a posição. A ordem entre empatados é alfabética.":"")
    let expandido = false
    function renderizar() {
      lista.replaceChildren(...(expandido ? atletas : atletas.slice(0,8)).map(linha))
      mais.hidden = atletas.length<=8
      mais.setAttribute("aria-expanded",String(expandido))
      mais.textContent = expandido ? "Ocultar" : "Ver mais ("+(atletas.length-8)+")"
    }
    mais.onclick = ()=>{expandido=!expandido;renderizar()}
    renderizar()
  }
  return {limpar,mostrar}
})()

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
  await craquesUI.carregar("ranking")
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
    await Promise.all([agendaJogos.carregar(),locaisJogo.carregar()])
  }

  if(secao === "ranking"){
    await craquesUI.carregar("ranking")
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