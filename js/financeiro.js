let pagamentos = []
let despesas = []
let receitas = []

// As telas de cobrança usam a mesma competência e o mesmo histórico de isenção.
const cobrancas = (() => {
  const meses = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho",
    "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"]
  const hoje = () => new Date().toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"}).slice(0,7)
  const ano = () => Number(hoje().slice(0,4))
  const mesAtual = () => meses[Number(hoje().slice(-2))-1]
  const chave = (mes,a) => a+"-"+String(meses.indexOf(mes)+1).padStart(2,"0")
  const anoDe = p => Number(p.ano || String(p.data || "").slice(0,4))
  const inicio = j => String(j.data_cadastro || j.dataCadastro || "").slice(0,7)
  const isento = (j,ref) => j.mensalista_isento===true || ref<String(j.cobranca_desde || "").slice(0,7)
  const elegivel = (j,mes,a=ano()) => {
    const ref = chave(mes,a)
    return j.status==="ativo" && meses.includes(mes) && !!inicio(j) && ref>=inicio(j) && !isento(j,ref) && !feriasTurma.pausa(ref)
  }
  const pagos = (lista,mes,a=ano()) => new Set(lista.filter(p=>p.mes===mes && anoDe(p)===a).map(p=>Number(p.jogador_id)))

  function extrato(dados,a) {
    const linhas = []
    const lista = dados.pagamentos.filter(p=>anoDe(p)===a)
    let pendentes = 0
    for (const mes of meses) {
      const ref = chave(mes,a)
      const registros = lista.filter(p=>p.mes===mes)
      if (registros.length) {
        for (const p of registros) linhas.push({mes,situacao:"Pago",valor:Number(p.valor),data:p.data})
      } else if (inicio(dados) && ref>=inicio(dados) && ref<=dados.referencia) {
        if(dados.meses_sem_cobranca?.some(p=>p.referencia===ref)){
          linhas.push({mes,situacao:"Sem cobrança",valor:null})
          continue
        }
        const dispensa = isento(dados,ref)
        if (!dispensa) pendentes++
        linhas.push({mes,situacao:dispensa?"Isento":"Pendente",valor:dispensa?null:Number(dados.valor_mensalidade)||null})
      }
    }
    const total = lista.reduce((s,p)=>s+Math.round(Number(p.valor)*100),0)/100
    return {linhas:linhas.reverse(),total,pendentes}
  }
  return {meses,hoje,ano,mesAtual,chave,anoDe,inicio,isento,elegivel,pagos,extrato}
})()

// Calendário da turma selecionada. O jogador recebe o seu calendário no próprio extrato.
const feriasTurma = (() => {
  const el=id=>document.getElementById(id)
  let periodos=[], turma=null, edicao=null, versao=0, ocupado=false, vencimento=10
  const pausa=ref=>periodos.find(p=>p.referencia===ref)
  const nome=ref=>cobrancas.meses[Number(ref.slice(-2))-1]+" de "+ref.slice(0,4)
  const autorizado=()=>turma!=null && turma===acessos.turmaId() && acessos.administrador() && acessos.mensalista()

  function definirDia(dia){
    vencimento=Number(dia) || 10
    el("diaVencimento").value=vencimento
  }

  function sincronizar(info){
    periodos=Array.isArray(info?.meses_sem_cobranca) ? info.meses_sem_cobranca : []
    definirDia(info?.dia_vencimento)
  }

  function limpar(){
    versao++
    turma=edicao=null
    ocupado=false
    el("camposPausa").disabled=el("camposValorTurma").disabled=true
    el("estadoPausas").textContent=""
    el("listaPausas").replaceChildren()
    el("edicaoPausa").hidden=true
  }

  function abrir(info){
    sincronizar(info)
    turma=acessos.turmaId()
    el("camposPausa").disabled=el("camposValorTurma").disabled=false
    definirValorDaTurma(info.valor_mensalidade)
    cancelar()
    atualizar()
  }

  function atualizar(){
    invalidarAdimplencia()
    listarPagantes()
    mostrarInadimplentes()
    atualizarPainel()
    bloqueioMensalidade.prazo()
  }

  function preencher(p){
    edicao=p
    el("mesPausa").value=p?.referencia || cobrancas.hoje()
    el("motivoPausa").value=p?.motivo || "Férias"
    el("salvarPausa").textContent=p ? "Salvar alteração" : "Adicionar mês"
    el("edicaoPausa").hidden=!p
    el("previaEdicao").textContent=p ? "Editando "+nome(p.referencia)+". Se mudar o mês, a cobrança volta a valer no mês original." : ""
    el("estadoPausas").textContent=""
    listar()
    if(p) el("mesPausa").focus()
  }

  function cancelar(){preencher(null)}

  function botao(texto,acao,classe="bt-claro"){
    const b=document.createElement("button")
    b.type="button"
    b.className=classe
    b.textContent=texto
    b.addEventListener("click",acao)
    return b
  }

  function listar(remover=null){
    const lista=el("listaPausas")
    lista.replaceChildren()
    if(!periodos.length) {
      const vazio=document.createElement("p")
      vazio.textContent="Nenhum mês dispensado. A cobrança segue a programação normal."
      lista.append(vazio)
    }
    for(const p of periodos){
      const linha=document.createElement("div"), info=document.createElement("div")
      const titulo=document.createElement("strong"), detalhe=document.createElement("span")
      linha.className="mc-linha"
      titulo.textContent=nome(p.referencia)
      detalhe.textContent=p.motivo
      info.append(titulo,detalhe)
      linha.append(info)
      if(p===remover){
        detalhe.textContent="A cobrança voltará a valer e poderá bloquear jogadores com pendências."
        linha.append(botao("Cancelar",()=>listar()),botao("Reativar cobrança",()=>gravar(p.id,null),"mc-confirmar"))
      }else{
        linha.append(botao("Editar",()=>preencher(p)),botao("Excluir",()=>listar(p),"mc-remover"))
      }
      lista.append(linha)
    }
  }

  async function salvar(){
    if(!el("formPausa").reportValidity()) return
    const referencia=el("mesPausa").value, motivo=el("motivoPausa").value.trim()
    if(!motivo) return el("estadoPausas").textContent="Informe o motivo."
    if(periodos.some(p=>p.referencia===referencia && p.id!==edicao?.id))
      return el("estadoPausas").textContent="Este mês já está na lista. Use Editar para mudar o motivo."
    await gravar(edicao?.id,{referencia,motivo})
  }

  async function gravar(id,dados){
    if(ocupado || !autorizado()) return
    const v=versao, atual=()=>v===versao && autorizado()
    const url="/turmas/"+turma+"/meses-sem-cobranca"
    ocupado=el("camposPausa").disabled=true
    el("estadoPausas").textContent="Salvando…"
    try {
      const resposta=!dados ? await apiDelete(url+"/"+id)
        : id ? await apiPut(url+"/"+id,dados) : await apiPost(url,dados)
      if(!atual()) return
      if(!Array.isArray(resposta?.meses_sem_cobranca)) throw Error("Confira o calendário da turma.")
      periodos=resposta.meses_sem_cobranca
      cancelar()
      atualizar()
      mostrarToast(dados ? "Mês sem cobrança salvo." : "Cobrança reativada para o mês.")
    } catch(e){
      if(atual()) el("estadoPausas").textContent=e?.erro || e?.message || "Não foi possível salvar o período."
    } finally {
      if(atual()) ocupado=el("camposPausa").disabled=false
    }
  }
  return {limpar,sincronizar,abrir,pausa,salvar,cancelar,definirDia,dia:()=>vencimento}
})()

