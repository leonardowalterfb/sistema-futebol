function atualizarGraficoMensalidades(){

  const grafico = document.getElementById("graficoMensalidades")

  if(!grafico) return

  const mesFormatado = cobrancas.mesAtual(), ano = cobrancas.ano()
  const jogadoresAtivos = jogadores.filter(j=>cobrancas.elegivel(j,mesFormatado,ano))
  const idsPagaram = cobrancas.pagos(pagamentos,mesFormatado,ano)

  const totalAtivos = jogadoresAtivos.length

  const totalPagaram = jogadoresAtivos.filter(
    jogador => idsPagaram.has(Number(jogador.id))
  ).length

  const totalNaoPagaram = totalAtivos - totalPagaram

  const percentualPago = totalAtivos > 0
    ? Math.round((totalPagaram / totalAtivos) * 100)
    : 0

  const percentualNaoPago = 100 - percentualPago

  document.getElementById("mensalidadePagaram").textContent =
    totalPagaram

  document.getElementById("mensalidadeNaoPagaram").textContent =
    totalNaoPagaram

  document.getElementById("mensalidadePercentual").textContent =
    `${percentualPago}%`

  document.getElementById("mensalidadeDescricao").textContent =
    `${mesFormatado} · ${totalAtivos} com cobrança`

  grafico.style.background = totalAtivos > 0
    ? `conic-gradient(
        #3478F6 0% ${percentualPago}%,
        #DC4545 ${percentualPago}% 100%
      )`
    : "#E5E7EB"
}


async function atualizarGraficoParticipacoes(valida) {
  const grafico = document.getElementById("graficoParticipacoes")

  if (!grafico) return

  try {
    const turma = JSON.parse(
      localStorage.getItem("turmaSelecionada")
    )

    if (!turma) return

    const descricaoAtual=document.getElementById("participacoesDescricao")
    if(descricaoAtual) descricaoAtual.textContent="Atualizando participações…"
    for(const id of ["participacoesMensalistas","participacoesConvidados","participacoesPercentual"]){
      const no=document.getElementById(id)
      if(no) no.textContent="—"
    }
    grafico.style.background="#E5E7EB"
    const dados = await apiGet(
      `/dashboard/${turma.turma_id}/participacoes`, {valida,recuperar:true,silencioso:true}
    )
    if(!valida()) return

    const totalMensalistas = Number(dados.totalMensalistas) || 0
const totalConvidados = Number(dados.totalConvidados) || 0
const totalParticipacoes = totalMensalistas + totalConvidados
const totalJogos = Number(dados.totalJogos) || 0

    const percentualMensalistas = totalParticipacoes > 0
      ? Math.round((totalMensalistas / totalParticipacoes) * 100)
      : 0

    const percentualConvidados = totalParticipacoes > 0
      ? 100 - percentualMensalistas
      : 0

    const mensalistas = document.getElementById(
      "participacoesMensalistas"
    )

    const convidados = document.getElementById(
      "participacoesConvidados"
    )

    const percentual = document.getElementById(
      "participacoesPercentual"
    )

    const descricao = document.getElementById(
      "participacoesDescricao"
    )

    if (mensalistas) mensalistas.textContent = totalMensalistas
    if (convidados) convidados.textContent = totalConvidados

    if (percentual) {
      percentual.textContent = `${percentualMensalistas}%`
    }

    
if (descricao) {
  descricao.textContent =
    `Últimos 30 dias · ${totalJogos} jogos · ${totalParticipacoes} participações`
}


    grafico.style.background = totalParticipacoes > 0
      ? `conic-gradient(
          #3478F6 0% ${percentualMensalistas}%,
          #DC4545 ${percentualMensalistas}% 100%
        )`
      : "#E5E7EB"

  } catch (erro) {
    if(valida()) document.getElementById("participacoesDescricao").textContent="Participações indisponíveis. Abra o Painel para tentar novamente."
  }
}