const bloqueioMensalidade = (() => {
  const el = id => document.getElementById(id)
  const permitido = () => acessos.administrador() && acessos.mensalista()
  let turma=null, versao=0, ocupado=false

  function prazo(){
    const campo=el("diasBloqueio"), n=campo.valueAsNumber
    const texto=el("exemploBloqueio")
    if(!campo.validity.valid || !Number.isInteger(n)) {
      texto.textContent="Informe um número inteiro entre 0 e 365."
      return
    }
    const hoje=cobrancas.hoje().split("-").map(Number)
    if(feriasTurma.pausa(cobrancas.hoje())){
      texto.textContent="Este mês não gera bloqueio. Pendências anteriores continuam valendo."
      return
    }
    const dia=Math.min(feriasTurma.dia(),new Date(Date.UTC(hoje[0],hoje[1],0)).getUTCDate())
    const data=new Date(Date.UTC(hoje[0],hoje[1]-1,dia+n))
    const corte=data.toLocaleDateString("pt-BR",{timeZone:"UTC"})
    texto.textContent="Para a mensalidade deste mês, o bloqueio começa em "+corte+" se o pagamento continuar em aberto. O prazo é contado em dias corridos."
  }

  function exibir(){
    const chave=el("ativarBloqueio")
    chave.disabled=el("salvarBloqueio").disabled=ocupado || !turma
    el("diasBloqueio").disabled=chave.disabled || !chave.checked
    el("prazoBloqueio").hidden=!chave.checked
    if(chave.checked) prazo()
  }

  function limpar(){
    versao++
    feriasTurma.limpar()
    turma=null
    ocupado=false
    el("ativarBloqueio").checked=false
    el("diasBloqueio").value="5"
    el("estadoBloqueio").textContent=""
    exibir()
  }

  async function carregar(){
    limpar()
    if(!permitido()) return
    const id=acessos.turmaId(), v=versao
    const atual=()=>v===versao && permitido() && acessos.turmaId()===id
    el("estadoBloqueio").textContent="Consultando regra…"
    try{
      const info=await apiGet("/turmas/"+id)
      if(!atual()) return
      if(Number(info?.id)!==Number(id) || info.tipo_gestao!=="mensalistas" ||
         (info.bloqueio_atraso_dias!==null && !Number.isInteger(info.bloqueio_atraso_dias))) throw Error()
      turma=id
      el("ativarBloqueio").checked=info.bloqueio_atraso_dias!==null
      el("diasBloqueio").value=info.bloqueio_atraso_dias ?? 5
    feriasTurma.abrir(info)
      el("estadoBloqueio").textContent=""
      exibir()
    } catch {
      if(atual()) el("estadoBloqueio").textContent="Não foi possível carregar a regra. Abra a aba novamente."
    }
  }

  async function salvar(){
    if(ocupado || !turma || turma!==acessos.turmaId() || !permitido()) return
    if(!el("regraAtraso").reportValidity()) return
    const dias=el("ativarBloqueio").checked ? el("diasBloqueio").valueAsNumber : null
    const v=versao, atual=()=>v===versao && permitido() && turma===acessos.turmaId()
    ocupado=true
    exibir()
    el("estadoBloqueio").textContent="Salvando…"
    try{
      const r=await apiPut("/turmas/"+turma+"/bloqueio-mensalidade",{dias})
      if(!atual()) return
      if(r?.bloqueio_atraso_dias!==dias) throw Error("Não foi possível confirmar a regra.")
      el("estadoBloqueio").textContent=""
      mostrarToast(dias===null ? "Bloqueio por atraso desativado." : "Regra de bloqueio salva.")
    } catch(e) {
      if(atual()) el("estadoBloqueio").textContent=e?.message || "Não foi possível salvar a regra."
    } finally {
      if(atual()){ocupado=false;exibir()}
    }
  }
  return {limpar,carregar,salvar,exibir,prazo}
})()

function anoPagamentoSelecionado(){
  return Number(document.getElementById("anoPagamento").value) || cobrancas.ano()
}

function listarAnosPagamento(){
  const campo=document.getElementById("anoPagamento")
  const atual=cobrancas.ano(), escolhido=anoPagamentoSelecionado()
  let primeiro=atual
  for(const j of jogadores){
    const a=Number(cobrancas.inicio(j).slice(0,4))
    if(a>=1000 && a<primeiro) primeiro=a
  }
  for(const p of pagamentos){
    const a=cobrancas.anoDe(p)
    if(a>=1000 && a<primeiro) primeiro=a
  }
  campo.replaceChildren()
  for(let a=atual;a>=primeiro;a--) campo.add(new Option(String(a),String(a)))
  campo.value=escolhido>=primeiro && escolhido<=atual ? String(escolhido) : String(atual)
}

let valorDaTurma = 0

function definirValorDaTurma(valor) {
  valorDaTurma = Number(valor)>0 ? Number(valor) : 0
  const campo = document.getElementById("valorMensalidade")
  campo.value = valorDaTurma || getMensalidade() || ""
  document.getElementById("orientacaoValor").textContent = valorDaTurma
    ? "O valor salvo vale para todos os dispositivos desta turma."
    : "Confira e salve o valor para liberar os lançamentos e mostrar a mensalidade aos jogadores."
  atualizarBotaoPagamento()
}

function listarPagantes() {
  const seletor = document.getElementById("jogadorPagamento")
  const mes = document.getElementById("mesPagamento").value
  const anterior = seletor.value
  seletor.replaceChildren()
  if (document.body.dataset.tipoGestao!=="mensalistas") return
  listarAnosPagamento()
  const ano = anoPagamentoSelecionado()
  const pausa=feriasTurma.pausa(cobrancas.chave(mes,ano))
  const aviso=document.getElementById("avisoPausaPagamento")
  aviso.hidden=!pausa
  aviso.textContent=pausa ? mes+" de "+ano+" sem cobrança. Motivo: "+pausa.motivo+". Os pagamentos anteriores foram mantidos." : ""
  const aptos = jogadores.filter(j=>cobrancas.elegivel(j,mes,ano))
  const placeholder = document.createElement("option")
  placeholder.value = ""
  placeholder.textContent = pausa ? "Mês sem cobrança" : aptos.length ? "Selecione o jogador" : "Nenhum jogador com cobrança neste mês"
  seletor.append(placeholder)
  for (const j of aptos) {
    const opcao = document.createElement("option")
    opcao.value = String(j.id)
    opcao.textContent = j.nome
    seletor.append(opcao)
  }
  if (aptos.some(j=>String(j.id)===anterior)) seletor.value = anterior
  seletor.disabled = !aptos.length
  atualizarBotaoPagamento()
}

function invalidarAdimplencia() {
  window.adimplenciaRelatorioPDF = null
  const painel = document.getElementById("resultadoRelatorioAdimplencia")
  painel.replaceChildren()
  painel.style.display = "none"
}

// Revisão de comprovantes pelo administrador da turma selecionada.
const confirmacoesMensais=(()=>{
  const el=id=>document.getElementById(id)
  const painel=el("centralRecibos"),fila=el("filaRecibos"),lista=el("listaRecibos")
  const janela=el("analisarRecibo"),foto=el("fotoAnalise"),estado=el("estadoRecibos")
  const erro=el("erroAnalise"),data=el("dataRecebida"),check=el("creditoConferido"),motivo=el("motivoRecibo")
  const aprovar=el("aprovarRecibo"),recusar=el("recusarRecibo")
  const mes=c=>cobrancas.meses[Number(c.referencia.slice(5))-1]+" de "+c.referencia.slice(0,4)
  const quando=new Intl.DateTimeFormat("pt-BR",{hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit",timeZone:"America/Sao_Paulo"})
  let sessao=null,aberto=null,url=null,versao=0
  const valida=s=>!!s && s===sessao && s.id===acessos.turmaId() && acessos.administrador() &&
    acessos.podeVer("financeiro") && acessos.mensalista() && s.token===localStorage.getItem("token") &&
    el("financeiro").classList.contains("ativa")
  function fechar(){
    aberto=null
    if(janela.open) janela.close()
    foto.removeAttribute("src")
    if(url) URL.revokeObjectURL(url)
    url=null
    el("dadosAnalise").textContent=erro.textContent=motivo.value=data.value=""
    check.checked=false
    el("opcoesAnalise").hidden=true
  }
  function alternar(revisar){
    el("abaRecibos").setAttribute("aria-pressed",String(revisar))
    el("abaLancamentos").setAttribute("aria-pressed",String(!revisar))
    fila.hidden=!revisar
    el("lancamentosMensais").hidden=revisar
  }
  function limpar(){
    sessao=null
    versao++
    fechar()
    lista.replaceChildren()
    el("totalRecibos").textContent=estado.textContent=""
    painel.hidden=true
    alternar(false)
  }
  function elemento(tipo,texto){
    const item=document.createElement(tipo)
    item.textContent=texto
    return item
  }
  function linha(s,c){
    const item=document.createElement("article"),pessoa=document.createElement("div")
    pessoa.append(elemento("strong",c.nome),elemento("small",mes(c)+" · Enviado em "+quando.format(new Date(c.enviado_em))))
    const botao=elemento("button","Conferir")
    botao.type="button"
    botao.setAttribute("aria-label","Conferir pagamento de "+c.nome+" de "+mes(c))
    botao.onclick=()=>analisar(s,c)
    item.append(pessoa,elemento("b",formatarMoeda(Number(c.valor))),botao)
    return item
  }
  async function carregar(){
    const s=sessao,v=++versao
    if(!valida(s)) return
    estado.textContent="Buscando comprovantes…"
    lista.replaceChildren()
    el("totalRecibos").textContent=""
    try{
      const itens=await apiGet(s.rota)
      if(!valida(s)||v!==versao) return
      lista.replaceChildren(...itens.map(c=>linha(s,c)))
      el("totalRecibos").textContent=String(itens.length)
      estado.textContent=itens.length?"":"Nenhum comprovante aguardando confirmação."
    }catch{
      if(valida(s)&&v===versao) estado.textContent="Não foi possível consultar os comprovantes. Clique em Atualizar."
    }
  }
  function iniciar(revisar=false){
    limpar()
    if(!acessos.mensalista() || !acessos.administrador() || !acessos.podeVer("financeiro")) return
    const id=acessos.turmaId()
    sessao={id,token:localStorage.getItem("token"),rota:"/turmas/"+id+"/confirmacoes"}
    painel.hidden=false
    alternar(revisar)
    return carregar()
  }
  function emAnalise(a){return !!a && a===aberto && valida(a.s) && janela.open}
  function botoes(){
    const ocupado=!!aberto?.gravando
    for(const campo of [recusar,check,data,motivo,el("irRecusa"),el("voltarAnalise"),el("sairAnalise")]) campo.disabled=ocupado
    aprovar.disabled=ocupado || !check.checked || !data.value || !data.validity.valid
  }
  function modo(recusa){
    el("painelRecusar").hidden=!recusa
    el("painelAprovar").hidden=recusa
    erro.textContent=""
    check.checked=false
    botoes()
    if(recusa) motivo.focus()
  }
  function zoom(ampliar){
    foto.classList.toggle("ampliada",ampliar)
    el("zoomRecibo").setAttribute("aria-pressed",String(ampliar))
    el("zoomRecibo").textContent=ampliar?"Ajustar à tela":"Ampliar imagem"
  }
  async function analisar(s,c){
    if(!valida(s)||janela.open) return
    fechar()
    const a=aberto={s,c,rota:s.rota+"/"+c.id}
    el("dadosAnalise").textContent=c.nome+" · "+mes(c)+" · "+formatarMoeda(Number(c.valor))
    el("andamentoAnalise").textContent="Carregando comprovante…"
    data.max=c.hoje
    data.value=c.dia
    zoom(false)
    modo(false)
    janela.showModal()
    janela.scrollTop=0
    try{
      const r=await fetch(API+a.rota+"/imagem",{headers:{Authorization:"Bearer "+s.token},cache:"no-store",signal:AbortSignal.timeout(20000)})
      if(!r.ok || !r.headers.get("content-type")?.startsWith("image/webp")) throw Error()
      const imagem=await r.blob()
      if(!emAnalise(a)) return
      foto.src=url=URL.createObjectURL(imagem)
      await foto.decode()
      if(!emAnalise(a)) return
      a.pronto=true
      el("andamentoAnalise").textContent=""
      el("opcoesAnalise").hidden=false
      foto.parentElement.scrollTop=foto.parentElement.scrollLeft=0
    }catch{
      if(!emAnalise(a)) return
      el("andamentoAnalise").textContent="Comprovante indisponível ou já analisado. Feche e atualize a lista."
    }
  }
  async function decidir(aprova){
    const a=aberto
    if(!emAnalise(a) || !a.pronto || a.gravando) return
    if(aprova && (aprovar.disabled || !check.checked || !data.reportValidity())) return
    if(!aprova && !motivo.value.trim()){erro.textContent="Informe o motivo da recusa.";motivo.focus();return}
    a.gravando=true
    botoes()
    erro.textContent=""
    try{
      const body=aprova ? {acao:"aprovar",conferido:true,data:data.value} : {acao:"recusar",motivo:motivo.value.trim()}
      await apiPost(a.rota+"/decisao",body)
    }catch(e){
      if(!emAnalise(a)) return
      erro.textContent=e?.erro || "Confira a lista antes de tentar novamente."
      a.gravando=false
      botoes()
      return
    }
    if(!emAnalise(a)) return
    fechar()
    mostrarToast(aprova?"Pagamento aprovado e registrado.":"Comprovante recusado. O motivo está disponível para o jogador.")
    clubes.atualizarCentral()
    await carregar()
    if(aprova && valida(a.s)){
      try{
        await carregarPagamentos()
      }catch{
        if(valida(a.s)) mostrarToast("Pagamento salvo. Atualize o Financeiro para consultar os totais.")
      }
    }
  }
  el("abaRecibos").onclick=()=>{alternar(true);carregar()}
  el("abaLancamentos").onclick=()=>alternar(false)
  el("relerRecibos").onclick=carregar
  el("sairAnalise").onclick=fechar
  el("zoomRecibo").onclick=()=>zoom(!foto.classList.contains("ampliada"))
  el("irRecusa").onclick=()=>modo(true)
  el("voltarAnalise").onclick=()=>modo(false)
  check.onchange=data.oninput=botoes
  aprovar.onclick=()=>decidir(true)
  recusar.onclick=()=>decidir(false)
  janela.oncancel=e=>{if(aberto?.gravando)e.preventDefault()}
  janela.onclose=()=>{if(!janela.open) fechar()}
  window.addEventListener("storage",()=>{if(sessao && !valida(sessao)) limpar()})
  return {iniciar,limpar}
})()

function configurarFinanceiro(modo,turma){
  confirmacoesMensais.limpar()
  const equipe = modo === "equipe_amadora"
  const campo = id => document.getElementById(id)

  campo("anoPagamento").replaceChildren()
  bloqueioMensalidade.limpar()
  feriasTurma.sincronizar(modo==="mensalistas" ? turma : null)
  campo("avisoPausaPagamento").hidden=true
  if(!modo){
    // Evita reaproveitar lançamentos da sessão anterior.
    valorDaTurma = 0
    campo("valorMensalidade").value = ""
    campo("orientacaoValor").textContent = ""
    campo("mensalistaIsento").checked = false
    campo("jogadorPagamento").replaceChildren()
    pagamentos = []
    receitas = []
    despesas = []
    campo("financeiro").classList.remove("ativa")
    campo("financeiro").style.display = "none"
    for(const id of ["listaReceitas", "listaDespesas", "listaPagamentos", "listaPagamentosMobile", "listaInadimplentes"]){
      campo(id).textContent = ""
    }
    for(const id of ["descricaoReceita", "valorReceita", "descricaoDespesa", "valorDespesa"]){
      campo(id).value = ""
    }
    return
  }

  if (modo==="mensalistas") {
    definirValorDaTurma(turma.valor_mensalidade)
    campo("mesReferenciaAdimplencia").value = cobrancas.mesAtual()
    listarPagantes()
  }
  campo("tituloEntradas").textContent = equipe ? "Controle de entradas" : "Outras Entradas"
  campo("tituloSaidas").textContent = equipe ? "Controle de saídas" : "💸 Controle de Despesas"
  campo("descricaoReceita").placeholder = equipe ? "Descrição da entrada" : "Descrição"
  campo("descricaoDespesa").placeholder = equipe ? "Descrição da saída" : "Descrição da despesa"
  campo("btnEntrada").textContent = equipe ? "Registrar entrada" : "Adicionar Entrada"
  campo("btnSaida").textContent = equipe ? "Registrar saída" : "Registrar Despesa"
  campo("tituloListaEntradas").textContent = "▶ Lista de entradas"
  campo("tituloListaSaidas").textContent = equipe ? "▶ Lista de saídas" : "▶ Lista de Despesas"
  campo("listaReceitas").style.display = equipe ? "none" : ""
  campo("grupoDespesas").style.display = "none"
}

function turmaFinanceiraAtual(turmaId){
  const turma = JSON.parse(localStorage.getItem("turmaSelecionada"))
  return Number(turma?.turma_id) === turmaId
}

function normalizarMes(mes){
  return mes
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
}

//PAGAMENTOS//


async function registrarPagamento(){
  if(document.body.dataset.tipoGestao !== "mensalistas") return

  console.log("Clicou em registrar pagamento")

  let jogadorId = Number(
    document.getElementById("jogadorPagamento").value
  )

  if (!jogadorId || isNaN(jogadorId)) {
    mostrarToast("Erro ao selecionar jogador")
    return
  }

  let jogador = jogadores.find(j => j.id == jogadorId)

  if (!jogador) {
    mostrarToast("Jogador não encontrado")
    return
  }

  let mes = document.getElementById("mesPagamento").value
  const ano=anoPagamentoSelecionado()

  if (!cobrancas.elegivel(jogador,mes,ano)) return mostrarToast("Este jogador não tem cobrança neste mês.")
  if (!valorDaTurma) return mostrarToast("Confira a mensalidade em Configurações.")
  const pagamentoExistente = cobrancas.pagos(pagamentos,mes,ano).has(jogadorId)

  if (pagamentoExistente) {
    mostrarToast("Esse jogador já pagou esse mês!")
    return
  }

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if (!turmaSelecionada) {
    mostrarToast("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  let pagamento = {
    jogador_id: jogador.id,
    mes: mes,
    ano_referencia: ano,
    valor: valorDaTurma,
    turma_id: turmaId
  }

  try {

    // Salva no backend
    await apiPost("/pagamentos", pagamento)

    // Confirma somente após sucesso do servidor
    mostrarToast("✅ Pagamento registrado com sucesso!")

    // Atualiza os dados da tela
    await carregarPagamentos()
    renderizarPainelCompleto()

  } catch (erro) {

    console.error("Erro ao registrar pagamento:", erro)

    mostrarToast(
      erro.erro || erro.message || "Erro ao registrar pagamento"
    )

  }
}


function selecionarMesAtual() {
  const seletor = document.getElementById("mesPagamento");
  if (!seletor) return;

  seletor.value = cobrancas.mesAtual()
  document.getElementById("anoPagamento").value=String(cobrancas.ano())
}

async function carregarPagamentos(){
  // Durante a inicialização, o modo só é ativado depois da primeira carga.
  if(document.body.dataset.tipoGestao === "equipe_amadora") return

    selecionarMesAtual();

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  const dados = await apiGet(`/pagamentos/${turmaId}`)
  if(!turmaFinanceiraAtual(turmaId)) return
  pagamentos = dados

  invalidarAdimplencia()
  listarPagantes()

  renderPagamentos()
  renderizarPainelCompleto()
}

function mostrarPagamentos(){

  let lista = document.getElementById("listaPagamentos")
  if(!lista) return

  lista.innerHTML = ""

  let pagamentosPorMes = {}
  const ano = anoPagamentoSelecionado()

  // 🔹 Agrupar por mês
  for(let i=0;i<pagamentos.length;i++){
    if (cobrancas.anoDe(pagamentos[i])!==ano) continue
    let mes = pagamentos[i].mes

    if(!pagamentosPorMes[mes]){
      pagamentosPorMes[mes] = []
    }

    pagamentosPorMes[mes].push(pagamentos[i])
  }

  const ordemMeses = [
    "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
    "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
  ]

  const mesAtual = cobrancas.mesAtual()

ordemMeses
  .filter(mes => mes === mesAtual)
  .forEach(mes => {

    //if(!pagamentosPorMes[mes]) return
    let chave = Object.keys(pagamentosPorMes).find(m => 
  m.toLowerCase() === mes.toLowerCase()
)

if(!chave) return

    // LINHA DE TÍTULO (CLICÁVEL)
    // Linha de título do mês
    let titulo = document.createElement("tr")
    titulo.classList.add("titulo-mes-" + mes)

    titulo.innerHTML = `
      <td colspan="5"
        style="cursor:pointer;font-weight:bold;background:#eee;text-align:left;padding-left:20px"
        onclick="toggleMes('${mes}', this)">
        ▶ ${mes} de ${ano}
      </td>
    `

    lista.appendChild(titulo)

    // Cabeçalho das colunas dentro do mês
    let cabecalhoMes = document.createElement("tr")
    cabecalhoMes.classList.add("mes-" + mes)
    cabecalhoMes.style.display = "none"
    cabecalhoMes.style.background = "#f8fafc"

    cabecalhoMes.innerHTML = `
      <th>Nome</th>
      <th>Mês</th>
      <th>Valor</th>
      <th>Data</th>
      <th>Ações</th>
    `

    lista.appendChild(cabecalhoMes)


    // 🔹 Ordena jogadores
    pagamentosPorMes[chave].sort((a,b) =>
      (a.jogador_nome || a.jogador || "").localeCompare(b.jogador_nome || b.jogador || "")
    )

    // 🔹 Linhas dos pagamentos
    //pagamentosPorMes[mes].forEach(p => {
      pagamentosPorMes[chave].forEach(p => {

      let tr = document.createElement("tr")

      tr.classList.add("mes-" + mes)
      //tr.style.display = "none"
      tr.style.display = "none"

      tr.innerHTML = `
        <td>${p.jogador_nome || p.jogador}</td>
        <td>${p.mes}</td>
        <td>${formatarMoeda(Number(p.valor))}</td>
        <td>${formatarDataBR(p.data)}</td>
        <td>
          <button onclick="removerPagamento(${p.id})">🗑️</button>
        </td>
      `

      lista.appendChild(tr)
     
    })
    
  })
  //mostrarPagamentos()
  calcularTotalMes()
}

async function removerPagamento(id){
  if(document.body.dataset.tipoGestao !== "mensalistas") return

  let confirmar = confirm("Deseja remover esse pagamento?")

  if(!confirmar){
    mostrarToast("Operação cancelada")
    return
  }

  await apiDelete("/pagamentos/" + id)

  mostrarToast("Pagamento removido com sucesso")

  // 🔥 FORÇA atualização real
  await carregarPagamentos()

  // 🔥 GARANTE render correto
  mostrarPagamentos()
}

function calcularTotalMes(){

  let totais = {}

  for(let i=0;i<pagamentos.length;i++){

    let mes = pagamentos[i].mes

    if(!totais[mes]){
      totais[mes] = 0
    }

    totais[mes] += Number(pagamentos[i].valor || 0)
  }

  // 🔥 NÃO MOSTRA MAIS NA TELA
  return totais
}

// Lançamento e controle de despesas//

async function registrarDespesa(){

  let descricao = document.getElementById("descricaoDespesa").value
  let valor = document.getElementById("valorDespesa").value

  if(descricao === "" || valor === ""){
    mostrarToast("Informe a descrição e o valor da despesa")
    return
  }

  let data = new Date().toISOString()

  let turmaSelecionada = JSON.parse(
  localStorage.getItem("turmaSelecionada")
)

if(!turmaSelecionada){
  mostrarToast("Nenhuma turma selecionada")
  return
}

let turmaId = Number(turmaSelecionada.turma_id)

  let despesa = {
    descricao,
    valor: parseFloat(valor),
    data,
    turma_id: turmaId
  }

  await apiPost("/despesas", despesa)

  // 🔥 ATUALIZA DADOS
  await carregarDespesas()

  renderizarPainelCompleto()

  // limpar campos
  document.getElementById("descricaoDespesa").value = ""
  document.getElementById("valorDespesa").value = ""
}

async function carregarDespesas(){

  let turmaSelecionada = JSON.parse(
    localStorage.getItem("turmaSelecionada")
  )

  if(!turmaSelecionada){
    console.warn("Nenhuma turma selecionada")
    return
  }

  let turmaId = Number(turmaSelecionada.turma_id)

  const dados = await apiGet(`/despesas/${turmaId}`)
  if(!turmaFinanceiraAtual(turmaId)) return
  despesas = dados

  console.log("Despesas carregadas:", despesas)

  mostrarDespesas()
  renderizarPainelCompleto()
}

function mostrarDespesas(){

  let lista = document.getElementById("listaDespesas")

  if(!lista) return

lista.innerHTML = ""
  if(!despesas.length && document.body.dataset.tipoGestao === "equipe_amadora"){
    lista.innerHTML = '<tr><td colspan="4">Nenhuma saída registrada.</td></tr>'
    return
  }

let despesasPorMes = {}

for(let i=0;i<despesas.length;i++){
  
  console.log("DESPESA:", despesas[i])

  let data = despesas[i].data

if(!data){
  console.warn("Despesa sem data:", despesas[i])
  continue
}

let mesNumero

if(data.includes("/")){
  let partes = data.split("/")
  mesNumero = Number(partes[1])
}else{
  let dataObj = new Date(data)
  mesNumero = dataObj.getMonth() + 1
}

  const nomesMeses = [
    "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
    "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
  ]

  let mes = nomesMeses[mesNumero - 1]

  if(!despesasPorMes[mes]){
    despesasPorMes[mes] = []
  }

  despesasPorMes[mes].push(despesas[i])
}

const ordemMeses = [
  "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
]

ordemMeses.forEach(mes => {

  if(!despesasPorMes[mes]) return

  let grupoId = "desp_" + mes

  let titulo = document.createElement("tr")

  titulo.innerHTML =
  `<td colspan="4" style="cursor:pointer;font-weight:bold;background:#eee;text-align:left;padding-left:20px"
  onclick="toggleMesDespesa('${grupoId}')">▶ ${mes}</td>`

  lista.appendChild(titulo)

  despesasPorMes[mes].forEach(d => {

    let tr = document.createElement("tr")
    tr.classList.add(grupoId)
    //tr.style.display = "none"
    

    tr.innerHTML = `
      <td>${d.descricao}</td>
      <td>${formatarMoeda(Number(d.valor))}</td>
      <td>${formatarDataBR(d.data)}</td>
      <td>
        <button onclick="removerDespesa(${d.id})">🗑️</button>
      </td>
    `

    lista.appendChild(tr)

  })

})

}

async function removerDespesa(id){

  console.log("REMOVENDO DESPESA:", id)

  let confirmar = confirm("Deseja excluir essa despesa?")

  if(!confirmar){
    mostrarToast("Operação cancelada")
    return
  }

  await apiDelete(`/despesas/${id}`)

  mostrarToast("Despesa removida com sucesso")

  await carregarDespesas()
}

function mostrarReceitaPorMes(){

  let mapa = {}

  for(let p of pagamentos){
    let d = p.data ? new Date(p.data) : null

if(!d || isNaN(d)){
  console.warn("Pagamento com data inválida:", p)
  continue
}

// 🔥 CORREÇÃO DO FUSO HORÁRIO
let data = new Date(
  d.getUTCFullYear(),
  d.getUTCMonth(),
  d.getUTCDate()
)

    let chave = `${data.getFullYear()}-${data.getMonth()}`

    let label = data.toLocaleString("pt-BR", {
      month: "long",
      year: "numeric"
    })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, total: 0, data }
    }

    mapa[chave].total += Number(p.valor || 0)
  }

  for(let r of receitas){
    let d = new Date(r.data)

let data = new Date(
  d.getUTCFullYear(),
  d.getUTCMonth(),
  d.getUTCDate()
)

    let chave = `${data.getFullYear()}-${data.getMonth()}`

    let label = data.toLocaleString("pt-BR", {
      month: "long",
      year: "numeric"
    })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, total: 0, data }
    }

    mapa[chave].total += Number(r.valor || 0)
  }

  let lista = Object.values(mapa).sort((a,b) => a.data - b.data)

  let div = document.getElementById("receitaPorMes")
  if(!div) return

  div.innerHTML = ""

  let limite = 3
  let expandido = false

  function render(){

    div.innerHTML = ""

    let dados = expandido ? lista : lista.slice(-limite)

    dados.forEach(item => {
      div.innerHTML += `
        <div class="linha-mes">
          <span>${item.label}</span>
          <strong>${formatarMoeda(item.total)}</strong>
        </div>
      `
    })

    if(lista.length > limite){
      div.innerHTML += `
        <button onclick="toggleReceitaMes()" class="btn-expandir">
          ${expandido ? "Ver menos" : "Ver mais"}
        </button>
      `
    }
  }

  window.toggleReceitaMes = function(){
    expandido = !expandido
    render()
  }

  render()
}