// O painel recebe um conjunto completo da mesma turma, sem montar as telas
// de Histórico, Jogos e Financeiro em segundo plano.
const painelAdmin=(()=>{
  const el=id=>document.getElementById(id)
  let versao=0,ultima=0,pendente=null
  const ativo=()=>acessos.administrador() && acessos.podeVer("painel") &&
    el("painel").classList.contains("ativa")

  async function consultar(id,tipo,valida){
    const mensal=tipo==="mensalistas"
    const ler=rota=>apiGet(rota,{recuperar:true,silencioso:true,valida})
    const [cadastro,elenco,jogos,pg=[],ent=[],sai=[]]=await Promise.all([
      ler("/turmas/"+id),
      ler("/jogadores/"+id+(mensal?"?visao=painel":"")),
      ler("/jogos/"+id),
      ...(mensal?[ler("/pagamentos/"+id),ler("/receitas/"+id),ler("/despesas/"+id)]:[])
    ])
    if(!cadastro || Number(cadastro.id)!==Number(id) || cadastro.tipo_gestao!==tipo ||
       ![elenco,jogos,pg,ent,sai].every(Array.isArray)) throw Error("Dados incompletos do painel")
    return {cadastro,elenco,jogos,pg,ent,sai}
  }

  function aplicar(dados){
    const {cadastro,elenco,jogos,pg,ent,sai}=dados
    jogadores=elenco
    historicoJogos=jogos.filter(j=>j.status==="FINALIZADO").map(j=>({
      ...j,presentes:nomesHistorico(j.presentes),faltaram:nomesHistorico(j.faltaram)
    }))
    jogosAgendados=jogos.filter(j=>j.status==="AGENDADO")
      .sort((a,b)=>(a.data+(a.hora||"")).localeCompare(b.data+(b.hora||"")))
    if(cadastro.tipo_gestao==="mensalistas"){
      pagamentos=pg
      receitas=ent
      despesas=sai
      invalidarAdimplencia()
      feriasTurma.sincronizar(cadastro)
      definirValorDaTurma(cadastro.valor_mensalidade,cadastro.valores_mensalidade)
    }
    atualizarSelectJogadores()
    el("nomeSistema").value=cadastro.nome || ""
    el("tituloSistema").textContent=cadastro.nome || ""
  }

  function estado(texto,falha=false){
    el("painel").toggleAttribute("data-aguardando",!!texto)
    el("estadoCargaPainel").hidden=!texto
    el("textoCargaPainel").textContent=texto
    el("repetirCargaPainel").hidden=!falha
  }
  function sair(){
    versao++
    pendente=null
    ultima=0
    estado("")
  }

  function atualizar(inicial=false){
    if(!ativo()) return
    if(pendente) return pendente
    const id=acessos.turmaId(),token=localStorage.getItem("token"),v=++versao
    const tipo=document.body.dataset.tipoGestao
    const valida=()=>v===versao && ativo() && id===acessos.turmaId() &&
      token===localStorage.getItem("token") && tipo===document.body.dataset.tipoGestao
    const tarefa=async()=>{
      if(!inicial) estado("Atualizando dados da turma…")
      try{
        if(!inicial){
          const dados=await consultar(id,tipo,valida)
          if(!valida()) return
          aplicar(dados)
        }
        if(!valida()) return
        atualizarPainel()
        limparAniversarios()
        renderizarAniversarios(el("listaAniversarios"),jogadores)
        estado("")
        clubes.painel()
        if(tipo==="mensalistas") void atualizarGraficoParticipacoes(valida)
        ultima=Date.now()
      }catch(erro){
        if(valida()){
          console.error("Falha na atualização do painel",erro?.message || erro?.erro)
          estado("Não foi possível atualizar o painel. Confira a conexão e tente novamente.",true)
        }
      }
    }
    pendente=tarefa().finally(()=>{if(v===versao) pendente=null})
    return pendente
  }
  function retomar(){
    if(!document.hidden && ativo() && Date.now()-ultima>=30000) void atualizar()
  }
  return {consultar,aplicar,atualizar,sair,retomar}
})()