function atualizarBotaoPagamento(){
  const botao = document.getElementById("btnPagamento")
  botao.disabled = !valorDaTurma || document.getElementById("jogadorPagamento").disabled
  botao.textContent = valorDaTurma ? "Registrar pagamento ("+formatarMoeda(valorDaTurma)+")" : "Mensalidade sem valor definido"
  document.getElementById("configurarValorAviso").hidden = !!valorDaTurma
}

async function salvarMensalidade(){
  if (document.body.dataset.tipoGestao!=="mensalistas" || !acessos.administrador()) return
  const campo = document.getElementById("valorMensalidade")
  const valor = Number(campo.value)
  if (!(valor>0) || !campo.checkValidity()) return mostrarToast("Informe um valor positivo com até duas casas decimais.")
  const dia=document.getElementById("diaVencimento").valueAsNumber
  if(!Number.isInteger(dia) || dia<1 || dia>31) return mostrarToast("Informe um dia entre 1 e 31.")
  const turma = Number(acessos.turmaId())
  try {
    const salvo = await apiPut("/turmas/"+turma+"/mensalidade",{valor,dia_vencimento:dia})
    if (!turmaFinanceiraAtual(turma) || !acessos.administrador()) return
    definirValorDaTurma(salvo.valor_mensalidade)
    feriasTurma.definirDia(salvo.dia_vencimento)
    bloqueioMensalidade.prazo()
    setMensalidade(valorDaTurma)
    mostrarToast("Mensalidade salva para a turma.")
  } catch (e) {
    mostrarToast(e.erro || e.message || "Não foi possível salvar a mensalidade.")
  }
}

function formatarDataBR(dataISO){

  if(!dataISO) return ""

  let partes = dataISO.split("T")[0].split("-")

  return `${partes[2]}/${partes[1]}/${partes[0]}`
}

async function registrarReceita(){

  let descricao = document.getElementById("descricaoReceita").value
  let valor = Number(document.getElementById("valorReceita").value)

  if(!descricao || !valor){
    mostrarToast("Preencha descrição e valor", "error")
    return
  }

  let turmaSelecionada = JSON.parse(
  localStorage.getItem("turmaSelecionada")
)

if(!turmaSelecionada){
  mostrarToast("Nenhuma turma selecionada", "error")
  return
}

let turmaId = Number(turmaSelecionada.turma_id)

await apiPost("/receitas", {
  descricao,
  valor,
  turma_id: turmaId
})

  mostrarToast("Entrada registrada!")

  document.getElementById("descricaoReceita").value = ""
  document.getElementById("valorReceita").value = ""

  await carregarReceitas()
}

async function carregarReceitas(){

  let turmaSelecionada = JSON.parse(
  localStorage.getItem("turmaSelecionada")
)

if(!turmaSelecionada){
  console.warn("Nenhuma turma selecionada")
  return
}

let turmaId = Number(turmaSelecionada.turma_id)

  const dados = await apiGet(`/receitas/${turmaId}`)
  if(!turmaFinanceiraAtual(turmaId)) return
  receitas = dados

  let lista = document.getElementById("listaReceitas")
  lista.innerHTML = ""
  if(!receitas.length && document.body.dataset.tipoGestao === "equipe_amadora"){
    lista.textContent = "Nenhuma entrada registrada."
    return
  }

  const meses = [
    "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
    "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
  ]

  const mapaMes = {}

  receitas.forEach(r => {

    let d = new Date(r.data)

let data = new Date(
  d.getUTCFullYear(),
  d.getUTCMonth(),
  d.getUTCDate()
)

    let mes = data.toLocaleString("pt-BR",{month:"long"})
    mes = mes.charAt(0).toUpperCase()+mes.slice(1)

    if(!mapaMes[mes]) mapaMes[mes] = []

    mapaMes[mes].push(r)
  })

  meses.forEach(mes => {

    if(!mapaMes[mes]) return

    lista.innerHTML += `
      <div style="margin-top:15px">

        <div style="font-weight:bold;cursor:pointer"
             onclick="toggleMesReceita('${mes}')">
          ▶ ${mes}
        </div>

        <table style="width:100%;border-collapse:collapse;display:none"
               id="receita_${mes}">

          <thead>
            <tr style="background:#1e293b;color:white">
              <th style="padding:8px;text-align:left">Descrição</th>
              <th style="padding:8px">Valor</th>
              <th style="padding:8px">Data</th>
              <th style="padding:8px">Ações</th>
            </tr>
          </thead>

          <tbody>
            ${mapaMes[mes].map(r => `
              <tr>
                <td style="padding:8px">${r.descricao}</td>
                <td style="padding:8px">${formatarMoeda(r.valor)}</td>
                <td style="padding:8px">${formatarDataBR(r.data)}</td>
                <td style="padding:8px">
                  <button onclick="excluirReceita(${r.id})"
                    style="background:#ef4444;border:none;color:white;padding:6px 10px;border-radius:6px">
                    🗑️
                  </button>
                </td>
              </tr>
            `).join("")}
          </tbody>

        </table>

      </div>
    `
  })

  renderizarPainelCompleto()
}

function mostrarDespesasPorMes(){

  let container = document.getElementById("despesasPorMes")
  if(!container) return

  let mapa = {}

  for(let d of despesas){

    let data = new Date(d.data)

    let chave = `${data.getFullYear()}-${data.getMonth()}`

    let label = data.toLocaleString("pt-BR", {
      month: "long",
      year: "numeric"
    })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, total: 0, data }
    }

    mapa[chave].total += Number(d.valor)
  }

  let lista = Object.values(mapa).sort((a,b) => a.data - b.data)

  let limite = 3
  let expandido = false

  function render(){

    container.innerHTML = ""

    let dados = expandido ? lista : lista.slice(-limite)

    dados.forEach(item => {
      container.innerHTML += `
        <div class="linha-mes">
          <span>${item.label}</span>
          <strong>${formatarMoeda(item.total)}</strong>
        </div>
      `
    })

    if(lista.length > limite){
      container.innerHTML += `
        <button onclick="toggleDespesasMes()" class="btn-expandir">
          ${expandido ? "Ver menos" : "Ver mais"}
        </button>
      `
    }
  }

  window.toggleDespesasMes = function(){
    expandido = !expandido
    render()
  }

  render()
}

function mostrarResultadoFinanceiroPorMes(){

  let container = document.getElementById("resultadoFinanceiroPorMes")
  if(!container) return

  let mapa = {}

  // 🔵 RECEITAS (pagamentos + receitas extras)
  for(let p of pagamentos){

    let d = new Date(p.data)
    let data = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())

    let chave = `${data.getFullYear()}-${data.getMonth()}`
    let label = data.toLocaleString("pt-BR", { month: "long", year: "numeric" })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, receita: 0, despesa: 0, data }
    }

    mapa[chave].receita += Number(p.valor || 0)
  }

  for(let r of receitas){

    let d = new Date(r.data)
    let data = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())

    let chave = `${data.getFullYear()}-${data.getMonth()}`
    let label = data.toLocaleString("pt-BR", { month: "long", year: "numeric" })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, receita: 0, despesa: 0, data }
    }

    mapa[chave].receita += Number(r.valor || 0)
  }

  // 🔴 DESPESAS
  for(let d of despesas){

    let dd = new Date(d.data)
    let data = new Date(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate())

    let chave = `${data.getFullYear()}-${data.getMonth()}`
    let label = data.toLocaleString("pt-BR", { month: "long", year: "numeric" })
    label = label.charAt(0).toUpperCase() + label.slice(1)

    if(!mapa[chave]){
      mapa[chave] = { label, receita: 0, despesa: 0, data }
    }

    mapa[chave].despesa += Number(d.valor || 0)
  }

  let lista = Object.values(mapa).sort((a,b) => a.data - b.data)

  let limite = 3
  let expandido = false

  function render(){

    container.innerHTML = ""

    let dados = expandido ? lista : lista.slice(-limite)

    dados.forEach(item => {

      let saldo = item.receita - item.despesa

      let cor = saldo >= 0 ? "green" : "red"

      container.innerHTML += `
        <div class="linha-mes">
          <span>${item.label}</span>
          <strong style="color:${cor}">
            ${saldo >= 0 ? "+" : ""}${formatarMoeda(saldo)}
          </strong>
        </div>
      `
    })

    if(lista.length > limite){
      container.innerHTML += `
        <button onclick="toggleResultadoFinanceiro()" class="btn-expandir">
          ${expandido ? "Ver menos" : "Ver mais"}
        </button>
      `
    }
  }

  window.toggleResultadoFinanceiro = function(){
    expandido = !expandido
    render()
  }

  render()
}

async function excluirReceita(id){

  let pode = await usuarioTemPermissao("financeiro", "excluir")

  if(!pode){
    mostrarToast("Sem permissão", "error")
    return
  }

  if(!confirm("Deseja excluir essa entrada?")) return

  await apiDelete(`/receitas/${id}`)

  mostrarToast("Entrada removida!")

  await carregarReceitas()
}

function mostrarPagamentosMobile(){

  let container = document.getElementById("listaPagamentosMobile")
  if(!container) return

  let grupos = {}

  const ano = anoPagamentoSelecionado()
  pagamentos.forEach(p => {
    if (cobrancas.anoDe(p)!==ano) return
    let mes = p.mes || p.mes_pagamento || extrairMes(p.data)

if(!grupos[mes]){
  grupos[mes] = []
}

grupos[mes].push(p)
  })

container.innerHTML = Object.keys(grupos).map(mes => {

  let chave = normalizarMes(mes)

  return `

    <!-- 🔹 MÊS -->
    <div class="mes-card" onclick="toggleMesMobile('${chave}')">
  ▶ ${mes} de ${ano}
    </div>

    <div id="grupo_${chave}" style="display:none">

      ${grupos[mes].map(p => `

        <!-- 🔸 JOGADOR -->
        <div class="card-pagamento" onclick="togglePagamento(${p.id})">
          👤 ${p.jogador_nome || p.jogador || "Sem nome"}
        </div>

        <!-- 🔸 DETALHE -->
        <div id="detalhe_pag_${p.id}" class="detalhe-pagamento" style="display:none">
          💰 ${formatarMoeda(p.valor)} <br>
          📆 ${formatarDataBR(p.data)} <br><br>

          <button onclick="removerPagamento(${p.id})">🗑️</button>
        </div>

      `).join("")}

    </div>

  `
}).join("")
}
function renderPagamentos(){

  let mobile = window.matchMedia("(max-width: 768px)").matches

  if(mobile){
    document.getElementById("tabelaPagamentos").style.display = "none"
    document.getElementById("listaPagamentosMobile").style.display = "block"

    mostrarPagamentosMobile()

  } else {
    document.getElementById("tabelaPagamentos").style.display = "table"
    document.getElementById("listaPagamentosMobile").style.display = "none"

    mostrarPagamentos()
  }
}

function toggleMesMobile(mes){

  let el = document.getElementById("grupo_" + mes)

  if(!el){
    console.warn("Não encontrou:", mes)
    return
  }

  let aberto = el.style.display === "block"

  el.style.display = aberto ? "none" : "block"
}

function togglePagamento(id){

  let el = document.getElementById("detalhe_pag_" + id)
  if(!el) return

  let aberto = el.style.display === "block"

  el.style.display = aberto ? "none" : "block"
}

function toggleMesInad(id){

  let el = document.getElementById(id)

  if(!el){
    console.warn("Não encontrou:", id)
    return
  }

  let aberto = el.style.display === "block"

  el.style.display = aberto ? "none" : "block"
}

async function atualizarFinanceiro(){
  const modo = document.body.dataset.tipoGestao
  if(!modo) return

  const cargas = [carregarReceitas(), carregarDespesas()]
  if(modo === "mensalistas"){
    const id = Number(acessos.turmaId())
    cargas.push(carregarPagamentos(),carregarJogadores(),apiGet("/turmas/"+id).then(t=>{
      if (turmaFinanceiraAtual(id) && acessos.administrador()){
        feriasTurma.sincronizar(t)
        definirValorDaTurma(t.valor_mensalidade)
        listarPagantes()
        mostrarInadimplentes()
        atualizarPainel()
      }
    }))
  }
  await Promise.all(cargas)
}

function renderizarPainelCompleto(){
  if(document.body.dataset.tipoGestao !== "mensalistas") return

  mostrarReceitaPorMes()
  mostrarDespesasPorMes()
  mostrarResultadoFinanceiroPorMes()
  mostrarInadimplentes()
  atualizarPainel()
}

// ===== UTIL =====
function extrairMes(data){

  let d = new Date(data)

  let meses = [
    "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
    "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
  ]

  return meses[d.getMonth()]
}


function gerarRelatorioReceitas() {
  const resultado = document.getElementById("resultadoRelatorioReceitas");
  const dataInicial = document.getElementById("dataInicialReceitas").value;
  const dataFinal = document.getElementById("dataFinalReceitas").value;

  if (dataInicial && dataFinal && dataInicial > dataFinal) {
    mostrarToast("A data inicial não pode ser posterior à data final.");
    return;
  }

  const movimentos = [];

  function adicionarMovimento(item, origem, descricao) {
    if (!item.data) return;

    const data = String(item.data).slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return;
    if (dataInicial && data < dataInicial) return;
    if (dataFinal && data > dataFinal) return;

    movimentos.push({
      data,
      origem,
      descricao,
      valor: Number(item.valor) || 0
    });
  }

  pagamentos.forEach(p => {
    adicionarMovimento(
      p,
      "Mensalidade",
      p.jogador_nome || p.jogador || "Pagamento"
    );
  });

  receitas.forEach(r => {
    adicionarMovimento(
      r,
      "Outra receita",
      r.descricao || "Receita"
    );
  });

  movimentos.sort((a, b) => b.data.localeCompare(a.data));

  const total = movimentos.reduce((soma, item) => soma + item.valor, 0);

  resultado.style.display = "block";
  resultado.innerHTML = "";

  const resumo = document.createElement("div");
  resumo.className = "card";
  resumo.style.marginTop = "16px";
  resumo.style.padding = "16px";

  const titulo = document.createElement("h3");
  titulo.textContent = "Total de receitas no período";

  const valorTotal = document.createElement("strong");
  valorTotal.textContent = formatarMoeda(total);
  valorTotal.style.fontSize = "1.4rem";

  resumo.append(titulo, valorTotal);
  resultado.appendChild(resumo);

  if (movimentos.length === 0) {
    const mensagem = document.createElement("p");
    mensagem.textContent = "Nenhuma receita encontrada no período selecionado.";
    resultado.appendChild(mensagem);
    return;
  }

  const tabela = document.createElement("table");
  tabela.style.width = "100%";
  tabela.style.marginTop = "16px";

  const cabecalho = document.createElement("thead");
  cabecalho.innerHTML = `
    <tr>
      <th>Data</th>
      <th>Descrição</th>
      <th>Tipo</th>
      <th>Valor</th>
    </tr>
  `;

  const corpo = document.createElement("tbody");

  movimentos.forEach(item => {
    const linha = document.createElement("tr");

    const data = item.data.split("-");
    const dataFormatada = `${data[2]}/${data[1]}/${data[0]}`;

    [
      dataFormatada,
      item.descricao,
      item.origem,
      formatarMoeda(item.valor)
    ].forEach((texto, indice) => {
      const celula = document.createElement("td");
      celula.textContent = texto;

      if (indice === 3) {
        celula.style.whiteSpace = "nowrap";
      }

      linha.appendChild(celula);
    });

    corpo.appendChild(linha);
  });

  tabela.append(cabecalho, corpo);
  resultado.appendChild(tabela);
}


function gerarRelatorioDespesas() {
  const resultado = document.getElementById("resultadoRelatorioDespesas");
  const dataInicial = document.getElementById("dataInicialDespesasRelatorio").value;
  const dataFinal = document.getElementById("dataFinalDespesasRelatorio").value;

  if (dataInicial && dataFinal && dataInicial > dataFinal) {
    mostrarToast("A data inicial não pode ser posterior à data final.");
    return;
  }

  const movimentos = [];

  despesas.forEach(d => {
    if (!d.data) return;

    const dataOriginal = String(d.data);
    let data;

    if (/^\d{4}-\d{2}-\d{2}/.test(dataOriginal)) {
      data = dataOriginal.slice(0, 10);
    } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(dataOriginal)) {
      const [dia, mes, ano] = dataOriginal.split("/");
      data = `${ano}-${mes}-${dia}`;
    } else {
      return;
    }

    if (dataInicial && data < dataInicial) return;
    if (dataFinal && data > dataFinal) return;

    movimentos.push({
      data,
      descricao: d.descricao || "Despesa",
      valor: Number(d.valor) || 0
    });
  });

  movimentos.sort((a, b) => b.data.localeCompare(a.data));

  const total = movimentos.reduce(
    (soma, item) => soma + item.valor,
    0
  );

  resultado.style.display = "block";
  resultado.innerHTML = "";

  const resumo = document.createElement("div");
  resumo.className = "card";
  resumo.style.marginTop = "16px";
  resumo.style.padding = "16px";

  const titulo = document.createElement("h3");
  titulo.textContent = "Total de despesas no período";

  const valorTotal = document.createElement("strong");
  valorTotal.textContent = formatarMoeda(total);
  valorTotal.style.fontSize = "1.4rem";

  resumo.append(titulo, valorTotal);
  resultado.appendChild(resumo);

  if (movimentos.length === 0) {
    const mensagem = document.createElement("p");
    mensagem.textContent = "Nenhuma despesa encontrada no período.";
    resultado.appendChild(mensagem);
    return;
  }

  const tabela = document.createElement("table");
  tabela.style.width = "100%";
  tabela.style.marginTop = "16px";

  const cabecalho = document.createElement("thead");
  cabecalho.innerHTML = `
    <tr>
      <th>Data</th>
      <th>Descrição</th>
      <th>Valor</th>
    </tr>
  `;

  const corpo = document.createElement("tbody");

  movimentos.forEach(item => {
    const linha = document.createElement("tr");
    const [ano, mes, dia] = item.data.split("-");
    const dataFormatada = `${dia}/${mes}/${ano}`;

    [dataFormatada, item.descricao, formatarMoeda(item.valor)]
      .forEach(texto => {
        const celula = document.createElement("td");
        celula.textContent = texto;
        linha.appendChild(celula);
      });

    corpo.appendChild(linha);
  });

  tabela.append(cabecalho, corpo);
  resultado.appendChild(tabela);
}

