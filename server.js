const dns = require('dns')
dns.setDefaultResultOrder('ipv4first')

require("dotenv").config()

if (!process.env.DATABASE_URL) {
  console.error("❌ DATABASE_URL NÃO DEFINIDA")
} else {
  console.log("✅ DATABASE_URL carregada")
}

const express = require("express")
const cors = require("cors")
const bcrypt = require("bcrypt")
const jwt = require("jsonwebtoken")
const { createClient } = require("@supabase/supabase-js")
const app = express()
const sharp = require("sharp")
const crypto = require("crypto")

let supabase = null

if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
  supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false
      }
    }
  )
  console.log("✅ Cliente Supabase configurado")
} else {
  console.warn("⚠️ Supabase Storage não configurado")
}

const pool = require("./db")
pool.query("SELECT NOW()")
  .then(() => console.log("✅ Banco conectado"))
  .catch(err => console.error("❌ Erro ao conectar:", err))
app.use(cors())
app.use("/identidade", express.json({limit:"512kb"}))
// O limite maior vale só para a foto do próprio atleta, após autenticação.
app.put("/meu-painel/:turmaId/perfil", verificarToken, verificarAcessoTurma,
  express.json({limit:"7mb",inflate:false}), salvarMeuPerfil,
  (erro,req,res,next)=>{
    if (erro.status===413) return res.status(413).json({erro:"Use uma foto de até 5 MB."})
    if (erro.status===400 || erro.status===415) return res.status(erro.status).json({erro:"Os dados do perfil são inválidos."})
    next(erro)
  })

app.use(express.json())

function verificarToken(req, res, next){

  const authHeader = req.headers.authorization

  if(!authHeader){
    return res.status(401).json({ erro: "Token não enviado" })
  }

  const token = authHeader.split(" ")[1]

  if(!token){
    return res.status(401).json({ erro: "Token inválido" })
  }

  try {

    const decoded = jwt.verify(
  token,
  process.env.JWT_SECRET
)

    req.usuario = decoded
    return recuperacao.validarSessao(req,res,next)

  } catch (err){
    return res.status(401).json({ erro: "Token inválido" })
  }
}

// Recuperação de senha da conta. O perfil em cada turma permanece independente.
// Ativação no servidor: SYNGEST_RECUPERACAO=1, SYNGEST_SEGREDO_RECUPERACAO
// (segredo próprio de 32 bytes ou mais), RESEND_API_KEY e SYNGEST_EMAIL_DE.
const recuperacao = (() => {
  const q = {
    conta: `SELECT id,lower(btrim(email)) AS email,senha,primeiro_acesso,versao_sessao
            FROM public.usuarios
            WHERE ($1::text IS NOT NULL AND lower(btrim(email))=$1)
            OR ($2::text IS NOT NULL AND regexp_replace(cpf,'[^0-9]','','g')=$2)
            ORDER BY id LIMIT 2 FOR UPDATE`,
    unico: `SELECT count(*)=1 AS ok FROM public.usuarios WHERE lower(btrim(email))=$1`,
    limite: `INSERT INTO syngest_recuperacao.limites AS l (chave,inicio,usos)
             VALUES ($1,clock_timestamp(),1)
             ON CONFLICT (chave) DO UPDATE SET
               usos=CASE WHEN l.inicio<=now()-interval '1 hour' THEN 1 ELSE l.usos+1 END,
               inicio=CASE WHEN l.inicio<=now()-interval '1 hour' THEN now() ELSE l.inicio END
             WHERE l.usos<$2 OR l.inicio<=now()-interval '1 hour'
             RETURNING usos`,
    disponivel: `SELECT 1 FROM syngest_recuperacao.codigos
                 WHERE usuario_id=$1 AND enviavel_apos>clock_timestamp()`,
    gravar: `INSERT INTO syngest_recuperacao.codigos
               (usuario_id,prova,enviavel_apos,expira_em)
             VALUES ($1,$2,clock_timestamp()+interval '60 seconds',clock_timestamp()+interval '10 minutes')
             ON CONFLICT (usuario_id) DO UPDATE SET prova=excluded.prova,tentativas=0,
               enviavel_apos=excluded.enviavel_apos,expira_em=excluded.expira_em`,
    tentativa: `UPDATE syngest_recuperacao.codigos SET tentativas=tentativas+1
                WHERE usuario_id=$1 AND tentativas<5 AND expira_em>clock_timestamp()
                RETURNING prova`,
    consumir: `DELETE FROM syngest_recuperacao.codigos WHERE usuario_id=$1
               AND prova=$2 AND expira_em>clock_timestamp() RETURNING usuario_id`,
    trocar: `UPDATE public.usuarios SET senha=$2,versao_sessao=versao_sessao+1
             WHERE id=$1 AND versao_sessao=$3 AND primeiro_acesso IS NOT TRUE RETURNING id`,
    sessao: `SELECT 1 FROM public.usuarios WHERE id=$1 AND versao_sessao=$2`,
    limparCodigos: `DELETE FROM syngest_recuperacao.codigos WHERE expira_em<=now()`,
    limparLimites: `DELETE FROM syngest_recuperacao.limites WHERE inicio<=now()-interval '2 hours'`
  }

  async function transacao(pool, operacao) {
    const db = await pool.connect()
    let falhou = false
    try {
      await db.query("BEGIN")
      const resultado = await operacao(db)
      await db.query("COMMIT")
      return resultado
    } catch (err) {
      try { await db.query("ROLLBACK") } catch { falhou = true }
      throw err
    } finally {
      db.release(falhou)
    }
  }

  async function conta(db, identificador) {
    const r = await db.query(q.conta,[identificador.email,identificador.cpf])
    if (r.rowCount !== 1) return null
    const u = r.rows[0]
    if (u.primeiro_acesso || !u.senha || !u.email || u.email.length > 254 ||
        !/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(u.email)) return null
    const {rows:[unico]} = await db.query(q.unico,[u.email])
    return unico.ok ? u : null
  }

  function criarRemetente(env, requisicao = globalThis.fetch) {
    const chave = env.RESEND_API_KEY?.trim()
    const de = env.SYNGEST_EMAIL_DE?.trim()
    if (!chave || !de || typeof requisicao !== "function") return null
    return async function enviar({ destino, codigo }) {
      const subject = codigo ? "Seu código de recuperação do SYNGEST" : "Sua senha do SYNGEST foi alterada"
      const text = codigo
        ? "Use o código " + codigo + " na tela de recuperação do SYNGEST.\n\n" +
          "Ele vale por 10 minutos e só pode ser usado uma vez. Não compartilhe este código.\n" +
          "Se você não solicitou a troca, ignore este e-mail. Sua senha continua a mesma."
        : "A senha da sua conta SYNGEST foi alterada e as sessões anteriores foram encerradas.\n" +
          "Se não foi você, procure o responsável pelo sistema imediatamente."
      const r = await requisicao("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + chave, "Content-Type": "application/json" },
        body: JSON.stringify({ from: de, to: [destino], subject, text }),
        signal: AbortSignal.timeout(8000),
        redirect: "error"
      })
      if (!r.ok) throw Error("Falha ao enviar o aviso")
    }
  }

  function normalizar(valor) {
    if (typeof valor !== "string" || valor.length > 254) return null
    const v = valor.trim()
    if (/^[\d.\s-]+$/.test(v)) {
      const cpf = v.replace(/\D/g,"")
      return cpf.length===11 ? {cpf,email:null} : null
    }
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
      ? {cpf:null,email:v.toLowerCase()} : null
  }

  function senhaValida(senha, confirmacao) {
    return typeof senha==="string" && senha===confirmacao && senha.trim().length>0 &&
      Array.from(senha).length>=12 && Buffer.byteLength(senha,"utf8")<=72 &&
      !senha.includes("\0")
  }

  function preparar({pool, bcrypt, env=process.env, enviar=criarRemetente(env)}) {
    const chave = env.SYNGEST_SEGREDO_RECUPERACAO
    // Configuração incompleta desativa somente a recuperação de senha.
    const solicitado = env.SYNGEST_RECUPERACAO==="1"
    const ligado = !!(solicitado && typeof enviar==="function" && chave?.trim() &&
      Buffer.byteLength(chave.trim())>=32 && chave!==env.JWT_SECRET)
    if (solicitado && !ligado) console.error("Recuperação desativada. Confira o remetente e o segredo no servidor.")

    const mac = (...campos) => crypto.createHmac("sha256",chave)
      .update(JSON.stringify(campos)).digest("hex")
    const prova = (u,codigo) => mac("senha",u.id,u.versao_sessao,u.email,u.senha,codigo)
    const limite = async (db,grupo,valor,max) =>
      (await db.query(q.limite,[mac("limite",grupo,valor),max])).rowCount===1
    const aviso = etapa => console.error("SYNGEST falha na recuperação",etapa)
    // A limitação por conta complementa a de IP quando vários aparelhos usam o mesmo proxy.
    const falha = res => res.status(503).json({erro:"Recuperação temporariamente indisponível. Tente mais tarde."})
    const invalido = res => res.status(400).json({erro:"Código inválido ou vencido. Confira os dados ou solicite outro código."})
    const responder = res => res.status(202).json({
      mensagem:"Se a conta tiver um e-mail cadastrado e puder recuperar a senha, enviaremos um código. Confira também o spam."
    })

    async function emitir(id) {
      const dados = await transacao(pool,async db => {
        const u = await conta(db,id)
        if (!u || (await db.query(q.disponivel,[u.id])).rowCount) return null
        if (!await limite(db,"conta",u.id,3)) return null
        const codigo = String(crypto.randomInt(0,100000000)).padStart(8,"0")
        await db.query(q.gravar,[u.id,prova(u,codigo)])
        return {destino:u.email,codigo}
      })
      if (dados) await enviar(dados)
    }

    async function solicitar(req,res) {
      res.set("Cache-Control","no-store")
      if (!ligado) return falha(res)
      try {
        const pode = await limite(pool,"pedir",req.ip,30)
        const id = normalizar(req.body?.identificador)
        responder(res)
        // A resposta pública sai antes da busca da conta e do contato com o remetente.
        if (pode && id) await emitir(id)
      } catch {
        aviso("pedido")
        if (!res.headersSent) return falha(res)
      }
    }

    async function redefinir(req,res) {
      res.set("Cache-Control","no-store")
      if (!ligado) return falha(res)
      const {identificador,codigo,senha,confirmacao} = req.body || {}
      const id = normalizar(identificador)
      if (typeof senha!=="string" || senha.length>72 || !senhaValida(senha,confirmacao)) {
        return res.status(400).json({erro:"Confirme a mesma senha nos dois campos. Use ao menos 12 caracteres e no máximo 72 bytes."})
      }
      if (!id || typeof codigo!=="string" || !/^[0-9]{8}$/.test(codigo)) return invalido(res)
      try {
        if (!await limite(pool,"confirmar",req.ip,60)) {
          return res.status(429).json({erro:"Muitas tentativas. Aguarde e tente novamente."})
        }
        const destino = await transacao(pool, async db => {
          const u = await conta(db,id)
          if (!u) return null
          const {rows:[r]} = await db.query(q.tentativa,[u.id])
          const esperado = Buffer.from(prova(u,codigo),"hex")
          const recebido = Buffer.from(r?.prova || "0".repeat(64),"hex")
          // O retorno normal confirma a contagem de erros, inclusive o quinto.
          if (recebido.length!==esperado.length || !crypto.timingSafeEqual(esperado,recebido) || !r) return null
          const hash = await bcrypt.hash(senha,12)
          if (!(await db.query(q.consumir,[u.id,r.prova])).rowCount) return null
          const alteracao = await db.query(q.trocar,[u.id,hash,u.versao_sessao])
          if (alteracao.rowCount!==1) throw Error("Alteração concorrente")
          return u.email
        })
        if (!destino) return invalido(res)
        res.status(200).json({mensagem:"Senha atualizada. Entre novamente com a nova senha."})
        try { await enviar({destino}) } catch { aviso("aviso de alteração") }
      } catch {
        aviso("redefinição")
        if (!res.headersSent) return falha(res)
      }
    }

    async function validarSessao(req,res,next) {
      const id = req.usuario?.id
      const versao = req.usuario?.vs ?? 0
      const expirada = () => res.status(401).json({erro:"Sessão expirada. Entre novamente."})
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(versao) || versao<0) return expirada()
      try {
        if (!(await pool.query(q.sessao,[id,versao])).rowCount) return expirada()
      } catch {
        return res.status(503).json({erro:"Não foi possível validar a sessão. Tente novamente."})
      }
      return next()
    }

    function instalar(app) {
      app.get("/recuperacao/status",(_req,res)=>{
        res.set("Cache-Control","no-store").json({ativo:ligado})
      })
      app.post("/recuperacao/solicitar",solicitar)
      app.post("/recuperacao/redefinir",redefinir)
      if (!ligado) return
      const limpar = async () => {
        try {
          await pool.query(q.limparCodigos)
          await pool.query(q.limparLimites)
        } catch { aviso("limpeza") }
      }
      const timer = setInterval(limpar,15*60*1000)
      timer.unref()
      void limpar()
      return () => clearInterval(timer)
    }
    return {instalar,validarSessao,solicitar,redefinir,senhaValida,transacao,
      contarConvite:async(db,chave)=>(await db.query(q.limite,[chave,5])).rowCount===1}
  }

  const fluxo = preparar({pool,bcrypt})
  fluxo.instalar(app)
  return fluxo
})()

// O perfil pertence ao vínculo. A mesma conta pode ter papéis distintos.
async function consultarVinculo(db, usuario, turma) {
  if (!idElencoValido(Number(turma))) return null
  const {rows} = await db.query(`
    SELECT id, perfil, jogador_id FROM syngest_convites.vinculos_ativos
    WHERE usuario_id = $1 AND turma_id = $2`, [usuario, turma])
  if (rows.length !== 1 || !["ADMIN","JOGADOR"].includes(rows[0].perfil)) return null
  return rows[0]
}

async function administraTurma(usuario, turma, db = pool) {
  return (await consultarVinculo(db, usuario, turma))?.perfil === "ADMIN"
}

async function verificarAcessoTurma(req, res, next) {
  const turma = Number(req.params.turmaId)
  if (!idElencoValido(turma)) return res.status(400).json({erro:"Turma inválida."})
  try {
    req.usuarioTurma = await consultarVinculo(pool, req.usuario.id, turma)
    if (!req.usuarioTurma) return res.status(403).json({erro:"Você não tem acesso a esta turma."})
    res.set("Cache-Control","private, no-store")
    next()
  } catch (err) {
    res.status(500).json({erro:"Não foi possível verificar o acesso à turma."})
  }
}

function somenteAdmin(req, res, next) {
  if (req.usuarioTurma?.perfil !== "ADMIN") {
    return res.status(403).json({erro:"Apenas administradores desta turma podem acessar este recurso."})
  }
  next()
}

const acessoAdminTurma = [verificarToken, verificarAcessoTurma, somenteAdmin]

function turmasDaConta(usuario) {
  return pool.query(`
    SELECT ut.id AS usuario_turma_id, ut.turma_id, ut.perfil, ut.jogador_id,
           t.nome AS turma_nome, t.tipo_gestao
    FROM syngest_convites.vinculos_ativos ut JOIN turmas t ON t.id = ut.turma_id
    WHERE ut.usuario_id = $1 AND ut.perfil IN ('ADMIN','JOGADOR')
    ORDER BY t.nome, t.id`, [usuario])
}

app.get("/turmas", verificarToken, async (req,res) => {
  try {
    const lista = await turmasDaConta(req.usuario.id)
    res.set("Cache-Control","private, no-store").json(lista.rows)
  } catch {
    res.status(500).json({erro:"Não foi possível carregar suas turmas."})
  }
})

function limparCpfConta(cpf) {
  return String(cpf ?? "").replace(/\D/g, "")
}

function emailConta(email) {
  return String(email ?? "").trim().toLowerCase()
}

async function incluirUrlAssinadaFoto(jogador) {
  if (!jogador.foto_url || !supabase) {
    return { ...jogador, foto_url: null }
  }

  try {
    const { data, error } = await supabase.storage
      .from("fotos-jogadores")
      .createSignedUrl(jogador.foto_url, 3600)

    if (error) {
      console.error("Erro ao gerar link da foto:", error.message)
      return { ...jogador, foto_url: null }
    }

    return { ...jogador, foto_url: data.signedUrl }
  } catch (erro) {
    console.error("Erro ao gerar link da foto:", erro.message)
    return { ...jogador, foto_url: null }
  }
}


// Horário do jogo em Brasília. A consulta e a resposta usam o mesmo prazo.
const inicioPartida = "(j.data::date + COALESCE(j.hora::time, time '00:00')) AT TIME ZONE 'America/Sao_Paulo'"

/* A fila não altera os três estados originais de resposta no banco.
   Para a interface, PENDENTE com data de entrada é sempre ESPERA. */
const respostaJogoSQL = `CASE WHEN p.fila_desde IS NOT NULL THEN 'ESPERA' ELSE p.resposta END`
const posicaoFilaSQL = `CASE WHEN p.fila_desde IS NOT NULL THEN (
  SELECT COUNT(*)::int FROM presencas f
  WHERE f.jogo_id=p.jogo_id AND (f.fila_desde,f.id)<=(p.fila_desde,p.id)
) END`
const vagasSQL = `CASE WHEN j.limite_vagas IS NOT NULL AND j.status='AGENDADO' THEN (
  SELECT json_build_object('limite',j.limite_vagas,
    'ocupadas',COUNT(*) FILTER (WHERE v.resposta='CONFIRMADO'),
    'espera',COUNT(*) FILTER (WHERE v.fila_desde IS NOT NULL))
  FROM presencas v WHERE v.jogo_id=j.id
) END`

// Todas as entradas e saídas passam pelo bloqueio da mesma partida.
// O relógio é lido depois de obter o bloqueio, inclusive em envios concorrentes.
async function bloquearInscricoes(db,id){
  const {rows:[jogo]} = await db.query(
    `SELECT id, turma_id, status, limite_vagas FROM jogos WHERE id=$1 FOR UPDATE`,[id])
  exigirSumula(jogo,"Jogo não encontrado.",404)
  exigirSumula(jogo.status==="AGENDADO","Esta partida não está mais agendada.",403)
  return jogo
}

async function preencherVagas(db,jogo,entrada=null){
  if(jogo.limite_vagas==null) return
  const promovidos=await db.query(`WITH proximos AS (
      SELECT p.id FROM presencas p
      WHERE p.jogo_id=$1 AND p.fila_desde IS NOT NULL
        AND (p.convidado_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM jogadores a WHERE a.id=p.jogador_id AND a.turma_id=$3 AND a.status='ativo'
            AND ${pendenciaInscricaoSQL("a")} IS NULL
        ))
      ORDER BY p.fila_desde,p.id
      LIMIT GREATEST(0,$2::int - (SELECT COUNT(*) FROM presencas WHERE jogo_id=$1 AND resposta='CONFIRMADO'))
    )
    UPDATE presencas SET resposta='CONFIRMADO', fila_desde=NULL
    WHERE id IN (SELECT id FROM proximos) RETURNING id,jogador_id`,[jogo.id,jogo.limite_vagas,jogo.turma_id])
  // Quem acabou de entrar e teve a confirmação imediata nunca ficou na fila.
  const atletas=promovidos.rows.filter(p=>p.jogador_id && p.id!==entrada).map(p=>p.jogador_id)
  if(atletas.length) await aniversariosPush.jogos.registrar(db,jogo.id,"vaga",atletas)
}

async function registrarInscricao(db,jogo,jogadorId,convidadoId,resposta){
  const {rows:[p]} = await db.query(`SELECT id, resposta, fila_desde IS NOT NULL AS espera
    FROM presencas WHERE jogo_id=$1 AND (jogador_id=$2 OR convidado_id=$3) FOR UPDATE`,
    [jogo.id,jogadorId,convidadoId])
  exigirSumula(p,"Presença deste participante não encontrada.",404)
  const pedido = resposta==="CONFIRMADO"
  if(pedido && jogadorId!=null && p.resposta!=="CONFIRMADO"){
    const {rows:[alvo]}=await db.query(`SELECT ${pendenciaInscricaoSQL("a")} AS atraso
      FROM jogadores a WHERE a.id=$1 AND a.turma_id=$2`,[jogadorId,jogo.turma_id])
    exigirSumula(alvo,"Jogador não encontrado nesta turma.",404)
    exigirSumula(!alvo.atraso,"Confirmação e fila bloqueadas. Mensalidade pendente de "+alvo.atraso+".",403)
  }

  // Repetir o pedido não perde a posição, nem devolve uma vaga já garantida.
  if(!(pedido && (p.espera || p.resposta==="CONFIRMADO"))){
    const entrar = pedido && jogo.limite_vagas!=null
    await db.query(`UPDATE presencas SET
      resposta=CASE WHEN $3 THEN 'PENDENTE' ELSE $2 END,
      resposta_em=CASE WHEN $2='PENDENTE' THEN NULL ELSE clock_timestamp() END,
      fila_desde=CASE WHEN $3 THEN clock_timestamp() ELSE NULL END
      WHERE id=$1`,[p.id,resposta,entrar])
  }
  await preencherVagas(db,jogo,p.id)
  const {rows:[atual]} = await db.query(`SELECT p.id,p.jogo_id,p.jogador_id,p.convidado_id,p.resposta_em,
      ${respostaJogoSQL} AS resposta, ${posicaoFilaSQL} AS posicao_fila, ${vagasSQL} AS vagas
    FROM presencas p JOIN jogos j ON j.id=p.jogo_id WHERE p.id=$1`,[p.id])
  return atual
}

async function liberarInscricoesFuturas(db,turmaId,atleta){
  const {rows} = await db.query(`SELECT j.id, j.turma_id, j.limite_vagas FROM jogos j
    WHERE j.turma_id=$1 AND j.status='AGENDADO' AND j.limite_vagas IS NOT NULL
      AND ${inicioPartida} > clock_timestamp()
      AND EXISTS (SELECT 1 FROM presencas p WHERE p.jogo_id=j.id AND p.jogador_id=$2)
    ORDER BY j.id FOR UPDATE OF j`,[turmaId,atleta])
  for(const jogo of rows){
    await db.query(`UPDATE presencas SET resposta='RECUSADO', fila_desde=NULL, resposta_em=clock_timestamp()
      WHERE jogo_id=$1 AND jogador_id=$2 AND (resposta='CONFIRMADO' OR fila_desde IS NOT NULL)`,[jogo.id,atleta])
    await preencherVagas(db,jogo)
  }
}

// A mesma regra vale no painel e no push. Em anos comuns, 29/02 cai em 01/03.
function aniversarioEm(nascimento,dia) {
  return `(${nascimento} IS NOT NULL AND ${nascimento} < ${dia}
    AND (to_char(${nascimento},'MM-DD')=to_char(${dia},'MM-DD')
      OR (to_char(${nascimento},'MM-DD')='02-29' AND to_char(${dia},'MM-DD')='03-01'
        AND extract(day from ${dia}-1)=28)))`
}

// O vínculo ativo determina o atleta. Nenhum identificador vem do formulário.
const vinculoMeuPerfil = `v.usuario_id=$1 AND v.turma_id=$2 AND v.id=$3 AND v.jogador_id=$4
  AND j.id=v.jogador_id AND j.turma_id=v.turma_id AND j.status='ativo'`
const versaoMeuPerfil = "concat(v.id,':',j.id,':',j.xmin::text)"
const camposMeuPerfil = `j.nome, j.numero_camisa, j.foto_url, j.posicao, j.telefone,
  to_char(j.nascimento,'YYYY-MM-DD') AS nascimento, ${versaoMeuPerfil} AS versao,
  ${aniversarioEm("j.nascimento","$5::date")} AS aniversario_hoje, to_char($5::date,'YYYY-MM-DD') AS hoje`

async function consultarMeuPerfil(req) {
  const {id,jogador_id}=req.usuarioTurma
  if (!jogador_id) return null
  const turma=Number(req.params.turmaId)
  const args=[req.usuario.id,turma,id,jogador_id,aniversariosPush.horario(new Date()).dia]
  const {rows}=await pool.query(`SELECT ${camposMeuPerfil}
    FROM jogadores j, syngest_convites.vinculos_ativos v WHERE ${vinculoMeuPerfil}`,args)
  return rows.length===1 ? {atleta:rows[0],args,pasta:turma+"/"+jogador_id+"/"} : null
}

async function exibirMeuPerfil(atleta) {
  const dados=await incluirUrlAssinadaFoto(atleta)
  return {...dados,tem_foto:!!atleta.foto_url,pode_enviar_foto:!!supabase}
}

app.get("/meu-painel/:turmaId/perfil", verificarToken, verificarAcessoTurma, async (req,res)=>{
  try {
    const atual=await consultarMeuPerfil(req)
    if (!atual) return res.status(403).json({erro:"Seu cadastro de atleta não está ativo nesta turma."})
    res.json(await exibirMeuPerfil(atual.atleta))
  } catch {
    res.status(500).json({erro:"Não foi possível carregar seu perfil."})
  }
})

function validarMeuPerfil(d,hoje) {
  const permitidos=["telefone","nascimento","posicao","foto"]
  if (!d || typeof d!=="object" || Array.isArray(d) || typeof d.versao!=="string" ||
      Object.keys(d).some(k=>k!=="versao" && !permitidos.includes(k)) ||
      !permitidos.some(k=>Object.hasOwn(d,k))) return "Confira os campos do perfil."
  for (const k of permitidos) {
    if (Object.hasOwn(d,k) && d[k]!==null && typeof d[k]!=="string") return "Confira os campos do perfil."
  }
  if (d.telefone) {
    const tel=d.telefone.trim()
    const numero=tel.replace(/[\s().-]/g,"")
    if (tel.length>30 || !/^(?:\+?55)?[1-9]\d{9,10}$/.test(numero)) return "Informe o telefone com DDD."
  }
  if (d.nascimento) {
    const dia=d.nascimento
    const data=new Date(dia+"T00:00:00Z")
    if (!/^\d{4}-\d\d-\d\d$/.test(dia) || dia.startsWith("0000") || dia>hoje ||
        !Number.isFinite(data.getTime()) || data.toISOString().slice(0,10)!==dia)
      return "Informe uma data de nascimento válida, até hoje."
  }
  if (d.posicao && !["Goleiro","Zagueiro","Lateral","Meia","Atacante"].includes(d.posicao))
    return "Selecione uma posição da lista."
}

async function converterFotoPerfil(foto) {
  const tipo=/^data:image\/(jpeg|png|webp);base64,/.exec(foto)
  if (!tipo) return null
  const base64=foto.slice(tipo[0].length)
  const bytes=Buffer.from(base64,"base64")
  if (!bytes.length || bytes.length>5*1024*1024 || bytes.toString("base64")!==base64) return null
  try {
    const imagem=sharp(bytes,{limitInputPixels:40000000})
    const meta=await imagem.metadata()
    if (meta.format!==tipo[1] || meta.pages>1) return null
    return await imagem.rotate().resize(512,512,{fit:"inside",withoutEnlargement:true}).webp({quality:80}).toBuffer()
  } catch { return null }
}

// Nunca apagar uma foto ainda em uso ou fora da pasta do próprio atleta.
async function descartarFotoPerfil(pasta,caminho) {
  if (!supabase || !caminho?.startsWith(pasta) || !/^[\da-f-]{36}\.webp$/i.test(caminho.slice(pasta.length))) return
  try {
    const uso=await pool.query("SELECT 1 FROM jogadores WHERE foto_url=$1 LIMIT 1",[caminho])
    if (uso.rowCount) return
    const {error}=await supabase.storage.from("fotos-jogadores").remove([caminho])
    if (error) throw error
  } catch { console.warn("Não foi possível limpar uma foto de perfil sem uso.") }
}

async function salvarMeuPerfil(req,res) {
  let atual,nova
  const conflito=()=>res.status(409).json({erro:"O cadastro mudou. Feche e abra Meu perfil novamente para conferir os dados."})
  try {
    atual=await consultarMeuPerfil(req)
    if (!atual) return res.status(403).json({erro:"Seu cadastro de atleta não está ativo nesta turma."})
    const {atleta,args,pasta}=atual
    const d=req.body
    const erro=validarMeuPerfil(d,atleta.hoje)
    if (erro) return res.status(400).json({erro})
    if (d.versao!==atleta.versao) return conflito()

    const valores=[...args,atleta.versao], campos=[]
    for (const k of ["telefone","nascimento","posicao"]) {
      if (Object.hasOwn(d,k)) campos.push(k+"=$"+valores.push(d[k]?.trim() || null))
    }
    if (Object.hasOwn(d,"foto")) {
      if (!supabase) return res.status(503).json({erro:"Alteração de foto indisponível no momento."})
      if (d.foto!==null) {
        const imagem=await converterFotoPerfil(d.foto)
        if (!imagem) return res.status(400).json({erro:"Escolha uma imagem JPG, PNG ou WebP válida de até 5 MB e 40 megapixels."})
        const caminho=pasta+crypto.randomUUID()+".webp"
        const {error}=await supabase.storage.from("fotos-jogadores").upload(caminho,imagem,{contentType:"image/webp",upsert:false})
        if (error) return res.status(503).json({erro:"Não foi possível enviar a foto. Tente novamente."})
        nova=caminho
      }
      campos.push("foto_url=$"+valores.push(nova || null))
    }
    // Revalidar o vínculo e a versão no próprio UPDATE, inclusive após o upload.
    const {rows}=await pool.query(`UPDATE jogadores j SET ${campos.join(", ")}
      FROM syngest_convites.vinculos_ativos v WHERE ${vinculoMeuPerfil}
      AND ${versaoMeuPerfil}=$6 RETURNING ${camposMeuPerfil}`,valores)
    if (!rows.length) {
      if (nova) await descartarFotoPerfil(pasta,nova)
      return conflito()
    }
    nova=null
    if (Object.hasOwn(d,"foto")) await descartarFotoPerfil(pasta,atleta.foto_url)
    res.json(await exibirMeuPerfil(rows[0]))
  } catch {
    if (nova) await descartarFotoPerfil(atual.pasta,nova)
    res.status(500).json({erro:"Não foi possível atualizar seu perfil. Confira os dados e tente novamente."})
  }
}

// Agenda pessoal da conta. Cada partida exige vínculo ativo e presença do próprio atleta.
app.get("/minha-agenda", verificarToken, async (req,res)=>{
  res.set("Cache-Control","private, no-store")
  try {
    const {rows} = await pool.query(`
      SELECT j.id, j.turma_id, t.nome AS turma, j.tipo_jogo,
             to_char(j.data::date,'YYYY-MM-DD') AS data, to_char(j.hora::time,'HH24:MI') AS hora,
             ${inicioPartida} AS inicio, j.local, j.local_endereco,
             j.local_latitude::float8 AS local_latitude, j.local_longitude::float8 AS local_longitude,
             ${respostaJogoSQL} AS resposta, ${posicaoFilaSQL} AS posicao_fila
      FROM syngest_convites.vinculos_ativos u
      JOIN turmas t ON t.id=u.turma_id
      JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=t.id AND a.status='ativo'
      JOIN presencas p ON p.jogador_id=a.id
      JOIN jogos j ON j.id=p.jogo_id AND j.turma_id=t.id
      WHERE u.usuario_id=$1 AND u.perfil IN ('JOGADOR','ADMIN')
        AND j.status='AGENDADO' AND ${inicioPartida}>CURRENT_TIMESTAMP
      ORDER BY inicio, j.id`,[req.usuario.id])
    await incluirCompeticoes(pool,rows)
    res.json({agora:Date.now(),jogos:rows})
  } catch {
    res.status(500).json({erro:"Não foi possível carregar sua agenda."})
  }
})

app.get("/meu-painel/:turmaId", verificarToken, verificarAcessoTurma, async (req,res)=>{
  const turma = Number(req.params.turmaId)
  const atleta = req.usuarioTurma.jogador_id
  if (!atleta) return res.status(403).json({erro:"Sua conta não está vinculada a um atleta nesta turma."})
  try {
    await agendaSemanal.publicar(turma)
    const {rows} = await pool.query(`
      SELECT a.nome, a.posicao, a.numero_camisa, a.foto_url,
             ${aniversarioEm("a.nascimento","$3::date")} AS aniversario_hoje,
             row_to_json(partida) AS jogo
      FROM jogadores a
      LEFT JOIN LATERAL (
        SELECT j.id, j.data::date::text AS data, j.hora, j.local,j.local_id,j.local_endereco,j.local_latitude,j.local_longitude, j.tipo_jogo, ${respostaJogoSQL} AS resposta, ${posicaoFilaSQL} AS posicao_fila, ${vagasSQL} AS vagas,
               FLOOR(EXTRACT(EPOCH FROM (${inicioPartida} - CURRENT_TIMESTAMP))*1000)::bigint AS prazo_ms
        FROM presencas p JOIN jogos j ON j.id = p.jogo_id
        WHERE p.jogador_id = a.id AND j.turma_id = a.turma_id
          AND j.status = 'AGENDADO' AND ${inicioPartida} > CURRENT_TIMESTAMP
        ORDER BY j.data, j.hora, j.id LIMIT 1
      ) partida ON true
      WHERE a.turma_id = $1 AND a.id = $2 AND a.status = 'ativo'`, [turma, atleta, aniversariosPush.horario(new Date()).dia])
    if (!rows.length) return res.json({atleta:null,jogo:null})
    const {jogo,aniversario_hoje,...perfil} = rows[0]
    if (jogo) await incluirCompeticoes(pool,[jogo])
    res.json({atleta:await incluirUrlAssinadaFoto(perfil),jogo,aniversario_hoje})
  } catch {
    res.status(500).json({erro:"Não foi possível carregar seu painel."})
  }
})

// Estatísticas e lista compartilham o mesmo recorte de jogos finalizados do atleta.
app.get("/meu-painel/:turmaId/participacoes", verificarToken, verificarAcessoTurma, async (req,res)=>{
  const turma = Number(req.params.turmaId)
  const atleta = req.usuarioTurma.jogador_id
  if (!atleta) return res.status(403).json({erro:"Vincule um atleta a esta conta para ver o histórico."})
  const {periodo="ano",pagina="1"} = req.query
  const tamanho = 5
  if (!["ano","30","90","todos"].includes(periodo) || typeof pagina!=="string" || !/^[1-9]\d{0,6}$/.test(pagina)) {
    return res.status(400).json({erro:"Confira o período e a página do histórico."})
  }
  try {
    const {rows} = await pool.query(`
      WITH calendario AS (
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date AS hoje
      ), partidas AS (
        SELECT DISTINCT ON (j.id) j.id, j.data::date AS data, j.hora, j.local, j.tipo_jogo,
               p.presente_real, p.resposta
        FROM presencas p JOIN jogos j ON j.id = p.jogo_id
        CROSS JOIN calendario
        WHERE j.turma_id = $1 AND p.jogador_id = $2 AND j.status = 'FINALIZADO'
          AND j.data < hoje + 1
          AND j.data >= CASE $3::text
            WHEN 'ano' THEN date_trunc('year',hoje)::date
            WHEN '30' THEN hoje - 29
            WHEN '90' THEN hoje - 89
            ELSE '-infinity'::date END
        ORDER BY j.id, p.id DESC
      ), ordenadas AS (
        SELECT *, COUNT(presente_real) OVER (ORDER BY data DESC,hora DESC NULLS LAST,id DESC) AS apurados
        FROM partidas
      ), resumo AS (
        SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE presente_real)::int AS presencas,
               COUNT(*) FILTER (WHERE NOT presente_real)::int AS ausencias,
               COALESCE(MIN(apurados) FILTER (WHERE NOT presente_real)-1, COUNT(presente_real))::int AS sequencia
        FROM ordenadas
      )
      SELECT resumo.*, COALESCE((
        SELECT json_agg(pag ORDER BY pag.data DESC,pag.hora DESC NULLS LAST,pag.id DESC)
        FROM (SELECT id,data::text AS data,hora,local,tipo_jogo,presente_real,resposta
              FROM partidas ORDER BY partidas.data DESC,hora DESC NULLS LAST,id DESC
              LIMIT $4 OFFSET $5) pag
      ),'[]'::json) AS jogos
      FROM resumo WHERE EXISTS (
        SELECT 1 FROM jogadores WHERE turma_id=$1 AND id=$2 AND status='ativo'
      )`, [turma,atleta,periodo,tamanho,(Number(pagina)-1)*tamanho])
    if (!rows.length) return res.status(403).json({erro:"O atleta não está ativo nesta turma."})
    const dados = rows[0]
    await incluirCompeticoes(pool,dados.jogos)
    res.json({...dados, tamanho, pagina:Number(pagina)})
  } catch {
    res.status(500).json({erro:"Não foi possível carregar seu histórico."})
  }
})

// ================= JOGADORES =================
app.get(
  "/jogadores/:turmaId",
  verificarToken,
  verificarAcessoTurma,
  async (req, res) => {

    try {

      const { turmaId } = req.params

      // O painel consulta o status atual sem trazer fotos e o resto do cadastro.
      if(req.query.visao === "aniversarios"){
        if(req.usuarioTurma?.perfil !== "ADMIN") return res.status(403).json({erro:"Apenas administradores desta turma podem acessar este recurso."})
        const {rows}=await pool.query(
          `SELECT nome, nascimento::date::text AS nascimento, status
             FROM jogadores
            WHERE turma_id=$1 AND status='ativo' AND nascimento IS NOT NULL`,
          [turmaId]
        )
        return res.json(rows)
      }

      // JOGADOR
      if(req.usuarioTurma?.perfil === "JOGADOR" || req.query.visao === "jogador"){

        const result = await pool.query(
          `SELECT
              nome,
              posicao
           FROM jogadores
           WHERE turma_id = $1
             AND status = 'ativo'
           ORDER BY nome`,
          [turmaId]
        )

        return res.json(result.rows)
      }

      // O painel mensalista não precisa gerar links de foto para todo o elenco.
      if(req.usuarioTurma.perfil==="ADMIN" && req.query.visao==="painel"){
        const {rows}=await pool.query(
          `SELECT id,nome,status,cpf,email,posicao,nascimento::date::text AS nascimento,
                  data_cadastro::date::text AS data_cadastro,mensalista_isento,cobranca_desde
             FROM jogadores WHERE turma_id=$1 ORDER BY nome`, [turmaId])
        return res.json(rows)
      }

      // ADMIN
      const result = await pool.query(
        `SELECT *
         FROM jogadores
         WHERE turma_id = $1
         ORDER BY nome`,
        [turmaId]
      )

      res.json(
  await Promise.all(result.rows.map(incluirUrlAssinadaFoto))
)

    } catch (err) {

      console.error("Erro ao buscar jogadores:", err)

      res.status(500).json({
        erro: err.message
      })
    }
  }
)

app.post("/jogadores", verificarToken, async (req, res) => {
  try {

    const j = req.body

    // VALIDA PERMISSÃO
    const usuarioId = req.usuario.id

    const pode = await administraTurma(usuarioId, j.turma_id)

    if(!pode){
      return res.status(403).json({
        erro: "Sem permissão"
      })
    }

    if (!await validarIsencao(j.turma_id,j.mensalista_isento))
      return res.status(400).json({erro:"Isenção disponível somente para turmas de mensalistas."})

    const cpfLimpo = j.cpf.replace(/\D/g, "")

    // Número da camiseta é opcional
    let numeroCamisa = null

    if(
      j.numero_camisa !== undefined &&
      j.numero_camisa !== null &&
      String(j.numero_camisa).trim() !== ""
    ){

      numeroCamisa = Number(j.numero_camisa)

      if(
        !Number.isInteger(numeroCamisa) ||
        numeroCamisa < 0 ||
        numeroCamisa > 99
      ){
        return res.status(400).json({
          erro: "Número da camiseta inválido"
        })
      }

      // Verifica se o número já está sendo usado na turma
      const existeNumero = await pool.query(
        `SELECT id
         FROM jogadores
         WHERE turma_id = $1
           AND numero_camisa = $2`,
        [
          j.turma_id,
          numeroCamisa
        ]
      )

      if(existeNumero.rows.length > 0){
        return res.status(400).json({
          erro: `O número ${numeroCamisa} já está sendo usado por outro jogador nesta turma.`
        })
      }
    }

    // Verifica CPF ou nome duplicado
    const existe = await pool.query(
      `SELECT id
       FROM jogadores
       WHERE (cpf = $1 OR LOWER(nome) = LOWER($2))
         AND turma_id = $3`,
      [
        cpfLimpo,
        j.nome,
        j.turma_id
      ]
    )

    if(existe.rows.length > 0){
      return res.status(400).json({
        erro: "Jogador já existe"
      })
    }

    const result = await pool.query(
      `INSERT INTO jogadores (
        nome,
        telefone,
        cpf,
        email,
        nascimento,
        posicao,
        nivel,
        numero_camisa,
        turma_id,
        data_cadastro,
        status, mensalista_isento
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,now() AT TIME ZONE 'America/Sao_Paulo','ativo',$10
      )
      RETURNING id`,
      [
        j.nome,
        j.telefone,
        cpfLimpo,
        j.email || null,
        j.nascimento || null,
        j.posicao,
        j.nivel || "prata",
        numeroCamisa,
        j.turma_id, j.mensalista_isento ?? false
      ]
    )

    res.json({
      ok: true,
      id: result.rows[0].id
    })

  } catch(err){

    console.error(
      "ERRO AO CADASTRAR JOGADOR:",
      err
    )

    // Segurança extra caso a restrição UNIQUE do banco seja acionada
    if(err.code === "23505"){
      return res.status(400).json({
        erro: "Este número de camiseta já está sendo usado nesta turma."
      })
    }

    res.status(500).json({
      erro: err.message
    })
  }
})

app.put("/jogadores/:id", verificarToken, async (req, res) => {
  try {
    const { id } = req.params
    const d = req.body

const usuarioId = req.usuario.id

const jogador = await pool.query(
  `SELECT turma_id
   FROM jogadores
   WHERE id = $1`,
  [id]
)

if (jogador.rows.length === 0) {
  return res.status(404).json({ erro: "Jogador não encontrado" })
}

const turmaId = jogador.rows[0].turma_id

const pode = await administraTurma(usuarioId, turmaId)

if(!pode){
  return res.status(403).json({ erro: "Sem permissão" })
}

    if (d.status && !d.cpf) {
      if(d.status === "inativo") return alterarAtletaSemVinculos(req, res, turmaId, "inativar")
      if(d.status !== "ativo") return res.status(400).json({ erro: "Status de atleta inválido." })
      await pool.query("UPDATE jogadores SET status = 'ativo' WHERE id = $1 AND turma_id = $2", [id, turmaId])
      return res.json({ ok: true })
    }

    if (!await validarIsencao(turmaId,d.mensalista_isento))
      return res.status(400).json({erro:"Isenção disponível somente para turmas de mensalistas."})

    const cpfLimpo = d.cpf.replace(/\D/g, "")

const dbEdicao = await pool.connect()
try {
  await dbEdicao.query("BEGIN")
  await dbEdicao.query(
  `UPDATE jogadores SET
  nome=$1,
  telefone=$2,
  cpf=$3,
  email=$4,
  nascimento=$5,
  posicao=$6,
  nivel=$7,
  numero_camisa=$8,
  cobranca_desde=CASE
    WHEN $10::boolean THEN NULL
    WHEN mensalista_isento AND $10::boolean IS FALSE
      THEN date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')::date
    ELSE cobranca_desde END,
  mensalista_isento=COALESCE($10::boolean,mensalista_isento)
  WHERE id=$9 AND turma_id=$11`,
  [
    d.nome,
d.telefone,
cpfLimpo,
d.email || null,
d.nascimento || null,
d.posicao,
d.nivel || "prata",
d.numero_camisa || null,
id,d.mensalista_isento ?? null,turmaId
  ]
)
  if (d.mensalista_isento != null) await reverFilas(dbEdicao,turmaId,id)
  await dbEdicao.query("COMMIT")
} catch(err) {
  await dbEdicao.query("ROLLBACK").catch(()=>{})
  throw err
} finally {
  dbEdicao.release()
}

    res.json({ ok: true })

  } catch (err) {
    res.status(500).json({ erro: err.message })
  }
})

app.put(
  "/jogadores/:id/foto",
  verificarToken,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "5mb"
  }),
  async (req, res) => {
    let caminhoNovo = null
    let salvoNoBanco = false

    try {
      if (!supabase) {
        return res.status(503).json({
          erro: "Armazenamento de fotos não configurado"
        })
      }

      const id = Number(req.params.id)
      const tiposPermitidos = ["image/jpeg", "image/png", "image/webp"]
      const tipoDeclarado = (req.get("Content-Type") || "").split(";")[0]

      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: "Jogador inválido" })
      }

      if (!tiposPermitidos.includes(tipoDeclarado)) {
        return res.status(415).json({
          erro: "Use uma imagem JPEG, PNG ou WebP"
        })
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ erro: "Arquivo de imagem vazio" })
      }

      const resultadoJogador = await pool.query(
        `SELECT turma_id, foto_url
         FROM jogadores
         WHERE id = $1`,
        [id]
      )

      if (resultadoJogador.rows.length === 0) {
        return res.status(404).json({ erro: "Jogador não encontrado" })
      }

      const jogador = resultadoJogador.rows[0]

      if (!await administraTurma(req.usuario.id, jogador.turma_id)) {
        return res.status(403).json({ erro: "Sem permissão" })
      }

      let metadados

      try {
        metadados = await sharp(req.body, {
          limitInputPixels: 40000000
        }).metadata()
      } catch {
        return res.status(400).json({ erro: "Arquivo de imagem inválido" })
      }

      if (!["jpeg", "png", "webp"].includes(metadados.format)) {
        return res.status(415).json({
          erro: "O conteúdo do arquivo não é uma imagem permitida"
        })
      }

      const imagemWebp = await sharp(req.body, {
        limitInputPixels: 40000000
      })
        .rotate()
        .resize({
          width: 512,
          height: 512,
          fit: "inside",
          withoutEnlargement: true
        })
        .webp({ quality: 80 })
        .toBuffer()

      if (imagemWebp.length > 5 * 1024 * 1024) {
        return res.status(413).json({
          erro: "A imagem processada excede 5 MB"
        })
      }

      caminhoNovo =
        `${jogador.turma_id}/${id}/${crypto.randomUUID()}.webp`

      const { error: erroUpload } = await supabase.storage
        .from("fotos-jogadores")
        .upload(caminhoNovo, imagemWebp, {
          contentType: "image/webp",
          upsert: false
        })

      if (erroUpload) {
        console.error("Erro no Storage:", erroUpload.message)
        return res.status(502).json({ erro: "Não foi possível enviar a foto" })
      }

      await pool.query(
        "UPDATE jogadores SET foto_url = $1 WHERE id = $2",
        [caminhoNovo, id]
      )

      salvoNoBanco = true

      if (jogador.foto_url) {
        try {
          const { error: erroRemocao } = await supabase.storage
            .from("fotos-jogadores")
            .remove([jogador.foto_url])

          if (erroRemocao) {
            console.error("Erro ao remover foto anterior:", erroRemocao.message)
          }
        } catch (erro) {
          console.error("Erro ao remover foto anterior:", erro.message)
        }
      }

      return res.json({ ok: true })
    } catch (erro) {
      if (caminhoNovo && !salvoNoBanco && supabase) {
        try {
          await supabase.storage
            .from("fotos-jogadores")
            .remove([caminhoNovo])
        } catch {}
      }

      console.error("Erro ao salvar foto:", erro)
      return res.status(500).json({ erro: "Erro ao salvar foto" })
    }
  }
)

app.delete("/jogadores/:id", verificarToken, async (req, res) => {
  try {
    const usuarioId = req.usuario.id

const jogador = await pool.query(
  `SELECT turma_id
   FROM jogadores
   WHERE id = $1`,
  [req.params.id]
)

if (jogador.rows.length === 0) {
  return res.status(404).json({ erro: "Jogador não encontrado" })
}

const turmaId = jogador.rows[0].turma_id

const pode = await administraTurma(usuarioId, turmaId)

if(!pode){
  return res.status(403).json({ erro: "Sem permissão" })
}
    return alterarAtletaSemVinculos(req, res, turmaId, "excluir")
  } catch (err) {
    res.status(500).json({ erro: err.message })
  }
})

// ================= PAGAMENTOS =================
// A competência é separada da data do recebimento. Nos pagamentos antigos vale o ano da data.
const mesesCobranca = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"]

async function validarIsencao(turma, valor) {
  if (valor === undefined) return true
  if (typeof valor !== "boolean") return false
  const r = await pool.query("SELECT 1 FROM turmas WHERE id=$1 AND tipo_gestao='mensalistas'",[turma])
  return !!r.rowCount
}

// Vencimento limitado ao último dia do mês, mais a tolerância em dias corridos.
// O alias é interno. Uma mensalidade anterior em aberto continua valendo na virada do mês.
function pendenciaInscricaoSQL(atleta) {
  const meses = mesesCobranca.map(m=>"'"+m+"'").join(",")
  return `(SELECT to_char(c.mes,'MM/YYYY')
    FROM turmas regra
    CROSS JOIN LATERAL generate_series(
      date_trunc('month',GREATEST(${atleta}.data_cadastro::date,${atleta}.cobranca_desde)::timestamp),
      date_trunc('month',((now() AT TIME ZONE 'America/Sao_Paulo')::date - regra.bloqueio_atraso_dias)::timestamp),
      interval '1 month') c(mes)
    WHERE regra.id=${atleta}.turma_id AND regra.tipo_gestao='mensalistas'
      AND regra.bloqueio_atraso_dias IS NOT NULL AND ${atleta}.status='ativo'
      AND ${atleta}.mensalista_isento IS NOT TRUE AND ${atleta}.data_cadastro IS NOT NULL
      AND LEAST(c.mes::date + (regra.dia_vencimento-1),
                (c.mes + interval '1 month')::date - 1) + regra.bloqueio_atraso_dias
          <= (now() AT TIME ZONE 'America/Sao_Paulo')::date
      AND NOT EXISTS (SELECT 1 FROM meses_sem_cobranca f
                      WHERE f.turma_id=regra.id AND f.referencia=c.mes::date)
      AND NOT EXISTS (
        SELECT 1 FROM pagamentos pg WHERE pg.turma_id=regra.id AND pg.jogador_id=${atleta}.id
          AND pg.mes=(ARRAY[${meses}])[EXTRACT(MONTH FROM c.mes)::int]
          AND COALESCE(pg.ano_referencia,EXTRACT(YEAR FROM pg.data)::int)=EXTRACT(YEAR FROM c.mes)::int)
    ORDER BY c.mes LIMIT 1)`
}

// Quem já estava na fila mantém a ordem. Só ocupa uma vaga se estiver liberado.
async function reverFilas(db,turmaId,atleta=null) {
  const {rows}=await db.query(`SELECT j.id,j.turma_id,j.limite_vagas FROM jogos j
    WHERE j.turma_id=$1 AND j.status='AGENDADO' AND j.limite_vagas IS NOT NULL
      AND ${inicioPartida}>clock_timestamp()
      AND EXISTS (SELECT 1 FROM presencas p WHERE p.jogo_id=j.id AND p.fila_desde IS NOT NULL
        AND ($2::int IS NULL OR p.jogador_id=$2))
    ORDER BY j.id FOR UPDATE OF j`,[turmaId,atleta])
  for(const jogo of rows) await preencherVagas(db,jogo)
}

// A turma é bloqueada durante a alteração. O lançamento de pagamentos usa
// FOR SHARE na mesma linha para conferir o calendário após uma eventual espera.
const calendarioTurmaSQL = `COALESCE((SELECT json_agg(json_build_object(
  'id',f.id,'referencia',to_char(f.referencia,'YYYY-MM'),'motivo',f.motivo)
  ORDER BY f.referencia DESC) FROM meses_sem_cobranca f WHERE f.turma_id=t.id),'[]'::json)`

async function alterarCobranca(req,res,operacao,recalcular=true) {
  const turma=req.params.turmaId
  let db
  try {
    db=await pool.connect()
    await db.query("BEGIN")
    const acesso=await db.query("SELECT id FROM turmas WHERE id=$1 AND tipo_gestao='mensalistas' FOR UPDATE",[turma])
    exigirSumula(acesso.rowCount,"Esta turma não trabalha com mensalidades.",403)
    const retorno=await operacao(db,turma)
    if(recalcular) await reverFilas(db,turma)
    await db.query("COMMIT")
    res.status(req.method==="POST" ? 201 : 200).json(retorno)
  } catch(err) {
    if(db) await db.query("ROLLBACK").catch(()=>{})
    if(err.statusSumula) return res.status(err.statusSumula).json({erro:err.message})
    if(err.code==="23505") return res.status(409).json({erro:"Este mês já está cadastrado sem cobrança."})
    console.error("Erro ao salvar configurações de mensalidade:",err.code)
    res.status(500).json({erro:"Não foi possível salvar as configurações de mensalidade."})
  } finally {
    db?.release()
  }
}

function alterarMesSemCobranca(req,res) {
  const excluir=req.method==="DELETE", inserir=req.method==="POST"
  const id=Number(req.params.periodoId)
  if(!inserir && (!Number.isInteger(id) || id<1 || id>2147483647))
    return res.status(400).json({erro:"Período inválido."})
  const {referencia,motivo="Férias"}=req.body || {}
  if(!excluir) {
    if(typeof referencia!=="string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(referencia))
      return res.status(400).json({erro:"Informe o mês e o ano."})
    if(typeof motivo!=="string" || !motivo.trim() || motivo.trim().length>100 || /[<>\u0000-\u001f]/.test(motivo))
      return res.status(400).json({erro:"Informe um motivo com até 100 caracteres."})
  }
  return alterarCobranca(req,res,async(db,turma)=>{
    let resultado
    if(excluir) {
      resultado=await db.query("DELETE FROM meses_sem_cobranca WHERE turma_id=$1 AND id=$2",[turma,id])
    } else {
      const valores=[turma,referencia+"-01",motivo.trim()]
      resultado=inserir
        ? await db.query("INSERT INTO meses_sem_cobranca (turma_id,referencia,motivo) VALUES ($1,$2,$3)",valores)
        : await db.query("UPDATE meses_sem_cobranca SET referencia=$2,motivo=$3 WHERE turma_id=$1 AND id=$4",[...valores,id])
    }
    exigirSumula(resultado.rowCount,"Período não encontrado nesta turma.",404)
    const {rows:[dados]}=await db.query(`SELECT ${calendarioTurmaSQL} AS meses_sem_cobranca FROM turmas t WHERE t.id=$1`,[turma])
    return dados
  })
}
const rotaMeses="/turmas/:turmaId/meses-sem-cobranca"
app.post(rotaMeses,...acessoAdminTurma,alterarMesSemCobranca)
app.put(rotaMeses+"/:periodoId",...acessoAdminTurma,alterarMesSemCobranca)
app.delete(rotaMeses+"/:periodoId",...acessoAdminTurma,alterarMesSemCobranca)

app.put("/turmas/:turmaId/bloqueio-mensalidade", ...acessoAdminTurma, async(req,res)=>{
  const dias=req.body?.dias
  if(dias!==null && (!Number.isInteger(dias) || dias<0 || dias>365))
    return res.status(400).json({erro:"Informe um número inteiro de 0 a 365 dias."})
  return alterarCobranca(req,res,async(db,turma)=>{
    const {rows:[regra]}=await db.query("UPDATE turmas SET bloqueio_atraso_dias=$1 WHERE id=$2 RETURNING bloqueio_atraso_dias",[dias,turma])
    return regra
  })
})

// Consulta a mesma competência e o mesmo vínculo para o aviso e a geração do Pix.
async function mensalidadeDoAtleta(req,comPix=false,db=pool){
  const atleta=req.usuarioTurma.jogador_id
  if(!atleta) return null
  const {rows:[dados]} = await db.query(`
    SELECT px.versao AS pix_versao,
           COALESCE((SELECT jsonb_object_agg(to_char(atual.referencia,'YYYY-MM'),jsonb_build_object(
              'situacao',atual.situacao,'motivo',CASE WHEN atual.enviado_por=$3 THEN atual.motivo END))
             FROM (SELECT DISTINCT ON (c.referencia) c.referencia,c.situacao,c.motivo,c.enviado_por
               FROM syngest_financeiro.confirmacoes c WHERE c.jogador_id=j.id AND c.turma_id=t.id
               ORDER BY c.referencia,c.id DESC) atual WHERE atual.situacao<>'aprovado'),'{}'::jsonb) AS comprovantes,
           ${comPix ? "t.nome AS turma, px.tipo, px.chave, px.beneficiario, px.cidade, px.instituicao," : ""}
           j.mensalista_isento, j.cobranca_desde::text,
           j.data_cadastro::date::text AS data_cadastro,
           ${pendenciaInscricaoSQL("j")} AS bloqueio_mensalidade,
           t.dia_vencimento, ${calendarioTurmaSQL} AS meses_sem_cobranca,
           (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS hoje,
           ${precosSQL(true)} AS valores_mensalidade,
           ${valorDoMesSQL()} AS valor_mensalidade, to_char(now() AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') AS referencia,
           COALESCE((SELECT json_agg(jsonb_build_object('mes',p.mes,'valor',p.valor,'data',p.data::date::text)
                     || CASE WHEN p.ano_referencia<>EXTRACT(YEAR FROM p.data)
                          THEN jsonb_build_object('ano',p.ano_referencia) ELSE '{}'::jsonb END
                     ORDER BY p.data DESC,p.id DESC) FROM pagamentos p
                     WHERE p.turma_id=j.turma_id AND p.jogador_id=j.id),'[]'::json) AS pagamentos
    FROM jogadores j JOIN turmas t ON t.id=j.turma_id
    JOIN syngest_convites.vinculos_ativos ut ON ut.turma_id=t.id AND ut.jogador_id=j.id AND ut.usuario_id=$3
    LEFT JOIN pix_turmas px ON px.turma_id=t.id AND px.ativo
    WHERE j.turma_id=$1 AND j.id=$2 AND j.status='ativo' AND t.tipo_gestao='mensalistas'`,
    [req.params.turmaId,atleta,req.usuario.id])
  if(!dados) return null
  const ref=dados.referencia, ano=Number(ref.slice(0,4)), mes=mesesCobranca[Number(ref.slice(5))-1]
  const pago=dados.pagamentos.some(p=>p.mes===mes && Number(p.ano || p.data?.slice(0,4))===ano)
  const valor=Number(dados.valor_mensalidade)
  if(!dados.data_cadastro || dados.data_cadastro.slice(0,7)>ref || dados.mensalista_isento ||
     dados.cobranca_desde?.slice(0,7)>ref || dados.meses_sem_cobranca.some(f=>f.referencia===ref) ||
     pago || dados.comprovantes[ref]?.situacao==="pendente" || !(valor>0 && valor<=9999999.99)) dados.pix_versao=null
  return dados
}

app.get("/meu-painel/:turmaId/mensalidades", verificarToken, verificarAcessoTurma, async(req,res)=>{
  const atleta = req.usuarioTurma.jogador_id
  if (!atleta) return res.status(403).json({erro:"Vincule um atleta para consultar as mensalidades."})
  try {
    const dados=await mensalidadeDoAtleta(req)
    if (!dados) return res.status(403).json({erro:"Consulta disponível apenas para atletas ativos de turmas de mensalistas."})
    res.json(dados)
  } catch (err) {
    console.error("Erro nas mensalidades individuais:",err.code)
    res.status(500).json({erro:"Não foi possível consultar suas mensalidades."})
  }
})

// Valores por mês. A última decisão para uma data prevalece, sem reescrever o histórico.
const mesCobrancaSQL="date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')::date"
function valorDoMesSQL(referencia=mesCobrancaSQL){
  return `COALESCE((SELECT vm.valor FROM syngest_financeiro.valores_mensais vm
    WHERE vm.turma_id=t.id AND (vm.inicio IS NULL OR vm.inicio<=${referencia})
    ORDER BY vm.inicio DESC NULLS LAST LIMIT 1),t.valor_mensalidade)`
}
function precosSQL(atleta=false){
  return `COALESCE((SELECT jsonb_agg(jsonb_build_object('inicio',to_char(vm.inicio,'YYYY-MM'),'valor',vm.valor)
      ORDER BY vm.inicio DESC NULLS LAST) FROM syngest_financeiro.valores_mensais vm
      WHERE vm.turma_id=t.id ${atleta?`AND (vm.inicio IS NULL OR vm.inicio<=${mesCobrancaSQL})`:""}),'[]'::jsonb)`
}
const dadosValoresSQL=`${valorDoMesSQL()} AS valor_vigente, ${precosSQL()} AS valores_mensalidade,
  to_char(${mesCobrancaSQL},'YYYY-MM') AS mes_vigente,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',h.id::text,'inicio',to_char(h.inicio,'YYYY-MM'),
     'valor',h.valor,'acao',h.acao,'administrador',h.administrador,'criado_em',h.criado_em) ORDER BY h.id DESC)
     FROM syngest_financeiro.historico_mensalidades h WHERE h.turma_id=t.id),'[]'::jsonb) AS historico_valores`

function configurarValores(t){
  const {valor_vigente,...dados}=t
  dados.valor_mensalidade=valor_vigente
  dados.versao_valores=[t.mes_vigente,t.historico_valores[0]?.id || "0",valor_vigente,t.dia_vencimento].join("/")
  return dados
}
async function lerValores(db,id){
  const {rows:[t]}=await db.query(`SELECT t.id,t.dia_vencimento,${dadosValoresSQL} FROM turmas t WHERE t.id=$1`,[id])
  return configurarValores(t)
}

async function salvarValorMensal(req,res){
  const {valor,dia_vencimento:dia,inicio,versao,cancelar=false}=req.body || {}
  const futuro=inicio!==undefined
  if(typeof cancelar!=="boolean" || (cancelar && (!futuro || valor!==undefined)) ||
    (futuro && (typeof inicio!=="string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(inicio) || dia!==undefined)))
    return res.status(400).json({erro:"Confira a data e a operação do reajuste."})
  if(!cancelar && (typeof valor!=="number" || !/^\d{1,7}(\.\d{1,2})?$/.test(String(valor)) || valor<=0))
    return res.status(400).json({erro:"Informe um valor positivo com até duas casas decimais."})
  if(dia!==undefined && (!Number.isInteger(dia) || dia<1 || dia>31))
    return res.status(400).json({erro:"O dia de vencimento deve estar entre 1 e 31."})
  return alterarCobranca(req,res,async(db,turma)=>{
    // A turma já está travada. Releia a versão e o perfil após uma eventual espera.
    const {rows:[autor]}=await db.query(`SELECT u.id,COALESCE(NULLIF(btrim(u.nome),''),'Administrador '||u.id) AS nome
      FROM syngest_convites.vinculos_ativos ut JOIN usuarios u ON u.id=ut.usuario_id
      WHERE ut.turma_id=$1 AND ut.usuario_id=$2 AND ut.perfil='ADMIN' FOR SHARE OF ut,u`,[turma,req.usuario.id])
    exigirSumula(autor,"Apenas administradores desta turma podem alterar a mensalidade.",403)
    const antes=await lerValores(db,turma)
    const atual=Number(antes.valor_mensalidade)
    const base=antes.historico_valores.length===0
    const mes=inicio ?? antes.mes_vigente
    // Clientes antigos só podem cadastrar o primeiro valor ou ajustar o vencimento.
    const legado=versao===undefined && !futuro && (!atual || valor===atual)
    exigirSumula(legado || versao===antes.versao_valores,"A configuração mudou. Reabra a aba Mensalidades para conferir.",409)
    if(futuro){
      exigirSumula(atual>0,"Salve a mensalidade atual antes de agendar um reajuste.")
      exigirSumula(inicio>antes.mes_vigente,"Escolha um mês posterior ao mês atual.")
    }
    const agendado=antes.valores_mensalidade.find(r=>r.inicio===mes)
    if(cancelar) exigirSumula(agendado,"Não existe reajuste agendado para esse mês.",409)
    if(futuro && !cancelar) exigirSumula(agendado?.valor!==valor,"Esse valor já está agendado para o mês.",409)

    async function registrar(acao,ref,preco){
      await db.query(`INSERT INTO syngest_financeiro.historico_mensalidades
        (turma_id,inicio,valor,acao,usuario_id,administrador) VALUES ($1,$2,$3,$4,$5,$6)`,
        [turma,ref ? ref+"-01" : null,preco,acao,acao==="base"?null:autor.id,acao==="base"?null:autor.nome])
    }
    if(futuro || atual!==valor){
      if(!futuro && atual>0){
        const pendente=await db.query(`SELECT 1 FROM syngest_financeiro.confirmacoes
          WHERE turma_id=$1 AND referencia=$2 AND situacao='pendente' LIMIT 1`,[turma,mes+"-01"])
        exigirSumula(!pendente.rowCount,"Confira os comprovantes deste mês antes de alterar o valor ou agende para outro mês.",409)
      }
      // Sem histórico anterior, preservar o valor já salvo até a primeira mudança.
      if(base && atual>0) await registrar("base",null,atual)
      if(!atual) await registrar("inicial",null,valor)
      else await registrar(cancelar?"cancelamento":"reajuste",mes,cancelar?agendado.valor:valor)
    }
    if(!futuro) await db.query(`UPDATE turmas SET valor_mensalidade=$1,
      dia_vencimento=COALESCE($2::smallint,dia_vencimento) WHERE id=$3`,[valor,dia,turma])
    return lerValores(db,turma)
  },!futuro && dia!==undefined)
}
app.put("/turmas/:turmaId/mensalidade", ...acessoAdminTurma, salvarValorMensal)
app.put("/turmas/:turmaId/reajustes-mensalidade", ...acessoAdminTurma, salvarValorMensal)


// Pix da turma. A configuração e a prévia não registram recebimentos.
function instalarPixTurma(){
  const rota="/turmas/:turmaId/pix"
  const campos=["ativo","tipo","chave","beneficiario","cidade","instituicao"]
  const falhas=new Map()
  function exigir(ok,mensagem,status=400){
    if(!ok) throw Object.assign(new Error(mensagem),{statusPix:status})
  }
  function texto(valor,max,rotulo,opcional=false){
    exigir(typeof valor==="string" && !/[<>\x00-\x1f\x7f]/.test(valor),"Confira "+rotulo+".")
    const s=valor.normalize("NFC").trim().replace(/\s+/g," ")
    exigir((opcional||s.length>0) && s.length<=max,"Confira "+rotulo+" (até "+max+" caracteres).")
    return s
  }
  function documento(s,cpf){
    if(!(cpf?/^\d{11}$/:/^[A-Z0-9]{12}\d{2}$/).test(s)||/^(.)\1+$/.test(s)) return false
    for(let k=s.length-2;k<s.length;k++){
      let soma=0
      for(let i=0;i<k;i++){
        const peso=cpf?k+1-i:2+((k-1-i)%8)
        soma+=(s.charCodeAt(i)-48)*peso
      }
      if((11-soma%11)%11%10!==Number(s[k])) return false
    }
    return true
  }
  function normalizarChave(tipo,valor){
    exigir(typeof valor==="string" && valor.length<=120,"Informe uma chave Pix válida.")
    let chave=valor.trim()
    switch(tipo){
      case "cpf":
      case "cnpj":
        exigir(/^[A-Za-z0-9./ -]+$/.test(chave),"Confira o documento informado.")
        chave=chave.toUpperCase().replace(/[./ -]/g,"")
        exigir(documento(chave,tipo==="cpf"),"Confira os dígitos do "+tipo.toUpperCase()+".")
        break
      case "telefone":
        chave=chave.replace(/[() -]/g,"")
        if(/^[1-9]\d{9,10}$/.test(chave)) chave="+55"+chave
        if(/^55[1-9]\d{9,10}$/.test(chave)) chave="+"+chave
        exigir(/^\+[1-9]\d{1,14}$/.test(chave) && (!chave.startsWith("+55") || /^\+55[1-9]\d{9,10}$/.test(chave)),
          "Informe o telefone com DDD. Para outros países, inclua + e o código do país.")
        break
      case "email":
        chave=chave.toLowerCase()
        exigir(chave.length<=77 && /^[a-z0-9.!#$'*+\/=?^_\x60{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(chave)
          && !/^\s*\.|\.\.|\.\@/.test(chave),"Informe um e-mail válido com até 77 caracteres.")
        break
      case "aleatoria":
        chave=chave.toLowerCase()
        exigir(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(chave),"Cole a chave aleatória completa, incluindo os hífens.")
        break
      default: exigir(false,"Selecione o tipo de chave Pix.")
    }
    return chave
  }
  // Guarda os textos originais. Só os campos 59 e 60 do QR usam a versão abreviada.
  function resumir(valor,limite){
    const palavras=valor.normalize("NFD").replace(/\p{M}/gu,"").toUpperCase()
      .replace(/[^A-Z0-9 ]/g," ").trim().split(/\s+/)
    for(let i=palavras.length-2;i>=0 && palavras.join(" ").length>limite;i--){
      if(palavras[i].length>1) palavras[i]=palavras[i][0]
    }
    return palavras.join(" ").slice(0,limite).trim()
  }
  function validar(dados){
    const {tipo,ativo}=dados
    exigir(typeof ativo==="boolean","Informe se deseja ativar o Pix.")
    const chave=normalizarChave(tipo,dados.chave)
    const beneficiario=texto(dados.beneficiario,100,"o nome do beneficiário")
    const cidade=texto(dados.cidade,80,"a cidade")
    const instituicao=texto(dados.instituicao??"",80,"a instituição financeira",true)
    exigir(/[A-Z]/.test(resumir(beneficiario,25)) && /[A-Z]/.test(resumir(cidade,15)),
      "O nome e a cidade precisam conter letras.")
    return {ativo,tipo,chave,beneficiario,cidade,instituicao}
  }

  // BR Code estático. Os campos do QR são ASCII, a chave conserva a caixa exigida pelo DICT.
  function brCode(chave,nome,cidade,valor){
    const campo=(id,s)=>id+String(s.length).padStart(2,"0")+s
    const dados="000201"+campo("26",campo("00","br.gov.bcb.pix")+campo("01",chave))
      +"520400005303986"+(valor?campo("54",valor):"")+"5802BR"+campo("59",nome)+campo("60",cidade)
      +"62070503***6304"
    let crc=0xffff
    for(const c of dados){
      crc^=c.charCodeAt(0)<<8
      for(let i=0;i<8;i++) crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff
    }
    return dados+crc.toString(16).toUpperCase().padStart(4,"0")
  }

  // QR em modo byte, versão 10-M. Os 213 bytes comportam até a chave de 77 caracteres.
  // Tamanho fixo para manter a mesma escala no celular. Nenhuma chave vai para serviços de imagem.
  function matrizPix(payload){
    if(!/^[\x20-\x7e]{1,213}$/.test(payload)) throw Error("Tamanho do QR inválido")
    const bits=(n,t)=>n.toString(2).padStart(t,"0")
    const mensagem="0100"+bits(payload.length,16)+Array.from(payload,c=>bits(c.charCodeAt(0),8)).join("")+"0000"
    const bytes=mensagem.match(/.{8}/g).map(b=>parseInt(b,2))
    for(let i=0;bytes.length<216;i++) bytes.push(i%2?17:236)
    // Reed-Solomon do padrão QR, cinco blocos, cada um com 26 bytes de correção.
    function produto(a,b){
      let r=0
      while(b){
        if(b&1) r^=a
        a=(a<<1)^((a&128)?0x11d:0)
        b>>=1
      }
      return r
    }
    const gerador=Array(26).fill(0)
    gerador[25]=1
    for(let i=0,raiz=1;i<26;i++,raiz=produto(raiz,2)){
      for(let k=0;k<26;k++) gerador[k]=produto(gerador[k],raiz)^(gerador[k+1]||0)
    }
    const blocos=[43,43,43,43,44].map(n=>bytes.splice(0,n))
    const paridade=blocos.map(bloco=>{
      const resto=Array(26).fill(0)
      for(const b of bloco){
        const fator=resto.shift()^b
        resto.push(0)
        for(let i=0;i<26;i++) resto[i]^=produto(gerador[i],fator)
      }
      return resto
    })
    let fluxo=""
    for(const grupo of [blocos,paridade]){
      for(let i=0;i<grupo[4].length;i++) for(const b of grupo) if(i<b.length) fluxo+=bits(b[i],8)
    }
    const n=57, base=Array.from({length:n},()=>Array(n).fill(null))
    for(let i=0;i<n;i++) base[6][i]=base[i][6]=+(i%2===0)
    function alvo(x,y,r){
      for(let a=-r;a<=r;a++) for(let b=-r;b<=r;b++){
        const d=Math.max(Math.abs(a),Math.abs(b))
        if(base[y+a] && x+b>=0 && x+b<n)
          base[y+a][x+b]=+(r===4?d!==2&&d!==4:d!==1)
      }
    }
    for(const [x,y] of [[3,3],[53,3],[3,53]]) alvo(x,y,4)
    for(const [x,y] of [[28,6],[6,28],[28,28],[50,28],[28,50],[50,50]]) alvo(x,y,2)
    // Informação de versão BCH(18,6) para a versão 10.
    for(let i=0;i<18;i++) base[Math.floor(i/3)][46+i%3]=base[46+i%3][Math.floor(i/3)]=(0x0a4d3>>i)&1
    const mascaras=[
      (x,y)=>(x+y)%2,(x,y)=>y%2,(x,y)=>x%3,(x,y)=>(x+y)%3,
      (x,y)=>(Math.floor(y/2)+Math.floor(x/3))%2,(x,y)=>x*y%2+x*y%3,
      (x,y)=>(x*y%2+x*y%3)%2,(x,y)=>((x+y)%2+x*y%3)%2
    ]
    function penalidade(m){
      let custo=0,escuros=0
      function linha(s){
        for(const t of s.match(/0{5,}|1{5,}/g)||[]) custo+=t.length-2
        custo+=40*(s.match(/(?=10111010000|00001011101)/g)||[]).length
      }
      for(let y=0;y<n;y++){
        linha(m[y].join(""))
        linha(m.map(f=>f[y]).join(""))
        for(let x=0;x<n;x++){
          const v=m[y][x]
          escuros+=v
          if(x&&y&&v===m[y-1][x]&&v===m[y][x-1]&&v===m[y-1][x-1]) custo+=3
        }
      }
      return custo+10*Math.floor(Math.abs(escuros*20/(n*n)-10))
    }
    let melhor,custo=Infinity
    mascaras.forEach((mascara,id)=>{
      const m=base.map(f=>f.slice())
      let resto=id
      for(let i=0;i<10;i++) resto=(resto<<1)^((resto&512)?0x537:0)
      const formato=((id<<10)|resto)^0x5412
      for(let i=0;i<15;i++){
        const bit=(formato>>i)&1
        m[i<6?i:i<8?i+1:n-15+i][8]=bit
        m[8][i<8?n-1-i:i===8?7:14-i]=bit
      }
      m[n-8][8]=1
      let k=0,subindo=true
      for(let col=n-1;col>0;col-=2){
        if(col===6) col--
        for(let j=0;j<n;j++){
          const y=subindo?n-1-j:j
          for(let x=col;x>=col-1;x--) if(m[y][x]===null)
            m[y][x]=Number(fluxo[k++])^Number(mascara(x,y)===0)
        }
        subindo=!subindo
      }
      if(k!==fluxo.length) throw Error("Matriz QR inválida")
      const atual=penalidade(m)
      if(atual<custo){custo=atual;melhor=m}
    })
    return melhor.map(f=>f.join("")).join("")
  }



  async function acesso(db,turma,usuario,gravar=false){
    const {rows:[conta]}=await db.query(`SELECT ${valorDoMesSQL()} AS valor_mensalidade,t.nome AS turma,u.nome,
        ${gravar?"u.senha,u.primeiro_acesso":"NULL AS sem_senha"}
      FROM turmas t JOIN syngest_convites.vinculos_ativos ut ON ut.turma_id=t.id
      JOIN usuarios u ON u.id=ut.usuario_id
      WHERE t.id=$1 AND t.tipo_gestao='mensalistas' AND ut.usuario_id=$2 AND ut.perfil='ADMIN'
      ${gravar?"FOR UPDATE OF t FOR SHARE OF u,ut":""}`,[turma,usuario])
    exigir(conta,"Pix disponível apenas para administradores de turmas de mensalistas.",403)
    return conta
  }
  async function ler(db,turma){
    const {rows:[atual]}=await db.query(`SELECT versao,ativo,tipo,chave,beneficiario,cidade,instituicao
      FROM pix_turmas WHERE turma_id=$1`,[turma])
    return atual || {versao:0,ativo:false,tipo:"",chave:"",beneficiario:"",cidade:"",instituicao:""}
  }
  async function painel(db,turma,conta,config){
    const {rows}=await db.query(`SELECT versao,administrador,ativo,alterados,criado_em
      FROM pix_turmas_historico WHERE turma_id=$1 ORDER BY versao DESC LIMIT 10`,[turma])
    return {config,turma:conta.turma,valor:conta.valor_mensalidade,historico:rows}
  }
  async function conferirSenha(usuario,senha){
    exigir(typeof senha==="string" && senha.length>0 && senha.length<=256,"Informe sua senha do SYNGEST.")
    const agora=Date.now()
    for(const [id,t] of falhas) if(t.ate<=agora) falhas.delete(id)
    const limite=falhas.get(usuario) || {qtd:0,ate:agora+300000}
    exigir(limite.qtd<5,"Muitas tentativas. Aguarde cinco minutos antes de tentar novamente.",429)
    limite.qtd++
    falhas.set(usuario,limite)
    const {rows:[conta]}=await pool.query("SELECT senha,primeiro_acesso FROM usuarios WHERE id=$1",[usuario])
    const ok=conta?.senha && !conta.primeiro_acesso && await bcrypt.compare(senha,conta.senha)
    exigir(ok,"Senha do SYNGEST incorreta. Confira e tente novamente.",403)
    falhas.delete(usuario)
    return conta.senha
  }
  async function salvar(turma,usuario,dados){
    const novo=validar(dados)
    exigir(Number.isInteger(dados.versao) && dados.versao>=0,"Reabra a configuração para salvar.",409)
    const hash=await conferirSenha(usuario,dados.senha)
    const db=await pool.connect()
    try {
      await db.query("BEGIN")
      const conta=await acesso(db,turma,usuario,true)
      exigir(!conta.primeiro_acesso && conta.senha===hash,"Sua senha mudou. Entre novamente.",403)
      const atual=await ler(db,turma)
      exigir(atual.versao===dados.versao,"Outro administrador alterou o Pix. Recarregue antes de editar.",409)
      exigir(!novo.ativo || Number(conta.valor_mensalidade)>0,"Defina a mensalidade antes de ativar o Pix.")
      const alterados=campos.filter(c=>atual[c]!==novo[c])
      if(alterados.length){
        const {rows:[registro]}=await db.query(`INSERT INTO pix_turmas AS p
            (turma_id,ativo,tipo,chave,beneficiario,cidade,instituicao)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT(turma_id) DO UPDATE SET ativo=EXCLUDED.ativo,tipo=EXCLUDED.tipo,
              chave=EXCLUDED.chave,beneficiario=EXCLUDED.beneficiario,cidade=EXCLUDED.cidade,
              instituicao=EXCLUDED.instituicao,versao=p.versao+1,atualizado_em=now()
            RETURNING versao`,[turma,...campos.map(c=>novo[c])])
        // Não registrar senha, QR, conteúdo de chaves ou documentos no histórico.
        await db.query(`INSERT INTO pix_turmas_historico
          (turma_id,versao,usuario_id,administrador,ativo,alterados) VALUES($1,$2,$3,$4,$5,$6)`,
          [turma,registro.versao,usuario,conta.nome||"Administrador",novo.ativo,alterados])
      }
      const resposta=await painel(db,turma,conta,await ler(db,turma))
      await db.query("COMMIT")
      return resposta
    } catch(e){
      await db.query("ROLLBACK").catch(()=>{})
      throw e
    } finally {db.release()}
  }
  const responder=acao=>async(req,res)=>{
    try {
      const turma=Number(req.params.turmaId),usuario=req.usuario.id
      const conta=await acesso(pool,turma,usuario)
      res.json(await acao(turma,usuario,conta,req.body||{}))
    } catch(e){
      if(e.statusPix) return res.status(e.statusPix).json({erro:e.message})
      console.error("Falha na configuração Pix",e.code)
      res.status(500).json({erro:"Não foi possível concluir a operação do Pix. Recarregue para conferir."})
    }
  }
  app.get(rota,...acessoAdminTurma,responder(async(t,u,conta)=>painel(pool,t,conta,await ler(pool,t))))
  app.put(rota,...acessoAdminTurma,responder((t,u,conta,d)=>salvar(t,u,d)))
  app.post(rota+"/previa",...acessoAdminTurma,responder((t,u,conta,d)=>{
    const pix=validar(d)
    const valor=Number(conta.valor_mensalidade)
    exigir(valor>0 && valor<=9999999.99,"Defina um valor válido na aba Mensalidades antes de gerar a prévia.")
    const {nome,cidade,matriz}=gerarCodigo(pix,valor)
    return {nome,cidade,valor,matriz,chave:pix.chave}
  }))

  function gerarCodigo(pix,valor){
    const nome=resumir(pix.beneficiario,25),cidade=resumir(pix.cidade,15)
    const codigo=brCode(pix.chave,nome,cidade,valor.toFixed(2))
    return {nome,cidade,codigo,matriz:matrizPix(codigo)}
  }

  // Somente leitura. O recebimento continua a ser lançado pelo administrador no Financeiro.
  app.post("/meu-painel/:turmaId/mensalidades/pix",verificarToken,verificarAcessoTurma,async(req,res)=>{
    try {
      const d=await mensalidadeDoAtleta(req,true)
      exigir(d,"Pix disponível somente para atletas ativos de turmas de mensalistas.",403)
      exigir(d.pix_versao,"Pix indisponível para a mensalidade atual. Confira o painel.",409)
      const valor=Number(d.valor_mensalidade)
      // Os dados recebidos só servem para detectar uma tela desatualizada.
      exigir(req.body?.referencia===d.referencia && req.body?.versao===d.pix_versao && req.body?.valor===valor,
        "A cobrança mudou. Confira a mensalidade atual antes de gerar outro código.",409)
      const pix=validar({...d,ativo:true})
      const {codigo,matriz}=gerarCodigo(pix,valor)
      res.json({referencia:d.referencia,versao:d.pix_versao,valor,turma:d.turma,
        beneficiario:pix.beneficiario,instituicao:pix.instituicao,codigo,matriz})
    } catch(e){
      if(e.statusPix===403 || e.statusPix===409) return res.status(e.statusPix).json({erro:e.message})
      console.error("Falha ao preparar Pix da mensalidade",e.code)
      res.status(500).json({erro:"Não foi possível gerar o Pix. Consulte o administrador da turma."})
    }
  })
  return matrizPix // A instalação também usa o gerador QR local.
}
const matrizQr=instalarPixTurma()



app.get(
  "/pagamentos/:turmaId", ...acessoAdminTurma, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT p.*, COALESCE(p.ano_referencia,EXTRACT(YEAR FROM p.data)::int) AS ano FROM pagamentos p JOIN turmas t ON t.id=p.turma_id WHERE p.turma_id=$1 AND t.tipo_gestao='mensalistas'",
      [req.params.turmaId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ erro: err.message })
  }
})

// Comprovantes privados. A imagem só existe durante a análise, sem URL pública.
function validarConfirmacao(ok,mensagem,status=409){
  if(!ok) throw Object.assign(new Error(mensagem),{statusConfirmacao:status})
}
function falhaConfirmacao(res,e){
  if(erroMesFechado(res,e)) return
  if(e.statusConfirmacao) return res.status(e.statusConfirmacao).json({erro:e.message})
  if(e.code==="23505") return res.status(409).json({erro:"Já existe uma solicitação ou baixa para este mês. Atualize o painel."})
  console.error("Falha na conferência de mensalidades",e.code)
  res.status(500).json({erro:"Não foi possível concluir a operação. Atualize a tela e confira a situação antes de repetir."})
}

async function transacaoMensalidade(operacao){
  const db=await pool.connect()
  try {
    await db.query("BEGIN")
    const resultado=await operacao(db)
    await db.query("COMMIT")
    return resultado
  }catch(e){
    await db.query("ROLLBACK").catch(()=>{})
    throw e
  }finally{db.release()}
}

// O mesmo bloqueio serializa envio, baixa manual e aprovação para este atleta.
async function cobrarAtleta(db,turma,atleta){
  const {rows:[j]}=await db.query(`
    SELECT j.nome,j.mensalista_isento,
      to_char(GREATEST(j.data_cadastro::date,j.cobranca_desde),'YYYY-MM') AS inicio,
      (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS hoje
    FROM jogadores j JOIN turmas t ON t.id=j.turma_id
    WHERE j.id=$1 AND j.turma_id=$2 AND j.status='ativo' AND t.tipo_gestao='mensalistas'
    FOR UPDATE OF j FOR SHARE OF t`,[atleta,turma])
  validarConfirmacao(j,"Selecione um atleta ativo desta turma de mensalistas.",400)
  return j
}

async function lancarMensalidade(db,{jogador_id,mes,turma_id,valor,ano_referencia},conferencia=null){
  const numero=mesesCobranca.indexOf(mes)+1
  validarConfirmacao(idElencoValido(jogador_id) && numero,"Informe o jogador e o mês do pagamento.",400)
  const j=await cobrarAtleta(db,turma_id,jogador_id)
  const corrente=Number(j.hoje.slice(0,4)), ano=ano_referencia===undefined ? corrente : ano_referencia
  validarConfirmacao(Number.isInteger(ano) && ano>=1000 && ano<=corrente,"Ano de referência inválido.",400)
  const referencia=ano+"-"+String(numero).padStart(2,"0")
  validarConfirmacao(!j.mensalista_isento && j.inicio && referencia>=j.inicio,"Não há cobrança para este jogador no mês escolhido.")
  const pausa=await db.query("SELECT 1 FROM meses_sem_cobranca WHERE turma_id=$1 AND referencia=$2::date",[turma_id,referencia+"-01"])
  validarConfirmacao(!pausa.rowCount,"Não há cobrança de mensalidade para a turma neste mês.")
  // Consultar após obter a trava inclui mudanças feitas enquanto o lançamento aguardava.
  const {rows:[preco]}=await db.query(`SELECT ${valorDoMesSQL("$2::date")} AS valor
    FROM turmas t WHERE t.id=$1`,[turma_id,referencia+"-01"])
  validarConfirmacao(Number(preco.valor)>0,"Salve a mensalidade nas configurações da turma.")
  validarConfirmacao(valor===Number(preco.valor),"O valor deste mês mudou. Atualize o Financeiro antes de registrar a baixa.")
  const existe=await db.query(`SELECT 1 FROM pagamentos WHERE turma_id=$1 AND jogador_id=$2
    AND mes=$3 AND COALESCE(ano_referencia,EXTRACT(YEAR FROM data)::int)=$4`,[turma_id,jogador_id,mes,ano])
  validarConfirmacao(!existe.rowCount,"Esse jogador já pagou a mensalidade de "+mes+" de "+ano+".")
  if(!conferencia){
    const pendente=await db.query(`SELECT 1 FROM syngest_financeiro.confirmacoes
      WHERE turma_id=$1 AND jogador_id=$2 AND referencia=$3 AND situacao='pendente'`,[turma_id,jogador_id,referencia+"-01"])
    validarConfirmacao(!pendente.rowCount,"Já existe um comprovante para este mês. Confira em Pagamentos pendentes de confirmação.")
  }
  const data=conferencia ? conferencia.data : j.hoje
  if(conferencia) validarConfirmacao(typeof data==="string" && /^\d{4}-\d{2}-\d{2}$/.test(data) && data>="1000-01-01" && data<=j.hoje
    && Number.isFinite(Date.parse(data)) && new Date(data).toISOString().slice(0,10)===data,"Confira a data de recebimento.",400)
  const {rows:[p]}=await db.query(`INSERT INTO pagamentos (jogador_id,jogador_nome,mes,valor,data,turma_id,ano_referencia)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[jogador_id,j.nome,mes,valor,data,turma_id,ano])
  await reverFilas(db,turma_id,jogador_id)
  return p.id
}

app.post("/pagamentos", verificarToken, async (req,res)=>{
  try {
    const dados=req.body || {}
    validarConfirmacao(await administraTurma(req.usuario.id,dados.turma_id),"Sem permissão",403)
    await transacaoMensalidade(db=>lancarMensalidade(db,dados))
    res.json({ok:true})
  }catch(e){falhaConfirmacao(res,e)}
})

const receberComprovante=express.raw({type:["image/jpeg","image/png","image/webp"],limit:"5mb",inflate:false})
async function imagemComprovante(req){
  const b=req.body
  validarConfirmacao(Buffer.isBuffer(b) && b.length>0,"Anexe uma foto ou captura de tela em JPG, PNG ou WebP.",415)
  const tipo=req.get("Content-Type").split(";")[0].toLowerCase()
  const formato=b.subarray(0,3).toString("hex")==="ffd8ff" ? "jpeg"
    : b.subarray(0,8).toString("hex")==="89504e470d0a1a0a" ? "png"
    : b.toString("latin1",0,4)==="RIFF" && b.toString("latin1",8,12)==="WEBP" ? "webp" : ""
  validarConfirmacao(formato && tipo==="image/"+formato,"O conteúdo não corresponde ao formato da imagem.",415)
  try {
    const src=sharp(b,{limitInputPixels:24000000,failOn:"warning"})
    const info=await src.metadata()
    validarConfirmacao(info.format===formato && (info.pages||1)===1,"Use uma imagem estática do comprovante.",415)
    const saida=await src.rotate().resize({width:2000,height:2600,fit:"inside",withoutEnlargement:true}).webp({quality:88}).toBuffer()
    validarConfirmacao(saida.length<=1572864,"Envie uma captura de tela menor do comprovante.",413)
    return saida
  }catch(e){
    if(e.statusConfirmacao) throw e
    validarConfirmacao(false,"Não foi possível ler a imagem. Use uma captura de tela legível.",400)
  }
}

app.post("/meu-painel/:turmaId/mensalidades/comprovante",verificarToken,verificarAcessoTurma,
  (req,res,next)=>{
    if(!req.usuarioTurma.jogador_id) return res.status(403).json({erro:"Vincule um atleta para enviar o comprovante."})
    receberComprovante(req,res,e=>{
      if(!e) return next()
      res.status(e.status===413?413:400).json({erro:"Envie uma imagem de até 5 MB."})
    })
  },async(req,res)=>{
    try {
      const turma=Number(req.params.turmaId), atleta=req.usuarioTurma.jogador_id
      const conferir=d=>{
        validarConfirmacao(d,"Disponível somente para atletas ativos desta turma de mensalistas.",403)
        validarConfirmacao(d.pix_versao && d.referencia===req.query.referencia && Number(d.valor_mensalidade)===Number(req.query.valor)
          && d.pix_versao===Number(req.query.versao),"A cobrança mudou ou já recebeu um comprovante. Confira o painel.")
      }
      conferir(await mensalidadeDoAtleta(req))
      const imagem=await imagemComprovante(req)
      await transacaoMensalidade(async db=>{
        await cobrarAtleta(db,turma,atleta)
        const vinculo=await db.query(`SELECT 1 FROM syngest_convites.vinculos_ativos WHERE id=$1 AND usuario_id=$2 AND turma_id=$3
          AND jogador_id=$4 AND perfil IN ('ADMIN','JOGADOR') FOR SHARE`,[req.usuarioTurma.id,req.usuario.id,turma,atleta])
        validarConfirmacao(vinculo.rowCount,"Vínculo alterado. Entre novamente.",403)
        const admin=await db.query("SELECT 1 FROM syngest_convites.vinculos_ativos WHERE turma_id=$1 AND perfil='ADMIN' LIMIT 1 FOR SHARE",[turma])
        validarConfirmacao(admin.rowCount,"Não há administrador nesta turma para conferir o comprovante. Consulte o responsável.")
        await db.query("SELECT 1 FROM pix_turmas WHERE turma_id=$1 FOR SHARE",[turma])
        const d=await mensalidadeDoAtleta(req,false,db)
        conferir(d)
        await db.query(`INSERT INTO syngest_financeiro.confirmacoes
          (turma_id,jogador_id,enviado_por,referencia,valor,imagem) VALUES ($1,$2,$3,$4,$5,$6)`,
          [turma,atleta,req.usuario.id,d.referencia+"-01",d.valor_mensalidade,imagem])
      })
      res.status(201).json({ok:true})
    }catch(e){falhaConfirmacao(res,e)}
  })

const rotaConfirmacoes="/turmas/:turmaId/confirmacoes"
const origemConfirmacao=` FROM syngest_financeiro.confirmacoes c
  JOIN turmas t ON t.id=c.turma_id AND t.tipo_gestao='mensalistas'
  JOIN jogadores j ON j.turma_id=c.turma_id AND j.id=c.jogador_id
  JOIN syngest_convites.vinculos_ativos adm ON adm.turma_id=c.turma_id AND adm.usuario_id=$2 AND adm.perfil='ADMIN'
  WHERE c.turma_id=$1 AND c.situacao='pendente'`
app.get(rotaConfirmacoes,...acessoAdminTurma,async(req,res)=>{
  try {
    const {rows}=await pool.query(`SELECT c.id,j.nome,c.valor,to_char(c.referencia,'YYYY-MM') AS referencia,
      c.enviado_em,(c.enviado_em AT TIME ZONE 'America/Sao_Paulo')::date::text AS dia,
      (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS hoje
      ${origemConfirmacao} ORDER BY c.enviado_em,c.id`,[req.params.turmaId,req.usuario.id])
    res.json(rows)
  }catch(e){falhaConfirmacao(res,e)}
})
function alvoConfirmacao(req){
  const id=Number(req.params.id)
  validarConfirmacao(idElencoValido(id) && id<=2147483647,"Comprovante inválido.",400)
  return [Number(req.params.turmaId),req.usuario.id,id]
}
app.get(rotaConfirmacoes+"/:id/imagem",...acessoAdminTurma,async(req,res)=>{
  try {
    const {rows:[c]}=await pool.query(`SELECT c.imagem ${origemConfirmacao} AND c.id=$3`,alvoConfirmacao(req))
    validarConfirmacao(c,"Comprovante indisponível. Atualize a lista.",404)
    res.set("X-Content-Type-Options","nosniff").type("image/webp").send(c.imagem)
  }catch(e){falhaConfirmacao(res,e)}
})
app.post(rotaConfirmacoes+"/:id/decisao",...acessoAdminTurma,async(req,res)=>{
  try {
    const args=alvoConfirmacao(req)
    const {acao,conferido,data}=req.body||{}
    const aprovar=acao==="aprovar"
    const motivo=aprovar ? null : typeof req.body?.motivo==="string" ? req.body.motivo.trim() : ""
    validarConfirmacao(aprovar || acao==="recusar","Escolha uma ação válida.",400)
    validarConfirmacao(aprovar ? conferido===true : motivo.length>0 && motivo.length<=300,
      aprovar ? "Confira o crédito na conta da turma." : "Informe o motivo da recusa em até 300 caracteres.",400)
    await transacaoMensalidade(async db=>{
      const {rows:[c]}=await db.query(`SELECT c.jogador_id,c.turma_id,c.valor,to_char(c.referencia,'YYYY-MM') AS ref
        ${origemConfirmacao} AND c.id=$3 FOR UPDATE OF c FOR SHARE OF adm`,args)
      validarConfirmacao(c,"Solicitação já analisada ou indisponível. Atualize a lista.")
      const pagamento=aprovar ? await lancarMensalidade(db,{
        turma_id:c.turma_id,jogador_id:c.jogador_id,valor:Number(c.valor),
        mes:mesesCobranca[Number(c.ref.slice(5))-1],ano_referencia:Number(c.ref.slice(0,4))
      },{data}) : null
      await db.query(`UPDATE syngest_financeiro.confirmacoes SET situacao=$1,decidido_por=$2,
        decidido_em=clock_timestamp(),motivo=$3,pagamento_id=$4,imagem=NULL WHERE id=$5`,
        [aprovar?"aprovado":"recusado",req.usuario.id,motivo,pagamento,args[2]])
    })
    res.json({ok:true})
  }catch(e){falhaConfirmacao(res,e)}
})


app.delete("/pagamentos/:id", verificarToken, async (req, res) => {
  try {

    const usuarioId = req.usuario.id

    const pagamento = await pool.query(
      `SELECT turma_id
       FROM pagamentos
       WHERE id = $1`,
      [req.params.id]
    )

    if (pagamento.rows.length === 0) {
      return res.status(404).json({
        erro: "Pagamento não encontrado"
      })
    }

    const turmaId = pagamento.rows[0].turma_id

    const pode = await administraTurma(usuarioId, turmaId)

    if(!pode){
      return res.status(403).json({
        erro: "Sem permissão"
      })
    }

    await pool.query(
      "DELETE FROM pagamentos WHERE id=$1",
      [req.params.id]
    )

    res.json({ ok: true })

  } catch (err) {
    if(erroMesFechado(res,err)) return
    console.error("ERRO AO EXCLUIR PAGAMENTO:", err)
    res.status(500).json({
      erro: err.message
    })
  }
})

// Caixa da turma por data efetiva. A competência da mensalidade continua independente.
const rotaCaixa="/turmas/:turmaId/fechamento"
const hojeCaixaSQL="(now() AT TIME ZONE 'America/Sao_Paulo')::date"

function erroMesFechado(res,e){
  if(e?.code!=="P7501") return false
  res.status(409).json({erro:"O mês da movimentação está fechado. Reabra o mês em Financeiro para fazer essa alteração."})
  return true
}

async function resumoCaixa(db,turma,referencia){
  validarConfirmacao(referencia==null || (typeof referencia==="string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(referencia)),
    "Selecione um mês e um ano válidos.",400)
  const {rows:[r]}=await db.query(`
    WITH periodo AS (
      SELECT t.id,t.tipo_gestao,date_trunc('month',${hojeCaixaSQL})::date AS atual,
        COALESCE($2::date,date_trunc('month',${hojeCaixaSQL})::date) AS inicio
      FROM turmas t WHERE t.id=$1
    ), mov AS (
      SELECT 'mensalidade' AS tipo,p.id,p.data,p.valor,
        concat_ws(' · ',COALESCE(NULLIF(p.jogador_nome,''),'Mensalidade'),p.mes||' '||
          COALESCE(p.ano_referencia,EXTRACT(year FROM p.data)::int)) AS descricao
      FROM pagamentos p JOIN periodo t ON p.turma_id=t.id AND t.tipo_gestao='mensalistas'
      UNION ALL
      SELECT 'entrada',r.id,r.data,r.valor,r.descricao FROM receitas r JOIN periodo t ON r.turma_id=t.id
      UNION ALL
      SELECT 'saida',d.id,d.data,d.valor,d.descricao FROM despesas d JOIN periodo t ON d.turma_id=t.id
    ), totais AS (
      SELECT COALESCE(SUM(CASE WHEN tipo='saida' THEN -valor ELSE valor END) FILTER(WHERE data<inicio),0) AS saldo_inicial,
        COALESCE(SUM(valor) FILTER(WHERE data>=inicio AND tipo='mensalidade'),0) AS mensalidades,
        COALESCE(SUM(valor) FILTER(WHERE data>=inicio AND tipo='entrada'),0) AS receitas,
        COALESCE(SUM(valor) FILTER(WHERE data>=inicio AND tipo='saida'),0) AS despesas,
        count(*) FILTER(WHERE data>=inicio)::int AS quantidade,
        count(*) FILTER(WHERE data IS NULL OR valor IS NULL OR valor<>round(valor,2))::int AS inconsistencias,
        COALESCE(jsonb_agg(jsonb_build_object('tipo',tipo,'id',m.id,'data',to_char(data,'DD/MM/YYYY'),
          'descricao',descricao,'valor',valor::text) ORDER BY data DESC,tipo,m.id DESC)
          FILTER(WHERE data>=inicio),'[]'::jsonb) AS itens
      FROM mov m CROSS JOIN periodo WHERE data IS NULL OR data<inicio+interval '1 month'
    )
    SELECT t.id AS turma_id,t.tipo_gestao,to_char(t.inicio,'YYYY-MM') AS referencia,
      to_char(t.atual,'YYYY-MM') AS atual,a.*,a.mensalidades+a.receitas AS entradas,
      a.saldo_inicial+a.mensalidades+a.receitas-a.despesas AS saldo_final,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',h.id::text,'acao',h.acao,
        'administrador',h.administrador,'quando',to_char(h.criado_em AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY "às" HH24:MI'),
        'motivo',h.motivo,'saldo_inicial',h.saldo_inicial::text,'entradas',(h.mensalidades+h.receitas)::text,
        'saldo_final',h.saldo_final::text,'mensalidades',h.mensalidades::text,'receitas',h.receitas::text,
        'despesas',h.despesas::text,'quantidade',h.quantidade) ORDER BY h.id DESC)
        FROM syngest_financeiro.fechamentos h WHERE h.turma_id=t.id AND h.referencia=t.inicio),'[]'::jsonb) AS historico,
      COALESCE((SELECT jsonb_agg(to_char(f.referencia,'YYYY-MM') ORDER BY f.referencia DESC)
        FROM syngest_financeiro.meses_fechados f WHERE f.turma_id=t.id),'[]'::jsonb) AS fechados
    FROM periodo t CROSS JOIN totais a`,[turma,referencia ? referencia+"-01":null])
  validarConfirmacao(r,"Turma indisponível.",404)
  validarConfirmacao(r.referencia<=r.atual,"Escolha o mês atual ou um mês anterior.",400)
  const ultimo=r.historico[0]
  r.fechado=ultimo?.acao==="fechar"
  // A confirmação corresponde exatamente ao mês e aos lançamentos conferidos na prévia.
  r.versao=crypto.createHash("sha256").update(JSON.stringify([r.turma_id,r.referencia,
    ultimo?.id,r.saldo_inicial,r.itens,r.inconsistencias])).digest("hex")
  if(r.fechado){
    r.saldo_recalculado=r.saldo_inicial
    for(const campo of ["saldo_inicial","mensalidades","receitas","despesas","entradas","saldo_final","quantidade"]){
      r[campo]=ultimo[campo]
    }
  }
  return r
}
function erroCaixa(res,e){
  if(e.statusConfirmacao) return res.status(e.statusConfirmacao).json({erro:e.message})
  console.error("Falha ao conferir o fechamento",e.code)
  res.status(500).json({erro:"Não foi possível conferir o caixa. Atualize a consulta antes de tentar novamente."})
}
app.get(rotaCaixa,...acessoAdminTurma,async(req,res)=>{
  try{ res.json(await resumoCaixa(pool,req.params.turmaId,req.query.mes)) }
  catch(e){erroCaixa(res,e)}
})
app.post(rotaCaixa,...acessoAdminTurma,async(req,res)=>{
  const turma=req.params.turmaId
  const {referencia,acao,versao,motivo}=req.body || {}
  try{
    const reabrir=acao==="reabrir"
    validarConfirmacao((reabrir || acao==="fechar") && typeof referencia==="string" && typeof versao==="string",
      "Consulte o mês antes de confirmar a operação.",400)
    validarConfirmacao(!reabrir || (typeof motivo==="string" && motivo.trim() && motivo.trim().length<=500),
      "Informe o motivo da reabertura em até 500 caracteres.",400)
    const resultado=await transacaoMensalidade(async db=>{
      // O banco trava a mesma turma ao gravar, excluir ou alterar uma movimentação.
      // Consultar os totais depois de obter a trava evita fechar uma prévia desatualizada.
      const {rows:[autor]}=await db.query(`SELECT u.id,COALESCE(NULLIF(btrim(u.nome),''),'Administrador '||u.id) AS nome
        FROM turmas t JOIN syngest_convites.vinculos_ativos v ON v.turma_id=t.id JOIN usuarios u ON u.id=v.usuario_id
        WHERE t.id=$1 AND v.id=$2 AND u.id=$3 AND v.perfil='ADMIN' FOR UPDATE OF t FOR SHARE OF v,u`,
        [turma,req.usuarioTurma.id,req.usuario.id])
      validarConfirmacao(autor,"Apenas administradores da turma podem confirmar.",403)
      const r=await resumoCaixa(db,turma,referencia)
      validarConfirmacao(r.fechado===reabrir && r.versao===versao,
        "O caixa mudou desde a consulta. Atualize e confira os lançamentos antes de confirmar.",409)
      validarConfirmacao(reabrir || r.inconsistencias===0,"Revise os lançamentos sem data ou com valor inválido antes de fechar.",409)
      await db.query(`INSERT INTO syngest_financeiro.fechamentos
        (turma_id,referencia,acao,usuario_id,administrador,motivo,saldo_inicial,mensalidades,receitas,despesas,saldo_final,quantidade)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [turma,referencia+"-01",acao,autor.id,autor.nome,reabrir?motivo.trim():null,
         r.saldo_inicial,r.mensalidades,r.receitas,r.despesas,r.saldo_final,r.quantidade])
      return resumoCaixa(db,turma,referencia)
    })
    res.json(resultado)
  }catch(e){erroCaixa(res,e)}
})


// ================= DESPESAS =================
app.get("/despesas/:turmaId", ...acessoAdminTurma, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM despesas WHERE turma_id=$1",
      [req.params.turmaId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ erro: err.message })
  }
})

app.post("/despesas", verificarToken, async (req, res) => {
  try {

    const usuarioId = req.usuario.id

const { descricao, valor, data, turma_id } = req.body

const pode = await administraTurma(usuarioId, turma_id)

if(!pode){
  return res.status(403).json({ erro: "Sem permissão" })
}

    // Novas saídas sem data usam o mesmo relógio das entradas. Clientes antigos enviam ISO em UTC.
    const dia=typeof data==="string" && data.includes("T") && Number.isFinite(Date.parse(data))
      ? new Date(data).toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"}) : data
    if(dia!=null && (typeof dia!=="string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(dia) ||
        !Number.isFinite(Date.parse(dia)) || new Date(dia).toISOString().slice(0,10)!==dia))
      return res.status(400).json({erro:"Informe uma data válida para a saída."})
    if(!/^-?\d{1,15}(\.\d{1,2})?$/.test(String(valor)) || !["number","string"].includes(typeof valor))
      return res.status(400).json({erro:"Informe um valor com até duas casas decimais."})
    await pool.query(
      `INSERT INTO despesas (descricao, valor, data, turma_id)
       VALUES ($1,$2,COALESCE($3::date,${hojeCaixaSQL}),$4)`,
      [descricao, valor, dia, turma_id]
    )

    res.json({ ok: true })

  } catch (err) {
    if(erroMesFechado(res,err)) return
    console.error("ERRO DESPESA:", err)
    res.status(500).json({ erro: err.message })
  }
})

app.delete("/despesas/:id", verificarToken, async (req, res) => {
  try {

    const usuarioId = req.usuario.id

const despesa = await pool.query(
  `SELECT turma_id
   FROM despesas
   WHERE id = $1`,
  [req.params.id]
)

if (despesa.rows.length === 0) {
  return res.status(404).json({
    erro: "Despesa não encontrada"
  })
}

const turmaId = despesa.rows[0].turma_id

const pode = await administraTurma(usuarioId, turmaId)

if(!pode){
  return res.status(403).json({
    erro: "Sem permissão"
  })
}

    await pool.query("DELETE FROM despesas WHERE id=$1", [req.params.id])

    res.json({ ok: true })

  } catch (err) {
    if(erroMesFechado(res,err)) return
    console.error("ERRO DELETE DESPESA:", err)
    res.status(500).json({ erro: err.message })
  }
})

// ================= USUÁRIOS =================
// O administrador gerencia o vínculo local. Os dados da conta são compartilhados.
app.get("/usuarios/:turmaId", ...acessoAdminTurma, async (req, res) => {
  try {
    const lista = await pool.query(`
      SELECT u.id, u.nome, u.email, u.cpf, ut.id AS usuario_turma_id,
             ut.perfil, ut.jogador_id, j.nome AS jogador_nome, a.ultimo_acesso_em,
             CASE WHEN c.estado='aceito' THEN 'ativo'
                  WHEN c.estado='falhou' OR (c.estado='enviando' AND c.gerado_em<now()-interval '1 minute') THEN 'falhou'
                  WHEN c.expira_em<=now() THEN 'expirado'
                  WHEN c.estado='enviando' THEN 'enviando'
                  WHEN c.estado='enviado' THEN 'pendente'
                  WHEN u.primeiro_acesso AND u.senha IS NULL THEN 'inicial'
                  ELSE 'ativo' END AS situacao, c.expira_em AS convite_ate
      FROM usuarios_turmas ut JOIN usuarios u ON u.id = ut.usuario_id
      LEFT JOIN syngest_convites.convites c ON c.vinculo_id=ut.id
      LEFT JOIN syngest_convites.acessos a ON a.vinculo_id=ut.id
      LEFT JOIN jogadores j ON j.id = ut.jogador_id AND j.turma_id = ut.turma_id
      WHERE ut.turma_id = $1 ORDER BY u.nome, ut.id`, [req.params.turmaId])
    // Um vínculo novo não deve revelar outro identificador completo da conta.
    res.json(lista.rows.map(u => {
      const email = emailConta(u.email)
      const cpf = limparCpfConta(u.cpf)
      return {...u, email:email ? email.slice(0,2)+"•••"+(email.includes("@") ? email.slice(email.indexOf("@")) : "") : null,
        cpf:cpf ? "•••.•••.•••-"+cpf.slice(-2) : null}
    }))
  } catch {
    res.status(500).json({erro:"Não foi possível listar os usuários da turma."})
  }
})

function exigirCadastro(condicao, erro, status = 400, codigo) {
  if (!condicao) throw Object.assign(new Error(erro), {statusVinculo:status, codigo})
}

function dadosDeAcesso(dados) {
  const nome = String(dados.nome || "").trim()
  const cpf = limparCpfConta(dados.cpf)
  const email = emailConta(dados.email)
  exigirCadastro(!dados.cpf || (/^[\d.\s-]+$/.test(dados.cpf) && cpf.length===11), "Informe os 11 dígitos do CPF.")
  exigirCadastro(!email || (email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)), "Informe um e-mail válido.")
  exigirCadastro(cpf || email, "Informe o e-mail ou CPF da conta.")
  return {nome,email,cpf}
}

function conferirIdentidade(conta, dados) {
  const cpf = limparCpfConta(conta.cpf)
  const email = emailConta(conta.email)
  const mesmo = (cpf && cpf===dados.cpf) || (email && email===dados.email)
  const conflito = (cpf && dados.cpf && cpf!==dados.cpf) || (email && dados.email && email!==dados.email)
  exigirCadastro(mesmo && !conflito, "Os dados não conferem com a mesma conta. Confira o e-mail e o CPF.",409)
}

async function identificarConta(db, dados, modo) {
  const {nome,cpf,email} = dados
  const resultado = await db.query(`SELECT id, cpf, email FROM usuarios
    WHERE ($1 <> '' AND lower(btrim(email)) = $1)
       OR ($2 <> '' AND regexp_replace(cpf::text, '[^0-9]', '', 'g') = $2)
    ORDER BY id FOR UPDATE`, [email,cpf])
  exigirCadastro(resultado.rowCount <= 1,"Há mais de uma conta para os dados informados. Confira o e-mail e o CPF.",409)
  if (resultado.rowCount) {
    const conta = resultado.rows[0]
    conferirIdentidade(conta,dados)
    exigirCadastro(modo==="vincular","Já existe uma conta. Selecione “Vincular conta existente” para usar o mesmo login.",409,"CONTA_EXISTENTE")
    return conta.id
  }
  exigirCadastro(modo==="criar","Conta não encontrada. Confira os dados ou escolha “Criar conta”.",404)
  exigirCadastro(nome && nome.length<=120 && !/[<>\u0000-\u001f]/.test(nome),"Informe o nome da pessoa.")
  const criada = await db.query(`INSERT INTO usuarios (nome,email,cpf,senha,primeiro_acesso)
    VALUES ($1,$2,$3,NULL,true) RETURNING id`, [nome,email || null,cpf || null])
  return criada.rows[0].id
}

async function gravarVinculo(db,req) {
  const turma = Number(req.params.turmaId)
  const autor = Number(req.usuario.id)
  const id = Number(req.params.vinculoId)
  const dados = req.body || {}
  const perfil = dados.perfil
  const criar = req.method==="POST"
  // Serializa gravações de identidade, inclusive quando duas turmas cadastram o mesmo CPF.
  await db.query("SELECT pg_advisory_xact_lock(71291,4023)")
  exigirCadastro(await administraTurma(autor,turma,db),"Apenas administradores desta turma podem alterar acessos.",403)
  let atual
  if (!criar) {
    exigirCadastro(idElencoValido(id),"Vínculo inválido.")
    const alvo = await db.query(`SELECT ut.usuario_id, ut.jogador_id, ut.perfil, u.email, u.cpf
      FROM usuarios_turmas ut JOIN usuarios u ON u.id=ut.usuario_id
      WHERE ut.id=$1 AND ut.turma_id=$2 FOR UPDATE OF ut`,[id,turma])
    atual = alvo.rows[0]
    exigirCadastro(atual,"Vínculo não encontrado nesta turma.",404)
    if (Number(atual.usuario_id)===autor) {
      // O próprio administrador só pode ajustar o atleta, mantendo seu acesso.
      exigirCadastro(req.method==="PUT" && atual.perfil==="ADMIN" && perfil==="ADMIN" &&
        Object.hasOwn(dados,"jogador_id"),"Você não pode remover ou rebaixar o próprio acesso.",403)
    }
    if (req.method==="DELETE") {
      await db.query("DELETE FROM permissoes WHERE usuario_turma_id=$1",[id])
      await db.query("DELETE FROM usuarios_turmas WHERE id=$1 AND turma_id=$2",[id,turma])
      return {ok:true}
    }
  }

  exigirCadastro(["ADMIN","JOGADOR"].includes(perfil),"Escolha o perfil nesta turma.")
  let atleta = null
  // Ao promover um jogador, mantenha o vínculo. Só um null explícito o retira.
  const selecionado = dados.jogador_id === undefined ? atual?.jogador_id : dados.jogador_id
  if (perfil==="JOGADOR" || selecionado != null) {
    const jogadorId = Number(selecionado)
    exigirCadastro(idElencoValido(jogadorId),"Selecione um atleta da turma.")
    const lista = await db.query(`SELECT id,nome,email,cpf FROM jogadores
      WHERE turma_id=$1 AND id=$2 AND status='ativo' FOR UPDATE`,[turma,jogadorId])
    atleta = lista.rows[0]
    exigirCadastro(atleta,"Selecione um atleta ativo desta turma.")
    exigirCadastro(limparCpfConta(atleta.cpf) || emailConta(atleta.email),
      "Informe o CPF ou e-mail no cadastro do atleta antes de vinculá-lo.")
    const ocupado = await db.query(`SELECT 1 FROM usuarios_turmas
      WHERE turma_id=$1 AND jogador_id=$2 AND id<>$3`,[turma,jogadorId,criar ? 0 : id])
    exigirCadastro(!ocupado.rowCount,"O atleta já tem uma conta vinculada nesta turma.",409)
  }

  if (criar) {
    const modo = dados.modo ?? "criar"
    exigirCadastro(["criar","vincular"].includes(modo),"Escolha como adicionar a conta.")
    // A conta de quem joga é identificada pelos dados do atleta da turma.
    const identificacao = dadosDeAcesso(atleta || dados)
    if (atleta && (dados.email || dados.cpf)) conferirIdentidade(identificacao, dadosDeAcesso(dados))
    const usuario = await identificarConta(db,identificacao,modo)
    const existente = await db.query("SELECT 1 FROM usuarios_turmas WHERE usuario_id=$1 AND turma_id=$2",[usuario,turma])
    exigirCadastro(!existente.rowCount,"A conta já tem acesso a esta turma. Use Editar perfil.",409)
    const novo = await db.query(`INSERT INTO usuarios_turmas (usuario_id,turma_id,perfil,jogador_id)
      VALUES ($1,$2,$3,$4) RETURNING id`,[usuario,turma,perfil,atleta?.id ?? null])
    return {ok:true,usuarioId:usuario,usuario_turma_id:novo.rows[0].id}
  }

  if (atleta) conferirIdentidade(atual, dadosDeAcesso(atleta))
  await db.query(`UPDATE usuarios_turmas SET perfil=$1,jogador_id=$2
    WHERE id=$3 AND turma_id=$4`,[perfil,atleta?.id ?? null,id,turma])
  return {ok:true, jogador_id:atleta?.id ?? null}
}

async function salvarAcesso(req,res) {
  let db
  try {
    db=await pool.connect()
    const resultado=await gravarVinculo(db,req)
    const criar=req.method==="POST"
    const envio=criar ? await convites.reservar(db,resultado.usuario_turma_id,Number(req.params.turmaId)) : null
    await db.query("COMMIT")
    db.release()
    db=null
    if(criar) resultado.convite=await convites.entregar(envio)
    res.status(criar?201:200).json(resultado)
  } catch (erro) {
    if (db) await db.query("ROLLBACK").catch(()=>{})
    if (erro.statusVinculo) return res.status(erro.statusVinculo).json({erro:erro.message,codigo:erro.codigo})
    if (erro.code==="23505") return res.status(409).json({erro:"Conta ou vínculo já cadastrado. Confira os dados."})
    console.error("Falha ao salvar vínculo",erro.code)
    res.status(500).json({erro:"Não foi possível salvar o acesso nesta turma."})
  } finally {
    db?.release()
  }
}

app.post("/usuarios/:turmaId", ...acessoAdminTurma, salvarAcesso)
app.put("/usuarios/:turmaId/:vinculoId", ...acessoAdminTurma, salvarAcesso)
app.delete("/usuarios/:turmaId/:vinculoId", ...acessoAdminTurma, salvarAcesso)


// Convites de acesso por vínculo. O navegador nunca escolhe destinatário, URL nem perfil.
const convites = (() => {
  const appURL = "https://sistema-futebol-front.onrender.com/"
  const instalar = appURL+"#instalar"
  const resumo = texto => crypto.createHash("sha256").update(texto).digest()
  const identidade = u => resumo(JSON.stringify([u.usuario_id,u.turma_id,emailConta(u.email)]))
  const valido = email => email && email.length<=254 && /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(email)
  const limpar = x => String(x||"").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,120)
  const html = x => limpar(x).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
  const invalido = "Convite inválido, vencido ou já utilizado. Entre com sua conta ou peça um novo convite ao administrador."
  const origem = (extra='') => `SELECT ${extra} v.id, v.usuario_id, v.turma_id, v.perfil, v.jogador_id, t.nome AS turma,
    u.nome, u.email, u.primeiro_acesso, u.senha IS NOT NULL AS possui_senha, j.status AS atleta
    FROM public.usuarios_turmas v JOIN public.usuarios u ON u.id=v.usuario_id
    JOIN public.turmas t ON t.id=v.turma_id
    LEFT JOIN public.jogadores j ON j.id=v.jogador_id AND j.turma_id=v.turma_id `
  const disponivel = u => !!u && (u.jogador_id ? u.atleta==="ativo" : u.perfil==="ADMIN")
  const novo = u => !!u.primeiro_acesso && !u.possui_senha

  async function reservar(db,id,turma,reenvio=false) {
    const {rows:[u]}=await db.query(origem()+` WHERE v.id=$1 AND v.turma_id=$2 FOR UPDATE OF v,u`,[id,turma])
    exigirCadastro(disponivel(u),"Confira o vínculo e o cadastro do atleta ativo nesta turma.",404)
    const email=emailConta(u.email)
    if(!email && !reenvio) return null // Mantém o acesso de cadastros somente por CPF.
    exigirCadastro(valido(email),"Confira o e-mail da conta antes de convidar.")
    if(reenvio){
      const {rows:[antes]}=await db.query(`SELECT estado FROM syngest_convites.convites
        WHERE vinculo_id=$1 FOR UPDATE`,[id])
      exigirCadastro(antes ? antes.estado!=="aceito" : novo(u),"Esse vínculo já está ativo.",409)
    }
    const codigo=crypto.randomBytes(32).toString("hex")
    const hash=resumo(codigo)
    const gravado=await db.query(`INSERT INTO syngest_convites.convites AS c
      (vinculo_id,token_hash,destino_hash,estado) VALUES ($1,$2,$3,'enviando')
      ON CONFLICT(vinculo_id) DO UPDATE SET token_hash=excluded.token_hash,
        destino_hash=excluded.destino_hash,estado='enviando',gerado_em=now(),expira_em=excluded.expira_em,
        inicio_janela=CASE WHEN c.inicio_janela<=now()-interval '1 hour' THEN now() ELSE c.inicio_janela END,
        envios=CASE WHEN c.inicio_janela<=now()-interval '1 hour' THEN 1 ELSE c.envios+1 END
      WHERE c.estado<>'aceito' AND c.gerado_em<=now()-interval '1 minute'
        AND (c.envios<4 OR c.inicio_janela<=now()-interval '1 hour')`,[id,hash,identidade(u)])
    exigirCadastro(gravado.rowCount===1,"Aguarde um minuto entre envios. O limite é de quatro por hora.",429)
    return {id,hash,codigo,email,primeiro:novo(u),nome:u.nome,turma:u.turma,turmaId:turma}
  }

  async function mensagem(p){
    const nome=limpar(p.nome).split(/\s+/)[0] || "jogador"
    const turma=limpar(p.turma)
    const link=appURL+"#convite="+p.codigo
    const acao=p.primeiro?"Ativar minha conta":"Aceitar convite"
    const orientacao=p.primeiro?"Crie sua senha para acessar a turma.":"Use a senha que você já tem no SYNGEST."
    const attachments=[]
    try {
      const {rows:[clube]}=await pool.query("SELECT escudo FROM public.escudos_turmas WHERE turma_id=$1",[p.turmaId])
      if(clube?.escudo){
        const png=await sharp(clube.escudo,{limitInputPixels:16000000}).resize(128,128,{fit:"contain",background:"#ffffff"}).png().toBuffer()
        attachments.push({filename:"escudo.png",content:png.toString("base64"),content_id:"escudo-equipe"})
      }
    } catch { /* Turmas sem escudo usam o nome. */ }
    const escudo=attachments.length?'<img src="cid:escudo-equipe" width="64" height="64" alt="" style="display:block;margin:0 auto 12px;border-radius:12px">':""
    const corpo=`<div lang="pt-BR" style="background:#f1f5f9;padding:24px 10px;font:16px/1.55 Arial,sans-serif;color:#13233f">
      <div style="max-width:512px;margin:auto;background:white;border-radius:16px;overflow:hidden">
        <div style="text-align:center;background:#102c5c;color:white;padding:26px 16px">${escudo}
          <b style="color:#93c5fd;letter-spacing:2px;font-size:13px">SYNGEST</b>
          <div style="font-size:22px;font-weight:bold;overflow-wrap:anywhere">${html(turma)}</div></div>
        <div style="padding:20px 24px 26px">
          <h2 style="font-size:21px;margin:0">Olá, ${html(nome)}!</h2>
          <p>Você recebeu um convite para participar de <b>${html(turma)}</b>. ${orientacao}</p>
          <a href="${link}" style="display:block;padding:14px 12px;background:#1d4ed8;color:white;text-align:center;border-radius:10px;text-decoration:none;font-weight:bold">${acao}</a>
          <p style="font-size:14px;color:#475569">O link é pessoal e vale por 48 horas. Se receber outro convite para esta turma, use o mais recente.</p>
          <div style="border-top:1px solid #e2e8f0;padding-top:18px">
            <b>Leve sua turma no celular</b>
            <p style="margin:6px 0 14px">Depois de ativar o acesso, instale o SYNGEST. No computador, abra o link para ver o QR Code.</p>
            <a href="${instalar}" style="display:block;text-align:center;text-decoration:none;border:1px solid #bfdbfe;color:#1d4ed8;border-radius:10px;padding:12px;font-weight:bold">Instalar aplicativo</a>
          </div>
          <p style="font-size:13px;color:#64748b;margin:20px 0 0">Se não reconhece a turma, ignore este convite. Não compartilhe o link ou sua senha.</p>
        </div>
      </div></div>`
    const text="Olá, "+nome+"!\n\nVocê recebeu um convite para participar de "+turma+". "+orientacao+
      "\n"+acao+": "+link+"\nEste link é pessoal e vale por 48 horas. Use o convite mais recente desta turma."+
      "\n\nInstalar o SYNGEST no celular: "+instalar+"\nSe não reconhece a turma, ignore este convite."
    return {from:process.env.SYNGEST_EMAIL_DE.trim(),to:[p.email],subject:"Convite para "+turma+" | SYNGEST",
      text,html:corpo,...(attachments.length?{attachments}:{})}
  }

  // Só envia após confirmar o vínculo. Um retorno tardio não pode substituir um reenvio.
  async function entregar(p) {
    if(!p) return "Conta sem e-mail. O convite não foi enviado."
    let ok=false
    try {
      const chave=process.env.RESEND_API_KEY?.trim()
      if(chave && process.env.SYNGEST_EMAIL_DE?.trim()){
        const corpo=await mensagem(p)
        const r=await fetch("https://api.resend.com/emails",{method:"POST",redirect:"error",
          headers:{Authorization:"Bearer "+chave,"Content-Type":"application/json","Idempotency-Key":"convite-"+p.hash.toString("hex")},
          body:JSON.stringify(corpo),signal:AbortSignal.timeout(8000)})
        ok=r.ok
      }
    } catch { /* Nunca registrar o link ou o endereço. */ }
    try {
      const salvo=await pool.query(`UPDATE syngest_convites.convites SET estado=$3,
        token_hash=CASE WHEN $3='falhou' THEN NULL ELSE token_hash END
        WHERE vinculo_id=$1 AND token_hash=$2 AND estado='enviando'`,[p.id,p.hash,ok?"enviado":"falhou"])
      if(salvo.rowCount!==1) return "Confira o estado atualizado do convite."
    } catch { return "Envio sem confirmação. Confira a lista de usuários." }
    return ok ? "Convite enviado por e-mail." : "Não foi possível enviar o convite. Reenvie pela lista de usuários."
  }

  function rota(url,...etapas){
    const final=etapas.pop()
    app.post(url,...etapas,async(req,res)=>{
      res.set("Cache-Control","no-store")
      try { await final(req,res) }
      catch(e) {
        if(e.statusVinculo) return res.status(e.statusVinculo).json({erro:e.message})
        console.error("Erro de convite",e.code || "interno")
        res.status(503).json({erro:"Convites indisponíveis no momento. Tente de novo em instantes."})
      }
    })
  }
  rota("/usuarios/:turmaId/:vinculoId/convite",...acessoAdminTurma,async(req,res)=>{
    const id=Number(req.params.vinculoId),turma=Number(req.params.turmaId)
    exigirCadastro(idElencoValido(id),"Vínculo inválido.")
    const pedido=await recuperacao.transacao(pool,async db=>{
      await db.query("SELECT pg_advisory_xact_lock(71291,4023)")
      exigirCadastro(await administraTurma(req.usuario.id,turma,db),"Acesso negado.",403)
      return reservar(db,id,turma,true)
    })
    res.json({mensagem:await entregar(pedido)})
  })

  const registrar=async(db,id)=>db.query(`INSERT INTO syngest_convites.acessos AS a(vinculo_id)
    VALUES($1) ON CONFLICT(vinculo_id) DO UPDATE SET ultimo_acesso_em=now()
    WHERE a.ultimo_acesso_em<now()-interval '1 minute'`,[id])
  rota("/convites/entrada/:turmaId",verificarToken,verificarAcessoTurma,async(req,res)=>{
    await registrar(pool,req.usuarioTurma.id)
    res.json({ok:true})
  })

  let qr
  app.get("/convites/instalacao",(_req,res)=>{
    qr ||= matrizQr(instalar)
    res.set("Cache-Control","public, max-age=3600").json({matriz:qr,url:instalar})
  })

  async function ler(db,codigo,bloquear=false) {
    exigirCadastro(typeof codigo==="string" && /^[a-f0-9]{64}$/.test(codigo),invalido,410)
    const {rows:[u]}=await db.query(origem(bloquear?"c.destino_hash,u.senha,":"c.destino_hash,")+`
      JOIN syngest_convites.convites c ON c.vinculo_id=v.id
      WHERE c.token_hash=$1 AND c.estado IN ('enviando','enviado') AND c.expira_em>clock_timestamp()
      ${bloquear?"FOR UPDATE OF v,u,c":""}`,[resumo(codigo)])
    exigirCadastro(disponivel(u) && identidade(u).equals(u.destino_hash),invalido,410)
    return u
  }

  // Prévia sem efeitos. Uma verificação automática do link pelo cliente de e-mail não ativa o acesso.
  rota("/convites/consultar",async(req,res)=>{
    const u=await ler(pool,req.body?.codigo)
    res.json({turma:u.turma,primeiro:novo(u),perfil:u.perfil})
  })

  rota("/convites/aceitar",async(req,res)=>{
    const {codigo,senha,confirmacao,aceite,primeiro}=req.body || {}
    exigirCadastro(aceite===true,"Leia e aceite os termos para continuar.")
    exigirCadastro(typeof senha==="string" && senha.length>0 && senha.length<=256,"Informe a senha.")
    const atual=await ler(pool,codigo)
    exigirCadastro(primeiro===novo(atual),"O acesso mudou. Abra o convite novamente.",409)
    if(primeiro) exigirCadastro(recuperacao.senhaValida(senha,confirmacao),
      "Confirme a mesma senha com pelo menos 12 caracteres e até 72 bytes.")
    exigirCadastro(await recuperacao.contarConvite(pool,resumo("convite:"+codigo).toString("hex")),
      "Limite de tentativas atingido. Aguarde uma hora ou solicite um novo convite.",429)
    const resultado=await recuperacao.transacao(pool,async db=>{
      const u=await ler(db,codigo,true)
      exigirCadastro(primeiro===novo(u),"O acesso mudou. Abra o convite novamente.",409)
      if(primeiro){
        const hash=await bcrypt.hash(senha,12)
        const alterada=await db.query(`UPDATE public.usuarios SET senha=$1,primeiro_acesso=false,
          versao_sessao=versao_sessao+1 WHERE id=$2 AND primeiro_acesso IS TRUE AND senha IS NULL`,[hash,u.usuario_id])
        exigirCadastro(alterada.rowCount===1,invalido,410)
      } else {
        exigirCadastro(!u.primeiro_acesso && u.senha && await bcrypt.compare(senha,u.senha),
          "Confira sua senha atual do SYNGEST.",403)
      }
      const aceito=await db.query(`UPDATE syngest_convites.convites SET estado='aceito',token_hash=NULL,
        aceito_em=clock_timestamp() WHERE vinculo_id=$1 AND token_hash=$2 AND expira_em>clock_timestamp()`,[u.id,resumo(codigo)])
      exigirCadastro(aceito.rowCount===1,invalido,410)
      await registrar(db,u.id)
      const {rows:[conta]}=await db.query(`UPDATE public.usuarios SET aceitou_lgpd=true WHERE id=$1
        RETURNING id,nome,email,cpf,is_master,versao_sessao,primeiro_acesso`,[u.usuario_id])
      return {conta,turma:u.turma_id}
    })
    const lista=await turmasDaConta(resultado.conta.id)
    res.json({...sessaoLogin(resultado.conta,lista.rows),turmaId:resultado.turma})
  })
  return {reservar,entregar}
})()

// O primeiro acesso anterior continua disponível para cadastros sem convite.
// Remover o último vínculo também retira a possibilidade de ativar a conta.
const aguardaConvite=`(NOT EXISTS(SELECT 1 FROM usuarios_turmas v WHERE v.usuario_id=usuarios.id)
  OR EXISTS(SELECT 1 FROM usuarios_turmas v JOIN syngest_convites.convites c ON c.vinculo_id=v.id
    WHERE v.usuario_id=usuarios.id AND c.estado<>'aceito'))`
async function precisaConvite(id){
  const {rows:[u]}=await pool.query(`SELECT ${aguardaConvite} AS aguarda FROM usuarios WHERE id=$1`,[id])
  return u?.aguarda
}

function sessaoLogin(user,turmas){
  const token=jwt.sign({id:user.id,is_master:user.is_master,vs:user.versao_sessao ?? 0},
    process.env.JWT_SECRET,{expiresIn:"7d"})
  const {id,nome,email,cpf,is_master,primeiro_acesso}=user
  return {ok:true,usuario:{id,nome,email,cpf,is_master,aceitou_lgpd:true,primeiro_acesso},turmas,token}
}

// ================= LOGIN =================
app.post("/login", async (req, res) => {
  try {

    const { identificador, senha } = req.body

    if (!identificador || !senha) {
      return res.status(400).json({
        erro: "Informe CPF ou e-mail e a senha"
      })
    }

    const valor = identificador.trim()
    const cpf = /^[\d.\s-]+$/.test(valor) ? limparCpfConta(valor) : ""
    const result = await pool.query(
      `SELECT * FROM usuarios WHERE lower(btrim(email)) = lower($1)
       OR ($2 <> '' AND regexp_replace(cpf::text, '[^0-9]', '', 'g') = $2) LIMIT 2`,
      [valor,cpf]
    )
    if (result.rowCount > 1) return res.status(401).json({erro:"Identificador ambíguo. Confira o cadastro."})

    const user = result.rows[0]

    if (!user) {
      return res.status(401).json({
        erro: "CPF/e-mail ou senha inválidos"
      })
    }

    // 🔥 PRIMEIRO ACESSO
    if (user.primeiro_acesso) {
      if (await precisaConvite(user.id)) return res.status(403).json({
        erro:"Para ativar sua conta, abra o convite enviado por e-mail. Se precisar, peça o reenvio ao administrador."
      })
      return res.json({
        primeiroAcesso: true,
        usuarioId: user.id
      })
    }

    // 🔐 Verifica senha
    const ok = await bcrypt.compare(senha, user.senha)

    if (!ok) {
      return res.status(401).json({
        erro: "CPF/e-mail ou senha inválidos"
      })
    }

    const turmasResult = await turmasDaConta(user.id)

    await pool.query("UPDATE usuarios SET aceitou_lgpd = true WHERE id = $1",[user.id])
    res.json(sessaoLogin(user,turmasResult.rows))

  } catch (err) {

    console.error("ERRO LOGIN:", err)

    res.status(500).json({
      erro: err.message
    })
  }
})

// CRIAR SENHA
app.post("/criar-senha", async (req, res) => {
  try {

    const { usuarioId, senha } = req.body

    if (!usuarioId || !senha) {
      return res.status(400).json({
        erro: "Usuário e senha são obrigatórios"
      })
    }

    if (senha.length < 6) {
      return res.status(400).json({
        erro: "A senha deve ter pelo menos 6 caracteres"
      })
    }

    const usuario = await pool.query(
      `SELECT id, primeiro_acesso FROM usuarios
       WHERE id=$1 AND NOT ${aguardaConvite}`,
      [usuarioId]
    )

    if (usuario.rows.length === 0) {
      return res.status(404).json({
        erro: "Usuário não encontrado"
      })
    }

    if (!usuario.rows[0].primeiro_acesso) {
      return res.status(403).json({
        erro: "Este usuário não está em primeiro acesso"
      })
    }

    const hash = await bcrypt.hash(senha, 10)

    const criada = await pool.query(
      `UPDATE usuarios
       SET senha = $1,
           primeiro_acesso = false
       WHERE id = $2 AND primeiro_acesso IS TRUE AND senha IS NULL AND NOT ${aguardaConvite}`,
      [hash, usuarioId]
    )
    if (criada.rowCount!==1) return res.status(403).json({erro:"Esta conta já possui senha."})

    res.json({
      ok: true
    })

  } catch (err) {

    console.error("ERRO AO CRIAR SENHA:", err)

    res.status(500).json({
      erro: err.message
    })
  }
})

//RANKING


// Ranking de presença. Só contam jogos finalizados e participações apuradas.
function apurarRanking(atletas, jogos, vinculo) {
  const normalizar = nome => nome.trim().toLowerCase()
  const porNome = new Map()
  const porId = new Map()
  for (const a of atletas) {
    const id = Number(a.id)
    const chave = normalizar(a.nome)
    porNome.set(chave, porNome.has(chave) ? null : id)
    porId.set(id, {
      nome:a.nome, meu:id===Number(vinculo), presencas:0, total:0,
      sequencia:0, posicao:null, meses:[], foto:a.foto_url
    })
  }

  function nomes(lista) {
    if (typeof lista === "string") {
      try { lista = JSON.parse(lista) } catch { return [] }
    }
    return Array.isArray(lista) ? lista.filter(n=>typeof n==="string").map(normalizar) : []
  }

  // Os jogos antigos só têm nomes. Não atribuir homônimos ou convidados.
  function legado(jogo) {
    const presencas = new Map()
    const convidados = new Set(nomes(jogo.convidados))
    for (const [lista, foi] of [[jogo.faltaram,false],[jogo.presentes,true]]) {
      for (const nome of nomes(lista)) {
        const id = porNome.get(nome)
        if (id && !convidados.has(nome)) presencas.set(id,foi)
      }
    }
    return presencas
  }

  // Ordem cronológica. Um jogo sem apuração para o atleta não representa falta.
  for (const jogo of jogos) {
    const registros = jogo.fichas || legado(jogo)
    for (const [id, foi] of registros) {
      const a = porId.get(Number(id))
      if (!a || typeof foi!=="boolean") continue
      if (a.meses.at(-1)?.mes !== jogo.mes) a.meses.push({mes:jogo.mes,total:0,presencas:0})
      const mes = a.meses.at(-1)
      a.total++
      mes.total++
      if (foi) {
        a.presencas++
        mes.presencas++
        a.sequencia++
      } else a.sequencia=0
    }
  }

  const ordem = [...porId.values()].filter(a=>a.presencas>0)
    .sort((a,b)=>b.presencas-a.presencas || a.nome.localeCompare(b.nome,"pt-BR"))
  ordem.forEach((a,i)=>{
    const anterior = ordem[i-1]
    a.posicao = anterior?.presencas===a.presencas ? anterior.posicao : i+1
  })
  const meu = porId.get(Number(vinculo))
  return {ordem,meu}
}

app.get("/ranking/:turmaId", verificarToken, verificarAcessoTurma, async (req, res) => {
  const { turmaId } = req.params
  const { periodo="geral" } = req.query
  if (typeof periodo!=="string" || (periodo!=="geral" && !/^[1-9]\d{3}(-(?:0[1-9]|1[0-2]))?$/.test(periodo))) {
    return res.status(400).json({erro:"Período de ranking inválido."})
  }
  try {
    const hoje = aniversariosPush.horario(new Date()).dia
    const {rows:[dados]} = await pool.query(`
      WITH calendario AS (
        SELECT id, data::date AS dia, hora, to_char(data::date,'YYYY-MM') AS mes
        FROM jogos WHERE turma_id=$1 AND status='FINALIZADO' AND data < $2::date+1
      ), partidas AS (
        SELECT * FROM calendario WHERE $3::text='geral' OR mes LIKE $3::text || '%'
      ), ultimas AS (
        SELECT DISTINCT ON (p.jogo_id,p.jogador_id) p.jogo_id,p.jogador_id,p.presente_real
        FROM presencas p JOIN partidas j ON j.id=p.jogo_id
        WHERE p.jogador_id IS NOT NULL AND p.convidado_id IS NULL
        ORDER BY p.jogo_id,p.jogador_id,p.id DESC
      ), apuradas AS (
        SELECT jogo_id,json_agg(json_build_array(jogador_id,presente_real)) AS fichas
        FROM ultimas WHERE presente_real IS NOT NULL GROUP BY jogo_id
      )
      SELECT ARRAY(SELECT DISTINCT mes FROM calendario ORDER BY mes DESC) AS meses,
        COALESCE(json_agg(json_build_object(
          'mes',p.mes,'fichas',a.fichas,
          'presentes',CASE WHEN a.fichas IS NULL THEN j.presentes END,
          'faltaram',CASE WHEN a.fichas IS NULL THEN j.faltaram END,
          'convidados',CASE WHEN a.fichas IS NULL THEN
            (SELECT json_agg(c.nome) FROM convidados_jogos c WHERE c.jogo_id=p.id) END
        ) ORDER BY p.dia,p.hora NULLS FIRST,p.id),'[]'::json) AS jogos
      FROM partidas p JOIN jogos j ON j.id=p.id
      LEFT JOIN apuradas a ON a.jogo_id=p.id`,[turmaId,hoje,periodo])
    const {rows} = await pool.query("SELECT id,nome,foto_url FROM jogadores WHERE turma_id=$1 ORDER BY id",[turmaId])
    const {ordem,meu} = apurarRanking(rows,dados.jogos,req.usuarioTurma.jogador_id)
    // Os clientes antigos ainda recebem a lista simples.
    if (req.query.periodo===undefined) return res.json(ordem.map(({nome,presencas})=>({nome,presencas})))

    const atletas = ordem.map(({foto,...resumo})=>resumo)
    await Promise.all(ordem.slice(0,3).map(async (a,i)=>{
      if (a.foto) atletas[i].foto_url = (await incluirUrlAssinadaFoto({foto_url:a.foto})).foto_url
    }))
    res.json({
      periodo, atual:hoje.slice(0,7), meses:dados.meses, jogos:dados.jogos.length, atletas,
      semPosicao:meu && !meu.presencas ? {total:meu.total} : null
    })
  } catch (err) {
    console.error("Erro ao consultar ranking de presença",err.code)
    res.status(500).json({erro:"Não foi possível consultar o ranking de presença."})
  }
})

/* Programação semanal. Os dias e horários são civis, em Brasília.
   A data guardada é a da publicação, não a da partida. */
const agendaSemanal = (() => {
  const rota = "/programacoes-jogos/:turmaId"
  const agoraLocal = "timezone('America/Sao_Paulo',COALESCE($1::timestamptz,statement_timestamp()))"
  const diaPartida = "(p.proxima_data + ((p.dia_jogo-p.dia_publicacao+7)%7)::int)"
  const campos = `p.id,p.turma_id,p.dia_jogo,to_char(p.hora_jogo,'HH24:MI') AS hora_jogo,
    p.dia_publicacao,to_char(p.hora_publicacao,'HH24:MI') AS hora_publicacao,
    p.local,p.local_id,p.local_endereco,p.local_latitude,p.local_longitude,p.limite_vagas,p.ativa,p.versao,p.proxima_data::text AS publicacao,
    ${diaPartida}::text AS partida`

  async function transacao(fn){
    const db=await pool.connect()
    try {
      await db.query("BEGIN")
      const resultado=await fn(db)
      await db.query("COMMIT")
      return resultado
    } catch(e){
      await db.query("ROLLBACK").catch(()=>{})
      throw e
    } finally { db.release() }
  }

  async function reservarHorario(db,turma){
    // Mesma trava na criação manual e na automática, inclusive com vários servidores.
    await db.query("SELECT pg_advisory_xact_lock(71031,$1::int)",[turma])
  }
  async function convocar(db,id,turma){
    await db.query(`INSERT INTO presencas (jogo_id,jogador_id,resposta)
      SELECT $1,id,'PENDENTE' FROM jogadores WHERE turma_id=$2 AND status='ativo'`,[id,turma])
  }

  async function gerar(db,p,cancelamento=null){
    await reservarHorario(db,p.turma_id)
    const res=await db.query(`INSERT INTO jogos
      (turma_id,data,hora,local,tipo_jogo,limite_vagas,programacao_id,status,
       motivo_cancelamento,cancelado_por,cancelado_em,local_id,local_endereco,local_latitude,local_longitude)
      SELECT $1,$2::date,$3::time,$4,'rachao',$5,$6,
        CASE WHEN $7::text IS NULL THEN 'AGENDADO' ELSE 'CANCELADO' END,
        $7,$8,CASE WHEN $7::text IS NOT NULL THEN clock_timestamp() END,$9,$10,$11,$12
      WHERE NOT EXISTS (
        SELECT 1 FROM jogos j WHERE j.turma_id=$1 AND j.data=$2::date AND j.hora=$3::time
        AND j.tipo_jogo='rachao'
      ) ON CONFLICT (programacao_id,data) WHERE programacao_id IS NOT NULL DO NOTHING
      RETURNING id`,[p.turma_id,p.partida,p.hora_jogo,p.local,p.limite_vagas,p.id,
        cancelamento?.motivo ?? null,cancelamento?.usuario ?? null,p.local_id,p.local_endereco,p.local_latitude,p.local_longitude])
    const id=res.rows[0]?.id
    if(cancelamento) exigirSumula(id,"Já há um jogo nessa data e horário. Confira a agenda e o histórico.",409)
    if(id && !cancelamento) await convocar(db,id,p.turma_id)
    if(id) await aniversariosPush.jogos.registrar(db,id,cancelamento?"cancelamento":"novo")
    await db.query("UPDATE programacoes_jogos SET proxima_data=proxima_data+7,versao=versao+1 WHERE id=$1",[p.id])
    return id
  }

  // Cada partida e suas presenças são gravadas junto com o avanço da semana.
  // Se o serviço estiver parado, retoma as datas vencidas sem supor que houve jogo.
  async function publicar(turma=null,instante=null){
    const vencida=`p.ativa AND t.tipo_gestao='mensalistas'
      AND p.proxima_data+p.hora_publicacao <= ${agoraLocal}`
    const origem="FROM programacoes_jogos p JOIN turmas t ON t.id=p.turma_id"
    const {rows}=await pool.query(`SELECT p.id ${origem}
      WHERE ${vencida} AND ($2::int IS NULL OR p.turma_id=$2)
      ORDER BY p.proxima_data,p.hora_publicacao,p.id`,[instante,turma])
    for(const regra of rows){
      try {
        await transacao(async db=>{
          for(let semana=0;semana<52;semana++){
            const {rows:[p]}=await db.query(`SELECT ${campos} ${origem}
              WHERE ${vencida} AND p.id=$2 FOR UPDATE OF p`,[instante,regra.id])
            if(!p) break
            await gerar(db,p)
          }
        })
      } catch(e){
        console.error("Falha na publicação semanal",regra.id,e.code)
        if(turma!=null) throw e
      }
    }
  }

  function iniciar(){
    async function ciclo(){
      try { await publicar() }
      catch(e){ console.error("Falha no agendamento semanal",e.code) }
      finally { setTimeout(ciclo,60000-Date.now()%60000+200).unref() }
    }
    ciclo()
  }

  async function primeiraData(db,dia,hora,instante=null){
    const {rows:[r]}=await db.query(`WITH relogio AS (SELECT ${agoraLocal} AS agora),
      dias AS (SELECT agora,agora::date+(($2::int-extract(dow FROM agora)::int+7)%7) AS data FROM relogio)
      SELECT (data+CASE WHEN data+$3::time<date_trunc('minute',agora) THEN 7 ELSE 0 END)::text AS data FROM dias`,
      [instante,dia,hora])
    return r.data
  }

  function validarRegra(d){
    const dia=n=>Number.isInteger(n) && n>=0 && n<=6
    const hora=h=>typeof h==="string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(h)
    exigirSumula(d && dia(d.dia_jogo) && dia(d.dia_publicacao) && hora(d.hora_jogo) && hora(d.hora_publicacao),
      "Informe o dia e a hora do jogo e da publicação.")
    exigirSumula(d.dia_jogo!==d.dia_publicacao || d.hora_publicacao<d.hora_jogo,
      "No mesmo dia, a publicação deve ocorrer antes do início do jogo.")
    exigirSumula(d.limite_vagas==null || (Number.isInteger(d.limite_vagas) && d.limite_vagas>0 && d.limite_vagas<=32767),
      "Informe um limite de vagas válido ou deixe o campo vazio.")
    exigirSumula(!d.competicao_id && !d.adversario_id && (!d.tipo_jogo || d.tipo_jogo==="rachao"),
      "A programação semanal aceita apenas rachões.")
  }

  function motivo(d){
    const texto=typeof d?.motivo==="string" ? d.motivo.trim() : ""
    exigirSumula(texto && texto.length<=500,"Informe o motivo do cancelamento com até 500 caracteres.")
    return texto
  }
  function responder(fn){
    return async (req,res)=>{
      try {
        const turma=Number(req.params.turmaId)
        const dados=await fn(req,turma)
        res.json(dados)
      } catch(e){
        if(e.statusSumula) return res.status(e.statusSumula).json({erro:e.message})
      if(e.code==="23505" && req.path?.startsWith("/locais-jogo/")) return res.status(409).json({erro:"Confira o local padrão da turma."})
        if(e.code==="23505") return res.status(409).json({erro:"Já há uma programação ativa para esse dia e horário de jogo."})
        console.error("Falha na agenda de jogos",e.code)
        res.status(500).json({erro:"Não foi possível atualizar a agenda. Confira os jogos e tente novamente."})
      }
    }
  }
  // O cadastro é privado da turma. Jogos guardam uma cópia pública do destino.
  const rotaLocais="/locais-jogo/:turmaId"
  const camposLocal={nome:120,campo:50,cep:8,logradouro:180,numero:20,complemento:100,
    bairro:100,cidade:100,uf:2,telefone:30,observacoes:1000}

  function validarLocal(d){
    exigirSumula(d && typeof d==="object","Confira os dados do local.")
    const l={}
    for(const [campo,max] of Object.entries(camposLocal)){
      const valor=d[campo]??""
      exigirSumula(typeof valor==="string","Confira o campo "+campo+".")
      let texto=valor.trim()
      if(campo==="cep") texto=texto.replace(/[-\s]/g,"")
      if(campo==="uf") texto=texto.toUpperCase()
      exigirSumula(texto.length<=max && !/[<>\u0000]/.test(texto),"Confira o campo "+campo+" e evite os sinais < e >.")
      l[campo]=texto || null
    }
    exigirSumula(l.nome && l.cidade,"Informe o nome e a cidade do local.")
    exigirSumula(!l.uf || /^[A-Z]{2}$/.test(l.uf),"Use duas letras para o estado.")
    exigirSumula(!l.cep || /^\d{8}$/.test(l.cep),"Informe o CEP com 8 dígitos.")
    l.latitude=d.latitude??null
    l.longitude=d.longitude??null
    exigirSumula((l.latitude===null && l.longitude===null) ||
      (Number.isFinite(l.latitude) && Math.abs(l.latitude)<=90 &&
       Number.isFinite(l.longitude) && Math.abs(l.longitude)<=180),"Confira a latitude e a longitude.")
    l.ativo=d.ativo===undefined ? true : d.ativo
    l.padrao=d.padrao===undefined ? false : d.padrao
    exigirSumula(typeof l.ativo==="boolean" && typeof l.padrao==="boolean" && (l.ativo || !l.padrao),
      "O local padrão precisa estar ativo.")
    return l
  }
  function destino(l){
    const nome=[l.nome,l.campo].filter(Boolean).join(" · ")
    const endereco=[l.logradouro || l.nome,l.numero,l.complemento,l.bairro,l.cidade,l.uf,
      l.cep && l.cep.slice(0,5)+"-"+l.cep.slice(5)].filter(Boolean).join(", ")
    return [nome,l.id,endereco,l.latitude,l.longitude]
  }
  async function resolverLocal(db,turma,d){
    if(d.local_id==null){
      exigirSumula(typeof d.local==="string" && d.local.trim() && d.local.trim().length<=180 &&
        !/[<>\u0000]/.test(d.local),"Informe o local do jogo com até 180 caracteres, sem os sinais < e >.")
      return [d.local.trim(),null,null,null,null]
    }
    exigirSumula(Number.isInteger(d.local_id) && d.local_id>0 && d.local_id<=2147483647,"Local inválido.")
    const {rows:[l]}=await db.query(`SELECT * FROM locais_jogo
      WHERE turma_id=$1 AND id=$2 AND ativo FOR SHARE`,[turma,d.local_id])
    exigirSumula(l,"Local indisponível. Selecione um local ativo da turma.",409)
    return destino(l)
  }
  // Ordena as mudanças do padrão, a inativação e a troca de local da série.
  const travarLocais=(db,turma)=>db.query("SELECT pg_advisory_xact_lock(71032,$1::int)",[turma])
  app.get(rotaLocais,...acessoAdminTurma,responder(async(req,turma)=>{
    const {rows}=await pool.query(`SELECT * FROM locais_jogo WHERE turma_id=$1
      ORDER BY ativo DESC,padrao DESC,lower(nome),campo,id`,[turma])
    return rows
  }))
  const salvarLocal=responder((req,turma)=>transacao(async db=>{
    const l=validarLocal(req.body)
    const id=req.params.id==null ? null : Number(req.params.id)
    await travarLocais(db,turma)
    if(id!==null){
      exigirSumula(Number.isInteger(id) && id>0 && id<=2147483647,"Local inválido.")
      const atual=await db.query("SELECT id FROM locais_jogo WHERE turma_id=$1 AND id=$2 FOR UPDATE",[turma,id])
      exigirSumula(atual.rowCount,"Local não encontrado.",404)
      if(!l.ativo){
        const uso=await db.query("SELECT 1 FROM programacoes_jogos WHERE turma_id=$1 AND local_id=$2 AND ativa LIMIT 1",[turma,id])
        exigirSumula(!uso.rowCount,"Altere o local ou pause a programação semanal antes de inativar este campo.",409)
      }
    }
    if(l.padrao) await db.query("UPDATE locais_jogo SET padrao=false WHERE turma_id=$1 AND padrao AND id IS DISTINCT FROM $2",[turma,id])
    // Apenas as chaves fixas de validarLocal compõem a lista de colunas.
    const nomes=Object.keys(l), args=[turma,...Object.values(l)]
    const params=nomes.map((_,i)=>"$"+(i+2))
    const {rows:[salvo]}=id===null
      ? await db.query(`INSERT INTO locais_jogo(turma_id,${nomes.join(",")})
          VALUES($1,${params.join(",")}) RETURNING *`,args)
      : await db.query(`UPDATE locais_jogo SET ${nomes.map((n,i)=>n+"="+params[i]).join(",")}
          WHERE turma_id=$1 AND id=$${args.length+1} RETURNING *`,[...args,id])
    if(id!==null){
      await db.query(`UPDATE programacoes_jogos SET local=$1,local_endereco=$3,local_latitude=$4,
        local_longitude=$5,versao=versao+1 WHERE local_id=$2 AND turma_id=$6
        AND (local,local_endereco,local_latitude,local_longitude) IS DISTINCT FROM ($1,$3,$4,$5)`,
        [...destino(salvo),turma])
    }
    return salvo
  }))
  app.post(rotaLocais,...acessoAdminTurma,salvarLocal)
  app.put(rotaLocais+"/:id",...acessoAdminTurma,salvarLocal)
  app.put("/jogos/:turmaId/:id/local",...acessoAdminTurma,responder((req,turma)=>transacao(async db=>{
    const id=Number(req.params.id)
    exigirSumula(Number.isInteger(id) && id>0 && id<=2147483647,"Partida inválida.")
    const hora=req.body?.hora
    exigirSumula(hora===undefined || (typeof hora==="string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(hora)),
      "Informe um horário válido.")
    const manter=req.body?.manter_local===true
    const dados=manter ? null : await resolverLocal(db,turma,req.body || {})
    await reservarHorario(db,turma)
    const {rows:[anterior]}=await db.query(`SELECT j.local,j.local_id,j.local_endereco,j.local_latitude,
      j.local_longitude,j.tipo_jogo,to_char(j.hora,'HH24:MI') AS hora,
      ${inicioPartida}>now() AS futura,
      (j.data+$3::time) AT TIME ZONE 'America/Sao_Paulo' > now() AS valido
      FROM jogos j WHERE j.turma_id=$1 AND j.id=$2 AND j.status='AGENDADO' FOR UPDATE`,[turma,id,hora??null])
    exigirSumula(anterior,"Só é possível alterar uma partida agendada.",409)
    const novoHorario=hora!==undefined && hora!==anterior.hora
    if(novoHorario){
      exigirSumula(anterior.futura && anterior.valido,"O horário só pode ser alterado antes do início e para um horário futuro.",409)
      const choque=await db.query(`SELECT 1 FROM jogos j JOIN jogos outro ON outro.turma_id=j.turma_id
        AND outro.data=j.data AND outro.hora=$3::time AND outro.id<>j.id
        WHERE j.turma_id=$1 AND j.id=$2 AND outro.status<>'CANCELADO'`,[turma,id,hora])
      exigirSumula(!choque.rowCount,"Já existe uma partida nesse horário.",409)
    }
    const antes=[anterior.local,anterior.local_id,anterior.local_endereco,anterior.local_latitude,anterior.local_longitude]
    const local=dados || antes
    if(novoHorario || local.some((v,i)=>v!==antes[i])){
      await db.query(`UPDATE jogos SET local=$1,local_id=$2,local_endereco=$3,local_latitude=$4,
        local_longitude=$5,hora=COALESCE($8::time,hora) WHERE turma_id=$6 AND id=$7`,
        [...local,turma,id,novoHorario?hora:null])
      await aniversariosPush.jogos.registrar(db,id,"alteracao")
    }

    return {ok:true,id}
  })))

  async function mensalistas(db,turma){
    const r=await db.query("SELECT 1 FROM turmas WHERE id=$1 AND tipo_gestao='mensalistas'",[turma])
    exigirSumula(r.rowCount,"A programação semanal é exclusiva das turmas de mensalistas.",403)
  }
  async function buscar(db,req,turma){
    const id=Number(req.params.id)
    exigirSumula(Number.isSafeInteger(id) && id>0,"Programação inválida.")
    const {rows:[p]}=await db.query(`SELECT ${campos} FROM programacoes_jogos p
      WHERE p.turma_id=$1 AND p.id=$2 FOR UPDATE`,[turma,id])
    exigirSumula(p,"Programação não encontrada.",404)
    exigirSumula(req.body?.versao===p.versao,"Esta programação mudou. Atualize a lista antes de continuar.",409)
    return p
  }

  app.get(rota,...acessoAdminTurma,responder(async(req,turma)=>{
    await mensalistas(pool,turma)
    await publicar(turma)
    const {rows}=await pool.query(`SELECT ${campos} FROM programacoes_jogos p
      WHERE p.turma_id=$1 ORDER BY p.ativa DESC,p.proxima_data,p.hora_publicacao,p.id`,[turma])
    return rows
  }))

  const salvar=responder(async(req,turma)=>{
    const d=req.body
    await mensalistas(pool,turma)
    validarRegra(d)
    const id=await transacao(async db=>{
      await travarLocais(db,turma)
      const p=req.params.id ? await buscar(db,req,turma) : null
      const data=await primeiraData(db,d.dia_publicacao,d.hora_publicacao)
      const [nome,...info]=await resolverLocal(db,turma,d)
      const args=[turma,d.dia_jogo,d.hora_jogo,d.dia_publicacao,d.hora_publicacao,data,nome,d.limite_vagas??null,...info]
      if(p){
        await db.query(`UPDATE programacoes_jogos SET dia_jogo=$2,hora_jogo=$3,dia_publicacao=$4,
          hora_publicacao=$5,proxima_data=$6,local=$7,limite_vagas=$8,local_id=$9,local_endereco=$10,local_latitude=$11,local_longitude=$12,versao=versao+1
          WHERE turma_id=$1 AND id=$13`,[...args,p.id])
        return p.id
      }
      const r=await db.query(`INSERT INTO programacoes_jogos
        (turma_id,dia_jogo,hora_jogo,dia_publicacao,hora_publicacao,proxima_data,local,limite_vagas,local_id,local_endereco,local_latitude,local_longitude,criado_por)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,[...args,req.usuario.id])
      return r.rows[0].id
    })
    return {ok:true,id}
  })
  app.post(rota,...acessoAdminTurma,salvar)
  app.put(rota+"/:id",...acessoAdminTurma,salvar)
  app.put(rota+"/:id/estado",...acessoAdminTurma,responder((req,turma)=>transacao(async db=>{
    await mensalistas(db,turma)
    await travarLocais(db,turma)
    const p=await buscar(db,req,turma)
    const ativa=req.body.ativa
    exigirSumula(typeof ativa==="boolean" && ativa!==p.ativa,"Confira a situação da programação.")
    if(ativa && p.local_id!=null) await resolverLocal(db,turma,p)
    const data=ativa ? await primeiraData(db,p.dia_publicacao,p.hora_publicacao) : p.publicacao
    await db.query("UPDATE programacoes_jogos SET ativa=$1,proxima_data=$2,versao=versao+1 WHERE id=$3",[ativa,data,p.id])
    return {ok:true}
  })))
  app.put(rota+"/:id/cancelar-data",...acessoAdminTurma,responder((req,turma)=>transacao(async db=>{
    await mensalistas(db,turma)
    const p=await buscar(db,req,turma)
    exigirSumula(p.ativa && req.body.data===p.partida,"Confira a data da próxima partida.",409)
    const id=await gerar(db,p,{motivo:motivo(req.body),usuario:req.usuario.id})
    return {ok:true,id}
  })))

  app.put("/jogos/:turmaId/:id/cancelar",...acessoAdminTurma,responder((req,turma)=>transacao(async db=>{
    const id=Number(req.params.id)
    exigirSumula(Number.isSafeInteger(id) && id>0,"Partida inválida.")
    const r=await db.query(`UPDATE jogos SET status='CANCELADO',motivo_cancelamento=$3,
        cancelado_por=$4,cancelado_em=clock_timestamp()
      WHERE id=$1 AND turma_id=$2 AND status='AGENDADO' RETURNING id`,
      [id,turma,motivo(req.body),req.usuario.id])
    exigirSumula(r.rowCount,"Esta partida não está mais agendada. Atualize a lista.",409)
    await aniversariosPush.jogos.registrar(db,id,"cancelamento")
    return {ok:true,id}
  })))
  return {iniciar,publicar,primeiraData,reservarHorario,convocar,resolverLocal}
})()

//JOGOS

app.get("/jogos/:turmaId", verificarToken, verificarAcessoTurma, async (req, res) => {

  try {

    const { turmaId } = req.params
    await agendaSemanal.publicar(Number(turmaId))

    const result = await pool.query(
      `SELECT
         j.*,
        ${vagasSQL} AS vagas,

         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'jogador_id', c.jogador_id,
            'convidado_id', c.convidado_id,
                 'jogador_nome', c.jogador_nome,
                 'posicao', c.posicao,
                 'equipe', c.equipe,
                 'ordem', c.ordem
               )
               ORDER BY c.equipe, c.ordem
             )
             FROM composicoes_jogos c
             WHERE c.jogo_id = j.id
           ),
           '[]'::json
         ) AS composicao

       FROM jogos j

       WHERE j.turma_id = $1

       ORDER BY j.data DESC, j.hora DESC`,
      [turmaId]
    )

    await incluirCompeticoes(pool, result.rows)
    for(const jogo of result.rows) delete jogo.cancelado_por
    res.json(result.rows)

  } catch (err) {

    console.error("ERRO JOGOS:", err)

    res.status(500).json({
      erro: "Erro ao buscar jogos"
    })

  }

})

// Complementos apenas da página visível do histórico. Nenhuma apuração é disparada aqui.
app.get("/historico/:turmaId/destaques", verificarToken, verificarAcessoTurma, async (req,res)=>{
  const turma=Number(req.params.turmaId)
  const valor=req.query.jogos
  if(typeof valor!=="string" || !/^\d{1,10}(,\d{1,10}){0,7}$/.test(valor)) {
    return res.status(400).json({erro:"Informe de uma a oito partidas."})
  }
  const ids=[...new Set(valor.split(",").map(Number))]
  if(!ids.every(idElencoValido)) return res.status(400).json({erro:"Partida inválida."})
  const admin=req.usuarioTurma.perfil==="ADMIN" && req.query.visao!=="jogador"
  const atleta=req.usuarioTurma.jogador_id
  async function craques(){
    const {rows}=await pool.query(`
      SELECT j.id AS jogo_id,c.nome,a.foto_url
      FROM jogos j
      JOIN syngest_craque.eleicoes e ON e.jogo_id=j.id AND e.turma_id=j.turma_id
      JOIN syngest_craque.cards p ON p.jogo_id=e.jogo_id
      JOIN syngest_craque.candidatos c ON c.jogo_id=p.jogo_id AND c.jogador_id=p.jogador_id
      LEFT JOIN jogadores a ON a.id=p.jogador_id AND a.turma_id=j.turma_id
      WHERE j.turma_id=$1 AND j.status='FINALIZADO' AND j.id=ANY($2::int[])
        AND e.apurada_em IS NOT NULL
      ORDER BY j.id,c.nome,p.jogador_id`,[turma,ids])
    const fotos=new Map()
    return Promise.all(rows.map(async ({jogo_id,nome,foto_url})=>{
      if(foto_url && !fotos.has(foto_url)) fotos.set(foto_url,incluirUrlAssinadaFoto({foto_url}))
      const foto=await fotos.get(foto_url)
      return {jogo_id,nome,foto_url:foto?.foto_url || null}
    }))
  }
  async function sumulas(){
    if(req.query.sumulas!=="1" || (!admin && !atleta)) return []
    // Na visão individual a consulta só seleciona o próprio atleta do vínculo.
    const {rows}=await pool.query(`
      SELECT j.id AS jogo_id, ARRAY(
        SELECT json_build_object('nome',ev->>'nome','gols',ev->'gols',
          'amarelos',ev->'amarelos','vermelhos',ev->'vermelhos')
        FROM jsonb_array_elements(s.eventos) AS ev
        WHERE $3::boolean OR ev->>'id'=($4::int)::text
      ) AS eventos
      FROM jogos j
      JOIN turmas t ON t.id=j.turma_id AND t.tipo_gestao='equipe_amadora'
      JOIN jogos_competicoes v ON v.jogo_id=j.id
      JOIN competicoes c ON c.id=v.competicao_id AND c.turma_id=j.turma_id
      JOIN sumulas_jogos s ON s.jogo_id=j.id
      WHERE j.turma_id=$1 AND j.status='FINALIZADO' AND j.id=ANY($2::int[])
        AND ($3::boolean OR EXISTS (
          SELECT 1 FROM competicao_atletas ca
          JOIN jogadores a ON a.id=ca.jogador_id AND a.turma_id=j.turma_id AND a.status='ativo'
          WHERE ca.competicao_id=c.id AND ca.jogador_id=$4::int
        ))`,[turma,ids,admin,atleta??null])
    return rows.map(({jogo_id,eventos})=>({jogo_id,eventos,individual:!admin}))
  }
  const [premios,boletins]=await Promise.allSettled([craques(),sumulas()])
  // Um recurso indisponível não impede a leitura do outro, nem a do placar.
  if(premios.status==="rejected" || boletins.status==="rejected"){
    console.error("Histórico indisponível em parte",premios.reason?.code,boletins.reason?.code)
  }
  res.json({craques:premios.value??null,sumulas:boletins.value??null})
})

app.get("/jogos/:id/presencas", verificarToken, async (req, res) => {
  try {

    const jogoId = Number(req.params.id)
    const usuarioId = req.usuario.id

    if(!Number.isInteger(jogoId)){
      return res.status(400).json({
        erro: "ID do jogo inválido"
      })
    }

    const jogo = await pool.query(
  `SELECT
     id,
     turma_id,
     data,
     hora,
     local,local_id,local_endereco,local_latitude,local_longitude,
     ${vagasSQL} AS vagas,
     tipo_jogo, programacao_id,
         status, (${inicioPartida} <= CURRENT_TIMESTAMP) AS ocorreu
       FROM jogos j
   WHERE id = $1`,
  [jogoId]
)

    if(jogo.rows.length === 0){
      return res.status(404).json({
        erro: "Jogo não encontrado"
      })
    }

    const turmaId = jogo.rows[0].turma_id

    const vinculo = await consultarVinculo(pool, usuarioId, turmaId)
    if (!vinculo) return res.status(403).json({erro:"Você não tem acesso a esta turma."})
    if (vinculo.perfil === "ADMIN" && req.query.visao !== "jogador") {

      await incluirCompeticoes(pool, jogo.rows)
const presencas = await pool.query(
  `SELECT
     p.id,
     p.jogador_id,
     p.convidado_id,
     CASE
       WHEN p.convidado_id IS NOT NULL THEN 'CONVIDADO'
       ELSE 'JOGADOR'
     END AS tipo_participante,
     COALESCE(j.nome, c.nome) AS nome,
     COALESCE(j.posicao, c.posicao) AS posicao,
     COALESCE(j.nivel, c.nivel) AS nivel,
     j.numero_camisa,
     ${pendenciaInscricaoSQL("j")} IS NOT NULL AS bloqueado_por_atraso,
     ${respostaJogoSQL} AS resposta, ${posicaoFilaSQL} AS posicao_fila,
     p.resposta_em,
     p.presente_real
   FROM presencas p
   LEFT JOIN jogadores j
     ON j.id = p.jogador_id
   LEFT JOIN convidados_jogos c
     ON c.id = p.convidado_id
    AND c.jogo_id = p.jogo_id
   WHERE p.jogo_id = $1
   ORDER BY COALESCE(j.nome, c.nome)`,
  [jogoId]
)

      return res.json({
        jogo: jogo.rows[0],
        meu_jogador_id: vinculo.jogador_id,
        presencas: presencas.rows
      })
    }

    // JOGADOR vê sua própria resposta // e também quem já confirmou presença
const jogadorId = vinculo.jogador_id

if(!jogadorId){
  return res.status(403).json({
    erro: "Jogador não vinculado à conta"
  })
}

const presenca = await pool.query(
  `SELECT
     p.id,
     p.jogador_id,
     j.nome,
     ${pendenciaInscricaoSQL("j")} IS NOT NULL AS bloqueado_por_atraso,
     ${respostaJogoSQL} AS resposta, ${posicaoFilaSQL} AS posicao_fila,
     p.resposta_em,
     p.presente_real
   FROM presencas p
   INNER JOIN jogadores j
     ON j.id = p.jogador_id
   WHERE p.jogo_id = $1
     AND p.jogador_id = $2`,
  [jogoId, jogadorId]
)

const confirmados = await pool.query(
  `SELECT
     COALESCE(j.id, c.id) AS id,
     p.jogador_id,
     p.convidado_id,
     CASE
       WHEN p.convidado_id IS NOT NULL THEN 'CONVIDADO'
       ELSE 'JOGADOR'
     END AS tipo_participante,
     COALESCE(j.nome, c.nome) AS nome
   FROM presencas p
   LEFT JOIN jogadores j
     ON j.id = p.jogador_id
   LEFT JOIN convidados_jogos c
     ON c.id = p.convidado_id
    AND c.jogo_id = p.jogo_id
   WHERE p.jogo_id = $1
     AND p.resposta = 'CONFIRMADO'
   ORDER BY nome`,
  [jogoId]
);

res.json({
  jogo: jogo.rows[0],
  presencas: presenca.rows,
  confirmados: confirmados.rows
})

  } catch(err){

    console.error("ERRO AO BUSCAR PRESENÇAS DO JOGO:", err)

    res.status(500).json({
      erro: "Erro ao buscar presença do jogo"
    })

  }
})


app.put("/jogos/:jogoId/presenca", verificarToken, async (req, res) => {
  const jogoId=Number(req.params.jogoId)
  const {resposta,jogador_id,convidado_id}=req.body || {}
  if(!Number.isSafeInteger(jogoId) || jogoId<1) return res.status(400).json({erro:"ID do jogo inválido."})
  if(!["CONFIRMADO","RECUSADO","PENDENTE"].includes(resposta))
    return res.status(400).json({erro:"Resposta inválida."})

  let db
  try {
    db=await pool.connect()
    await db.query("BEGIN")
    const jogo=await bloquearInscricoes(db,jogoId)
    const vinculo=await consultarVinculo(db,req.usuario.id,jogo.turma_id)
    exigirSumula(vinculo,"Você não tem acesso a esta turma.",403)
    const gerenciar=vinculo.perfil==="ADMIN" && (jogador_id!=null || convidado_id!=null)
    let jogadorId=vinculo.jogador_id, convidadoId=null
    if(gerenciar){
      exigirSumula(jogador_id==null || convidado_id==null,"Informe apenas um participante.")
      jogadorId=jogador_id==null ? null : Number(jogador_id)
      convidadoId=convidado_id==null ? null : Number(convidado_id)
      const id=jogadorId ?? convidadoId
      exigirSumula(Number.isSafeInteger(id) && id>0,"Participante inválido.")
    } else {
      exigirSumula(convidado_id==null && (jogador_id==null || Number(jogador_id)===Number(jogadorId)),
        "Você só pode responder por sua própria presença.",403)
      exigirSumula(resposta!=="PENDENTE","Somente administradores podem voltar uma resposta para pendente.",403)
      exigirSumula(jogadorId,"Jogador não vinculado à conta.",403)
      const prazo=await db.query(`SELECT 1 FROM jogos j WHERE j.id=$1 AND ${inicioPartida}>clock_timestamp()`,[jogoId])
      exigirSumula(prazo.rowCount,"O prazo para responder este jogo já terminou.",403)
    }
    if(convidadoId!=null){
      const alvo=await db.query("SELECT 1 FROM convidados_jogos WHERE id=$1 AND jogo_id=$2",[convidadoId,jogoId])
      exigirSumula(alvo.rowCount,"Este convidado não pertence ao jogo.",403)
    } else {
      const {rows:[alvo]}=await db.query("SELECT status FROM jogadores WHERE id=$1 AND turma_id=$2",[jogadorId,jogo.turma_id])
      exigirSumula(alvo,"Este jogador não pertence à turma do jogo.",403)
      exigirSumula(alvo.status==="ativo" || (gerenciar && (jogo.limite_vagas==null || resposta!=="CONFIRMADO")),
        "Atleta inativo. Confira o cadastro antes de confirmar.",404)
    }
    const presenca=await registrarInscricao(db,jogo,jogadorId,convidadoId,resposta)
    await db.query("COMMIT")
    res.json({ok:true,presenca})
  } catch(err){
    if(db) await db.query("ROLLBACK").catch(()=>{})
    if(err.statusSumula) return res.status(err.statusSumula).json({erro:err.message})
    console.error("ERRO AO RESPONDER PRESENÇA:",err.code)
    res.status(500).json({erro:"Erro ao registrar resposta."})
  } finally {
    db?.release()
  }
})



// Craque da partida. Os votos são contadores, sem vínculo entre eleitor e escolha.
const craquePartida = (() => {
  const base="/craques/:turmaId"
  const acesso=[verificarToken,verificarAcessoTurma]
  const eleitor=`FROM syngest_craque.candidatos c
    JOIN syngest_convites.vinculos_ativos u ON u.turma_id=e.turma_id AND u.jogador_id=c.jogador_id
    JOIN jogadores a ON a.id=c.jogador_id AND a.turma_id=e.turma_id AND a.status='ativo'
    JOIN presencas p ON p.jogo_id=e.jogo_id AND p.jogador_id=a.id AND p.presente_real IS TRUE
    WHERE c.jogo_id=e.jogo_id AND u.usuario_id=$2 AND u.id=$3 AND u.perfil IN ('ADMIN','JOGADOR')`
  const votou=`EXISTS (SELECT 1 FROM syngest_craque.votantes v WHERE v.jogo_id=e.jogo_id
    AND (v.usuario_id=$2 OR v.jogador_id=$4))`
  const parametros=req=>[Number(req.params.turmaId),req.usuario.id,req.usuarioTurma.id,req.usuarioTurma.jogador_id]
  const id=req=>{
    const jogo=Number(req.params.jogoId)
    exigirSumula(idElencoValido(jogo),"Partida inválida.")
    return jogo
  }
  function falha(res,err) {
    if(err.statusSumula) return res.status(err.statusSumula).json({erro:err.message})
    console.error("Falha na eleição do craque",err.code)
    res.status(503).json({erro:"Não foi possível consultar a votação. Tente novamente."})
  }

  // Na mesma transação da finalização, depois de conferir quem entrou em campo.
  async function abrir(db,jogo) {
    const {rows}=await db.query(`SELECT j.id,j.tipo_jogo
      FROM jogos j JOIN presencas p ON p.jogo_id=j.id
      JOIN jogadores a ON a.id=p.jogador_id AND a.turma_id=j.turma_id
      WHERE j.id=$1 AND j.status='FINALIZADO' AND p.presente_real IS TRUE
      GROUP BY j.id HAVING count(DISTINCT a.id)>=2`,[jogo])
    if(!rows.length) return
    await incluirCompeticoes(db,rows)
    const partida=rows[0], copa=partida.competicao
    const rival=partida.adversario_nome || copa?.adversario
    const descricao=[copa?.nome,rival ? "x "+rival : partida.tipo_jogo==="rachao" ? "Rachão" : "Desafio"]
      .filter(Boolean).join(" · ")
    const eleicao=await db.query(`INSERT INTO syngest_craque.eleicoes
      (jogo_id,turma_id,turma,dia,hora,local_jogo,confronto,placar_a,placar_b)
      SELECT j.id,t.id,t.nome,j.data,j.hora,j.local,$2,j.placar_a,j.placar_b
      FROM jogos j JOIN turmas t ON t.id=j.turma_id WHERE j.id=$1
      ON CONFLICT DO NOTHING`,[jogo,descricao])
    if(!eleicao.rowCount) return
    await db.query(`INSERT INTO syngest_craque.candidatos(jogo_id,jogador_id,nome,posicao,camisa)
      SELECT e.jogo_id,a.id,a.nome,a.posicao,a.numero_camisa::text
      FROM syngest_craque.eleicoes e JOIN presencas p ON p.jogo_id=e.jogo_id
      JOIN jogadores a ON a.id=p.jogador_id AND a.turma_id=e.turma_id
      WHERE e.jogo_id=$1 AND p.presente_real IS TRUE`,[jogo])
    await aniversariosPush.jogos.registrar(db,jogo,"craque_votar")
  }

  // A apuração usa o mesmo bloqueio que o voto. Vários processos podem tentar sem duplicar cards.
  async function apurar(turma=null) {
    const pendentes=await pool.query(`SELECT jogo_id FROM syngest_craque.eleicoes
      WHERE apurada_em IS NULL AND encerra_em<=now() AND ($1::int IS NULL OR turma_id=$1)
      ORDER BY encerra_em,jogo_id LIMIT 50`,[turma])
    for(const {jogo_id:jogo} of pendentes.rows) {
      await recuperacao.transacao(pool,async db=>{
        const r=await db.query(`UPDATE syngest_craque.eleicoes SET apurada_em=clock_timestamp()
          WHERE jogo_id=$1 AND apurada_em IS NULL AND encerra_em<=clock_timestamp()`,[jogo])
        if(!r.rowCount) return
        const cards=await db.query(`INSERT INTO syngest_craque.cards(jogo_id,jogador_id,votos,total)
          SELECT jogo_id,jogador_id,votos,total FROM (
            SELECT jogo_id,jogador_id,votos,max(votos) OVER () AS maior,sum(votos) OVER ()::int AS total
            FROM syngest_craque.candidatos WHERE jogo_id=$1
          ) contagem WHERE votos=maior AND maior>0`,[jogo])
        if(cards.rowCount) await aniversariosPush.jogos.registrar(db,jogo,"craque_resultado")
      })
    }
  }

  // Derivado das eleições da turma. Só as partidas apuradas entram na classificação.
  function porMes(jogos,referencia){
    const grupos=new Map()
    for(const j of jogos){
      const mes=j.dia.slice(0,7)
      if(!grupos.has(mes)) grupos.set(mes,{
        mes,turma:j.turma,pendentes:0,apuradas:0,atletas:new Map()
      })
      const m=grupos.get(mes)
      if(!j.encerrada){m.pendentes++;continue}
      m.apuradas++
      for(const c of j.cards){
        if(!m.atletas.has(c.id)) m.atletas.set(c.id,{
          id:c.id,nome:c.nome,camisa:c.camisa,posicao:c.posicao,meu:c.meu,titulos:0,votos:c.votos_mes
        })
        m.atletas.get(c.id).titulos++
        delete c.votos_mes
      }
    }
    return Array.from(grupos.values(),({atletas,...m})=>{
      const ordem=[...atletas.values()].sort((a,b)=>b.titulos-a.titulos || b.votos-a.votos ||
        a.nome.localeCompare(b.nome,"pt-BR") || a.id-b.id)
      ordem.forEach((a,i)=>{
        const ant=ordem[i-1]
        a.lugar=ant && ant.titulos===a.titulos && ant.votos===a.votos ? ant.lugar : i+1
      })
      const fechado=m.mes<referencia && !m.pendentes
      return {...m,fechado,ordem,cards:fechado?ordem.filter(a=>a.lugar===1):[]}
    }).sort((a,b)=>b.mes.localeCompare(a.mes))
  }

  async function fotosDestaque(turma,meses){
    const destaque=meses.find(m=>m.cards.length) || meses.find(m=>m.ordem.length)
    if(!destaque) return
    const lideres=destaque.ordem.filter(a=>a.lugar===1)
    const {rows}=await pool.query(`SELECT id,foto_url FROM jogadores
      WHERE turma_id=$1 AND id=ANY($2::int[]) AND foto_url IS NOT NULL`,[turma,lideres.map(a=>a.id)])
    await Promise.all(rows.map(async a=>{
      const foto=await incluirUrlAssinadaFoto(a)
      lideres.find(c=>c.id===a.id).foto_url=foto.foto_url
    }))
  }

  // Os cards e as medalhas compartilham a mesma apuração, inclusive nos empates.
  async function consultarResultados(args){
    await apurar(args[0])
    const {rows}=await pool.query(`WITH partidas AS (
      SELECT e.*,date_trunc('month',e.dia::timestamp) AS mes
      FROM syngest_craque.eleicoes e JOIN jogos j ON j.id=e.jogo_id AND j.turma_id=e.turma_id
      WHERE e.turma_id=$1 AND j.status='FINALIZADO'
    ), contagem AS (
      SELECT c.*,g.total,sum(c.votos) OVER (PARTITION BY e.mes,c.jogador_id)::int AS votos_mes
      FROM partidas e JOIN syngest_craque.candidatos c USING(jogo_id)
      LEFT JOIN syngest_craque.cards g ON g.jogo_id=e.jogo_id AND g.jogador_id=c.jogador_id
      WHERE e.apurada_em IS NOT NULL
    ), premios AS (
      SELECT jogo_id,json_agg(json_build_object('id',jogador_id,'nome',nome,'camisa',camisa,
        'posicao',posicao,'votos',votos,'total',total,'meu',COALESCE(jogador_id=$4,false),'votos_mes',votos_mes)
        ORDER BY nome,jogador_id) AS cards
      FROM contagem WHERE total IS NOT NULL GROUP BY jogo_id
    )
    SELECT e.jogo_id,e.turma,e.dia::text AS dia,
      to_char(e.hora,'HH24:MI') AS hora,e.local_jogo,e.confronto,e.placar_a,e.placar_b,e.encerra_em,
      e.apurada_em IS NOT NULL AS encerrada,${votou} AS votou,
      e.apurada_em IS NULL AND e.encerra_em>now() AND NOT ${votou}
        AND EXISTS(SELECT 1 ${eleitor} AND c.jogador_id=$4) AS pode_votar,
      CASE WHEN e.apurada_em IS NOT NULL THEN COALESCE(p.cards,'[]'::json) END AS cards,
      to_char(now() AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') AS referencia,
      (date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')+interval '1 month')
        AT TIME ZONE 'America/Sao_Paulo' AS virada
      FROM partidas e LEFT JOIN premios p ON p.jogo_id=e.jogo_id
      ORDER BY (e.apurada_em IS NULL) DESC,e.dia DESC,e.hora DESC,e.jogo_id DESC`,args)
    const {referencia,virada}=rows[0] || {}
    const jogos=rows.map(({referencia,virada,...j})=>j)
    const meses=porMes(jogos,referencia)
    return {jogos,meses,virada}
  }

  // Mesma base de Minhas participações, em todo o histórico da turma.
  // Só uma ausência apurada interrompe a sequência. A mais recente tem faixa zero.
  async function frequenciaDoAtleta(turma,atleta){
    const {rows}=await pool.query(`
      WITH partidas AS (
        SELECT DISTINCT ON (j.id) j.id,j.data::date AS dia,j.hora,p.presente_real
        FROM jogos j JOIN presencas p ON p.jogo_id=j.id
        WHERE j.turma_id=$1 AND p.jogador_id=$2 AND j.status='FINALIZADO'
          AND j.data < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date + 1
        ORDER BY j.id,p.id DESC
      ), ordenadas AS (
        SELECT presente_real,COUNT(*) FILTER (WHERE NOT presente_real) OVER (
          ORDER BY dia DESC,hora DESC NULLS LAST,id DESC ROWS UNBOUNDED PRECEDING
        ) AS faixa
        FROM partidas
      ), sequencias AS (
        SELECT faixa,COUNT(*)::int AS tamanho FROM ordenadas
        WHERE presente_real IS TRUE GROUP BY faixa
      )
      SELECT COALESCE(SUM(tamanho),0)::int AS presencas,
             COALESCE(MAX(tamanho) FILTER (WHERE faixa=0),0) AS sequencia,
             COALESCE(MAX(tamanho),0) AS recorde
      FROM sequencias
      HAVING EXISTS (SELECT 1 FROM jogadores WHERE turma_id=$1 AND id=$2 AND status='ativo')
    `,[turma,atleta])
    return rows[0]
  }

  app.get("/meu-painel/:turmaId/conquistas",...acesso,async(req,res)=>{
    try{
      const args=parametros(req)
      const atleta=args[3]
      const frequencia=atleta && await frequenciaDoAtleta(args[0],atleta)
      if(!frequencia) return res.status(403).json({erro:"É preciso ter um atleta ativo vinculado nesta turma."})
      const {jogos,meses}=await consultarResultados(args)
      const ganhou=item=>item.cards?.some(c=>c.meu)
      res.json({...frequencia,titulos:jogos.filter(ganhou).length,meses:meses.filter(ganhou).length})
    }catch(err){
      console.error("Erro ao consultar conquistas",err.code)
      res.status(503).json({erro:"Não foi possível consultar suas conquistas. Tente novamente."})
    }
  })

  app.get(base,...acesso,async(req,res)=>{
    try {
      const args=parametros(req)
      const {jogos,meses,virada}=await consultarResultados(args)
      const painel=req.query.painel
      if(painel==="painel" || painel==="meuPainel"){
        await fotosDestaque(args[0],meses).catch(e=>console.error("Foto do craque indisponível",e.code))
      }
      res.set("Cache-Control","private, no-store")
      res.json({jogos,meses,virada,agora:Date.now()})
    } catch(err){falha(res,err)}
  })

  app.get(base+"/:jogoId/candidatos",...acesso,async(req,res)=>{
    try {
      const {rows}=await pool.query(`SELECT x.jogador_id AS id,x.nome,x.posicao,x.camisa,a.foto_url
        FROM syngest_craque.eleicoes e JOIN syngest_craque.candidatos x USING(jogo_id)
        JOIN jogos j ON j.id=e.jogo_id AND j.turma_id=e.turma_id AND j.status='FINALIZADO'
        LEFT JOIN jogadores a ON a.turma_id=e.turma_id AND a.id=x.jogador_id
        WHERE e.turma_id=$1 AND e.jogo_id=$5 AND x.jogador_id<>$4 AND e.apurada_em IS NULL
          AND e.encerra_em>now() AND NOT ${votou} AND EXISTS(SELECT 1 ${eleitor} AND c.jogador_id=$4)
        ORDER BY x.nome,x.jogador_id`,[...parametros(req),id(req)])
      exigirSumula(rows.length,"Votação indisponível ou voto já registrado.",409)
      res.json(await Promise.all(rows.map(a=>incluirUrlAssinadaFoto(a))))
    } catch(err){falha(res,err)}
  })

  app.post(base+"/:jogoId/voto",...acesso,async(req,res)=>{
    try {
      const jogo=id(req),escolha=req.body?.jogador_id
      const args=parametros(req)
      exigirSumula(Number.isInteger(escolha) && idElencoValido(escolha),"Escolha um atleta da partida.")
      exigirSumula(args[3] && escolha!==Number(args[3]),"Escolha outro jogador da partida.",403)
      await recuperacao.transacao(pool,async db=>{
        const {rowCount}=await db.query(`SELECT e.jogo_id FROM syngest_craque.eleicoes e
          JOIN jogos j ON j.id=e.jogo_id AND j.turma_id=e.turma_id AND j.status='FINALIZADO'
          WHERE e.turma_id=$1 AND e.jogo_id=$2 AND e.apurada_em IS NULL FOR UPDATE OF e`,[args[0],jogo])
        exigirSumula(rowCount,"Votação encerrada ou indisponível.",409)
        const registro=await db.query(`INSERT INTO syngest_craque.votantes(jogo_id,jogador_id,usuario_id)
          SELECT e.jogo_id,$4::int,$2::int FROM syngest_craque.eleicoes e
          WHERE e.turma_id=$1 AND e.jogo_id=$5 AND e.encerra_em>clock_timestamp()
            AND EXISTS(SELECT 1 ${eleitor} AND c.jogador_id=$4)
          ON CONFLICT DO NOTHING`,[...args,jogo])
        exigirSumula(registro.rowCount,"Voto já registrado, prazo encerrado ou participação não confirmada.",409)
        const soma=await db.query(`UPDATE syngest_craque.candidatos SET votos=votos+1
          WHERE jogo_id=$1 AND jogador_id=$2`,[jogo,escolha])
        exigirSumula(soma.rowCount,"O atleta não participou desta partida.",400)
      })
      res.json({ok:true})
    } catch(err){falha(res,err)}
  })
  return {abrir,apurar}
})()

function conferirParticipacao(presencas, corpo, rachao){
  // A resposta ao convite continua intacta. Quem jogou é decidido na conferência.
  const { conferencia, presentesReais, composicao } = corpo
  const respostas = new Map(presencas.map(p => [p.id, p.resposta]))
  exigirSumula(Array.isArray(conferencia) && conferencia.length === respostas.size &&
    conferencia.every(p => p && respostas.has(p.id) && respostas.get(p.id) === p.resposta && respostas.delete(p.id)),
    "A lista ou as respostas mudaram. Reabra o jogo e confira as presenças.", 409)

  const chaveParticipante = p => {
    if(Number.isSafeInteger(p) && p > 0) return "J:" + p
    if(p?.tipo === "CONVIDADO" && Number.isSafeInteger(p.id) && p.id > 0) return "C:" + p.id
    exigirSumula(false, "Identificação de participante inválida.")
  }
  const chaveDaPresenca = p => p.convidado_id == null ? "J:" + p.jogador_id : "C:" + p.convidado_id
  const participantesDoJogo = new Map(presencas.map(p => [chaveDaPresenca(p), p]))
  exigirSumula(participantesDoJogo.size === presencas.length, "Há participantes duplicados neste jogo.", 409)
  exigirSumula(Array.isArray(presentesReais) && presentesReais.length, "Indique quem jogou.")
  const presentesIds = new Set(presentesReais.map(chaveParticipante))
  exigirSumula(presentesIds.size === presentesReais.length && [...presentesIds].every(id => participantesDoJogo.get(id)?.nome),
    "Confira se há participantes repetidos ou de outro jogo.")

  const times = composicao?.equipes
  const numeros = rachao ? [1,2] : [1]
  exigirSumula(times && typeof times === "object" && !Array.isArray(times) &&
    Object.keys(times).length === numeros.length && numeros.every(n => Array.isArray(times[n]) && times[n].length),
    rachao ? "Informe quem jogou em cada um dos dois times." : "Confira a escalação da equipe.")
  const restantes = new Set(presentesIds)
  for(const n of numeros){
    for(const p of times[n]){
      exigirSumula(restantes.delete(chaveParticipante(p)), "Há participante ausente ou repetido na escalação.")
    }
  }
  exigirSumula(!restantes.size, "Inclua todos os presentes na escalação.")
  return { presentesIds, participantesDoJogo, chaveParticipante, chaveDaPresenca }
}

app.put("/jogos/:jogoId/finalizar", verificarToken, receberSumula, async (req, res) => {
  const client = await pool.connect()
  let transacaoIniciada = false
  try {
    const jogoId = Number(req.params.jogoId)
    const { composicao, placar } = req.body || {}
    exigirSumula(Number.isSafeInteger(jogoId) && jogoId > 0, "ID do jogo inválido.")
    await client.query("BEGIN")
    transacaoIniciada = true
    const { rows:[jogo] } = await client.query(
      `SELECT id, turma_id, status, tipo_jogo, (${inicioPartida} <= CURRENT_TIMESTAMP) AS ocorreu
       FROM jogos j WHERE id = $1 FOR UPDATE`, [jogoId])
    exigirSumula(jogo, "Jogo não encontrado.", 404)
    exigirSumula(await administraTurma(req.usuario.id, jogo.turma_id, client),
      "Apenas administradores desta turma podem finalizar jogos.", 403)
    exigirSumula(jogo.status === "AGENDADO", "Esta partida não está mais agendada. Atualize a lista.", 409)
    exigirSumula(jogo.ocorreu, "O jogo ainda não começou.", 403)

    const rachao = (jogo.tipo_jogo || "rachao") === "rachao"
    const golsValidos = n => Number.isInteger(n) && n >= 0 && n <= 99
    exigirSumula((rachao && placar == null) || (golsValidos(placar?.a) && golsValidos(placar?.b)),
      "Informe os dois lados do placar com números inteiros de 0 a 99.")

    const presencasResult = await client.query(
      `SELECT p.id, ${respostaJogoSQL} AS resposta, p.jogador_id, p.convidado_id,
              COALESCE(j.nome, c.nome) AS nome, COALESCE(j.posicao, c.posicao) AS posicao
       FROM presencas p
       LEFT JOIN jogadores j ON j.id = p.jogador_id AND j.turma_id = $2
       LEFT JOIN convidados_jogos c ON c.id = p.convidado_id AND c.jogo_id = p.jogo_id
       WHERE p.jogo_id = $1 ORDER BY nome, p.id FOR UPDATE OF p`, [jogoId, jogo.turma_id])
    const { presentesIds, participantesDoJogo, chaveParticipante, chaveDaPresenca } =
      conferirParticipacao(presencasResult.rows, req.body || {}, rachao)
    await salvarSumula(client, req, jogoId, jogo.turma_id)

    const nomesPresentes = []
    const nomesFaltaram = []

    // ---------------------------------------------
    // REGISTRA PRESENÇA REAL
    // ---------------------------------------------

    for(const presenca of presencasResult.rows){

      const chave = chaveDaPresenca(presenca)
      const foi = presentesIds.has(chave)

      if(presenca.convidado_id !== null){

        await client.query(
          `UPDATE presencas
           SET presente_real = $1
           WHERE jogo_id = $2
             AND convidado_id = $3`,
          [
            foi,
            jogoId,
            presenca.convidado_id
          ]
        )

        await client.query(
          `UPDATE convidados_jogos
           SET presente_real = $1
           WHERE id = $2
             AND jogo_id = $3`,
          [
            foi,
            presenca.convidado_id,
            jogoId
          ]
        )

      } else {

        await client.query(
          `UPDATE presencas
           SET presente_real = $1
           WHERE jogo_id = $2
             AND jogador_id = $3`,
          [
            foi,
            jogoId,
            presenca.jogador_id
          ]
        )

      }

      if(foi){
        nomesPresentes.push(presenca.nome)
      } else {
        nomesFaltaram.push(presenca.nome)
      }
    }

    // ---------------------------------------------
    // FINALIZA O JOGO
    // ---------------------------------------------

    await client.query(
      `UPDATE jogos
       SET status = 'FINALIZADO',
           placar_a = $4, placar_b = $5,
           presentes = $1,
           faltaram = $2
       WHERE id = $3`,
      [
        JSON.stringify(nomesPresentes),
        JSON.stringify(nomesFaltaram),
        jogoId, placar?.a ?? null, placar?.b ?? null
      ]
    )

    // ---------------------------------------------
    // SALVA A COMPOSIÇÃO FINAL DO JOGO
    // ---------------------------------------------

    await client.query(
      `DELETE FROM composicoes_jogos
       WHERE jogo_id = $1`,
      [jogoId]
    )

    for(const equipe of Object.keys(composicao.equipes)){

      const equipeNumero = Number(equipe)
      const participantesEquipe = composicao.equipes[equipe]

      for(let i = 0; i < participantesEquipe.length; i++){

        const participante = participantesEquipe[i]
        const chave = chaveParticipante(participante)
        const participanteFinal = participantesDoJogo.get(chave)

        if(!participanteFinal){
          throw new Error(
            `Participante ${chave} não encontrado nas presenças`
          )
        }

        if(participanteFinal.convidado_id !== null){

          await client.query(
            `INSERT INTO composicoes_jogos (
               jogo_id,
               jogador_id,
               convidado_id,
               jogador_nome,
               posicao,
               equipe,
               ordem
             )
             VALUES ($1, NULL, $2, $3, $4, $5, $6)`,
            [
              jogoId,
              participanteFinal.convidado_id,
              participanteFinal.nome,
              participanteFinal.posicao || null,
              equipeNumero,
              i + 1
            ]
          )

        } else {

          await client.query(
            `INSERT INTO composicoes_jogos (
               jogo_id,
               jogador_id,
               convidado_id,
               jogador_nome,
               posicao,
               equipe,
               ordem
             )
             VALUES ($1, $2, NULL, $3, $4, $5, $6)`,
            [
              jogoId,
              participanteFinal.jogador_id,
              participanteFinal.nome,
              participanteFinal.posicao || null,
              equipeNumero,
              i + 1
            ]
          )

        }
      }
    }

    // Usa as presenças conferidas acima. O aviso só fica disponível após o COMMIT.
    await aniversariosPush.jogos.registrar(client,jogoId,"avaliacao")
    await craquePartida.abrir(client,jogoId)
    await client.query("COMMIT")
    transacaoIniciada = false

    return res.json({
      ok: true,
      id: jogoId,
      status: "FINALIZADO",
      placar: placar ?? null,
      presentes: nomesPresentes,
      faltaram: nomesFaltaram
    })

  } catch(err){

    if(transacaoIniciada){
      await client.query("ROLLBACK")
    }

    if(err.statusSumula) return res.status(err.statusSumula).json({ erro: err.message })
    console.error(
      "ERRO AO FINALIZAR JOGO:",
      err
    )

    return res.status(500).json({
      erro: "Erro ao finalizar jogo"
    })

  } finally {

    client.release()

  }

})

app.post("/jogos/:jogoId/convidados", verificarToken, async (req, res) => {
  const client = await pool.connect();

  try {
    const jogoId = Number(req.params.jogoId);
    const usuarioId = req.usuario.id;

    const nome = String(req.body.nome || "").trim();
    const posicao = String(req.body.posicao || "").trim();

    if (!Number.isInteger(jogoId)) {
      return res.status(400).json({ erro: "ID do jogo inválido" });
    }

    if (!nome) {
      return res.status(400).json({ erro: "Informe o nome do convidado" });
    }

    if (nome.length > 120 || posicao.length > 80) {
      return res.status(400).json({
        erro: "Nome ou posição excede o limite permitido"
      });
    }

    const jogoResult = await client.query(
      `SELECT id, turma_id, status
       FROM jogos
       WHERE id = $1`,
      [jogoId]
    );

    if (jogoResult.rows.length === 0) {
      return res.status(404).json({ erro: "Jogo não encontrado" });
    }

    const jogo = jogoResult.rows[0];

    if (jogo.status !== "AGENDADO") {
      return res.status(403).json({
        erro: "Não é possível adicionar convidados a um jogo finalizado"
      });
    }

    if (!await administraTurma(usuarioId, jogo.turma_id, client)) {
      return res.status(403).json({erro:"Apenas administradores desta turma podem gerenciar jogos."})
    }

    await incluirCompeticoes(client, [jogo])
    if(jogo.competicao){
      return res.status(400).json({erro:"Jogos de competição aceitam apenas atletas inscritos."})
    }

    await client.query("BEGIN");

    const aberto = await bloquearInscricoes(client,jogoId)

    const convidadoResult = await client.query(
      `INSERT INTO convidados_jogos
         (jogo_id, nome, posicao, nivel)
       VALUES ($1, $2, $3, 'Prata')
       RETURNING id, jogo_id, nome, posicao, nivel`,
      [jogoId, nome, posicao || null]
    );

    const convidado = convidadoResult.rows[0];

    await client.query(
      `INSERT INTO presencas
         (jogo_id, jogador_id, convidado_id, resposta)
       VALUES ($1, NULL, $2, 'PENDENTE')`,
      [jogoId, convidado.id]
    );

    const inscricao=await registrarInscricao(client,aberto,null,convidado.id,"CONFIRMADO")
    await client.query("COMMIT");

    return res.status(201).json({
      ok: true,
      convidado,
      resposta: inscricao.resposta, posicao_fila: inscricao.posicao_fila, vagas: inscricao.vagas
    });

  } catch (err) {
    await client.query("ROLLBACK");

    if(err.statusSumula) return res.status(err.statusSumula).json({erro:err.message})
    console.error("ERRO AO ADICIONAR CONVIDADO:", err);

    return res.status(500).json({
      erro: "Erro ao adicionar convidado"
    });

  } finally {
    client.release();
  }
});

app.post("/jogos", verificarToken, async (req, res) => {
  const client = await pool.connect()

  try {

    const {
      data,
      hora,
      local,
      turma_id,
      tipo_jogo
    } = req.body

    const usuarioId = req.usuario.id
    const turmaId = Number(turma_id)

    const tipoJogo = tipo_jogo || "rachao"

    if(!Number.isInteger(turmaId)){
      return res.status(400).json({
        erro: "Turma inválida"
      })
    }

    if(!data || !hora || (!local && req.body.local_id==null)){
      return res.status(400).json({
        erro: "Data, hora e local são obrigatórios"
      })
    }

    if(!["rachao", "desafio"].includes(tipoJogo)){
      return res.status(400).json({
        erro: "Tipo de jogo inválido"
      })
    }

    if (!await administraTurma(usuarioId, turmaId, client)) {
      return res.status(403).json({erro:"Apenas administradores desta turma podem gerenciar jogos."})
    }

    await client.query("BEGIN")

  const [nomeLocal,...destinoJogo]=await agendaSemanal.resolverLocal(client,turmaId,req.body)
    const limite=req.body.limite_vagas ?? null
    if(limite!=null){
      exigirSumula(Number.isInteger(limite) && limite>=1 && limite<=32767,
        "Informe um limite inteiro de 1 a 32767 ou deixe em branco.")
      const tipo=await client.query("SELECT tipo_gestao FROM turmas WHERE id=$1 FOR SHARE",[turmaId])
      exigirSumula(tipo.rows[0]?.tipo_gestao==="mensalistas" && req.body.competicao_id==null,
        "O limite de vagas é exclusivo de turmas de mensalistas.")
    }

    if(tipoJogo==="rachao"){
      await agendaSemanal.reservarHorario(client,turmaId)
      const automatico=await client.query(`SELECT 1 FROM jogos WHERE turma_id=$1 AND data=$2::date
        AND hora=$3::time AND programacao_id IS NOT NULL AND status<>'CANCELADO'`,[turmaId,data,hora])
      exigirSumula(!automatico.rowCount,"Já existe um rachão semanal nesse dia e horário.",409)
    }

    // Cria o jogo
    const result = await client.query(
      `INSERT INTO jogos (
        data,
        hora,
        local,
        turma_id,
        tipo_jogo, limite_vagas,local_id,local_endereco,local_latitude,local_longitude,
        status
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'AGENDADO')
      RETURNING id`,
      [
        data,
        hora,
        nomeLocal,
        turmaId,
        tipoJogo, limite, ...destinoJogo
      ]
    )

    const jogoId = result.rows[0].id
    const nomeAdversario = req.body.adversario_id == null ? null :
      await vincularAdversario(client, turmaId, jogoId, tipoJogo, req.body.adversario_id)

      if(req.body.competicao_id != null){
      await vincularCompeticao(client, req, turmaId, jogoId, tipoJogo, nomeAdversario)
    } else {
      await agendaSemanal.convocar(client,jogoId,turmaId)
    }

  await aniversariosPush.jogos.registrar(client,jogoId,"novo")
    await client.query("COMMIT")

    res.status(201).json({
      ok: true,
      id: jogoId
    })

  } catch (err) {

    await client.query("ROLLBACK")

    if(err.statusSumula) return res.status(err.statusSumula).json({ erro: err.message })
    console.error("ERRO AO CRIAR JOGO:", err)

    res.status(500).json({
      erro: err.message
    })

  } finally {

    client.release()

  }
})

// Clientes antigos não podem apagar o histórico ou contornar o motivo obrigatório.
app.delete("/jogos/:id", verificarToken, async (req, res) => {

  try {

    const jogoId = Number(req.params.id)
    const usuarioId = req.usuario.id

    if(!Number.isInteger(jogoId)){
      return res.status(400).json({
        erro: "ID do jogo inválido"
      })
    }

    // Busca o jogo e identifica a turma dele
    const jogo = await pool.query(
      `SELECT id, turma_id
       FROM jogos
       WHERE id = $1`,
      [jogoId]
    )

    if(jogo.rows.length === 0){
      return res.status(404).json({
        erro: "Jogo não encontrado"
      })
    }

    const turmaId = jogo.rows[0].turma_id

    if (!await administraTurma(usuarioId, turmaId, pool)) {
      return res.status(403).json({erro:"Apenas administradores desta turma podem gerenciar jogos."})
    }

    return res.status(409).json({erro:"A exclusão foi substituída pelo cancelamento com motivo. Atualize a página."})
  } catch(err) {
    console.error("ERRO AO EXCLUIR JOGO:", err)

    res.status(500).json({
      erro: err.message
    })

  }

})

// AVALIAÇÕES JOGOS

app.get("/avaliacoes/pendentes/:turmaId", verificarToken, async (req, res) => {

  try {

    const turmaId = Number(req.params.turmaId)
    const usuarioId = req.usuario.id

    if(!Number.isInteger(turmaId)){
      return res.status(400).json({
        erro: "Turma inválida"
      })
    }

    // Identifica o jogador vinculado à conta nesta turma
    const vinculo = await pool.query(
      `SELECT ut.jogador_id FROM syngest_convites.vinculos_ativos ut
       JOIN jogadores atleta ON atleta.id=ut.jogador_id AND atleta.turma_id=ut.turma_id
       WHERE ut.usuario_id=$1 AND ut.turma_id=$2 AND ut.perfil IN ('JOGADOR','ADMIN')`,
      [usuarioId, turmaId]
    )

    if(
      vinculo.rows.length === 0 ||
      !vinculo.rows[0].jogador_id
    ){
      return res.json([])
    }

    const jogadorId = vinculo.rows[0].jogador_id

    // Busca jogos finalizados, com presença real,
    // que ainda não foram avaliados por este jogador
    const resultado = await pool.query(
      `SELECT
         j.id AS jogo_id,
         j.data,
         j.hora,
         j.local,
         j.tipo_jogo
       FROM jogos j
       INNER JOIN turmas t ON t.id = j.turma_id AND t.tipo_gestao = 'mensalistas'
       INNER JOIN presencas p
         ON p.jogo_id = j.id
       LEFT JOIN avaliacoes_jogos a
         ON a.jogo_id = j.id
         AND a.jogador_id = p.jogador_id
       WHERE j.turma_id = $1
         AND p.jogador_id = $2
         AND j.status = 'FINALIZADO'
         AND p.presente_real = TRUE
         AND a.id IS NULL
       ORDER BY j.data DESC, j.hora DESC`,
      [turmaId, jogadorId]
    )

    res.json(resultado.rows)

  } catch(err) {

    console.error(
      "ERRO AO BUSCAR AVALIAÇÕES PENDENTES:",
      err
    )

    res.status(500).json({
      erro: "Erro ao buscar avaliações pendentes"
    })

  }

})

app.post("/avaliacoes", verificarToken, async (req, res) => {

  try {

    const usuarioId = req.usuario.id

    const {
      jogo_id,
      nota_equipe,
      nota_defesa,
      nota_ataque,
      nota_organizacao,
      nota_adversario,
      nota_nivel_jogo,
      comentario
    } = req.body

    const jogoId = Number(jogo_id)

    if(!Number.isInteger(jogoId)){
      return res.status(400).json({
        erro: "Jogo inválido"
      })
    }

    const notas = [
      nota_equipe,
      nota_defesa,
      nota_ataque,
      nota_organizacao,
      nota_adversario,
      nota_nivel_jogo
    ]

    if(!notas.every(nota =>
      Number.isInteger(nota) &&
      nota >= 1 &&
      nota <= 5
    )){
      return res.status(400).json({
        erro: "Todas as notas devem ser de 1 a 5"
      })
    }

    // Identifica o jogador vinculado à conta
    const vinculo = await pool.query(
      `SELECT ut.jogador_id FROM syngest_convites.vinculos_ativos ut
       JOIN jogadores atleta ON atleta.id=ut.jogador_id AND atleta.turma_id=ut.turma_id
       JOIN jogos jogo ON jogo.turma_id=ut.turma_id
       WHERE ut.usuario_id=$1 AND jogo.id=$2 AND ut.perfil IN ('JOGADOR','ADMIN')`,
      [usuarioId, jogoId]
    )

    if(
      vinculo.rows.length === 0 ||
      !vinculo.rows[0].jogador_id
    ){
      return res.status(403).json({
        erro: "Jogador não vinculado à turma deste jogo"
      })
    }

    const jogadorId = vinculo.rows[0].jogador_id

    // Confirma que o jogo foi finalizado e
    // que o jogador esteve presente de verdade
    const presenca = await pool.query(
      `SELECT j.id
       FROM jogos j
       INNER JOIN turmas t ON t.id = j.turma_id AND t.tipo_gestao = 'mensalistas'
       INNER JOIN presencas p
         ON p.jogo_id = j.id
       WHERE j.id = $1
         AND j.status = 'FINALIZADO'
         AND p.jogador_id = $2
         AND p.presente_real = TRUE`,
      [jogoId, jogadorId]
    )

    if(presenca.rows.length === 0){
      return res.status(403).json({
        erro: "Você não pode avaliar este jogo"
      })
    }

    const resultado = await pool.query(
      `INSERT INTO avaliacoes_jogos (
         jogo_id,
         jogador_id,
         nota_equipe,
         nota_defesa,
         nota_ataque,
         nota_organizacao,
         nota_adversario,
         nota_nivel_jogo,
         comentario
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (jogo_id, jogador_id) DO NOTHING
       RETURNING id`,
      [
        jogoId,
        jogadorId,
        nota_equipe,
        nota_defesa,
        nota_ataque,
        nota_organizacao,
        nota_adversario,
        nota_nivel_jogo,
        typeof comentario === "string"
          ? comentario.trim().slice(0, 2000)
          : null
      ]
    )

    if(resultado.rows.length === 0){
      return res.status(409).json({
        erro: "Você já avaliou este jogo"
      })
    }

    res.status(201).json({
      ok: true,
      mensagem: "Avaliação registrada com sucesso"
    })

  } catch(err) {

    console.error("ERRO AO SALVAR AVALIAÇÃO:", err)

    res.status(500).json({
      erro: "Erro ao salvar avaliação"
    })

  }

})


app.get("/avaliacoes/:jogoId", verificarToken, async (req, res) => {

  try {

    const jogoId = Number(req.params.jogoId)

    if (!Number.isInteger(jogoId) || jogoId <= 0) {
      return res.status(400).json({
        erro: "Jogo inválido"
      })
    }

    const alvo = await pool.query("SELECT turma_id FROM jogos WHERE id=$1",[jogoId])
    if (!alvo.rowCount || !await administraTurma(req.usuario.id, alvo.rows[0].turma_id)) {
      return res.status(403).json({erro:"Apenas administradores da turma podem consultar as avaliações."})
    }
    const resultado = await pool.query(
      `SELECT
         a.jogo_id,
         a.jogador_id,
         j.nome AS jogador_nome,
         a.nota_equipe,
         a.nota_defesa,
         a.nota_ataque,
         a.nota_organizacao,
         a.nota_adversario,
         a.nota_nivel_jogo,
         a.comentario
       FROM avaliacoes_jogos a
       INNER JOIN jogadores j
         ON j.id = a.jogador_id
       INNER JOIN jogos jo
         ON jo.id = a.jogo_id
       INNER JOIN turmas t ON t.id = jo.turma_id AND t.tipo_gestao = 'mensalistas'
       WHERE a.jogo_id = $1
       ORDER BY j.nome ASC`,
      [jogoId]
    )

    res.json(resultado.rows)

  } catch (err) {

    console.error("ERRO AO CONSULTAR AVALIAÇÕES:", err)

    res.status(500).json({
      erro: "Erro ao consultar avaliações"
    })

  }

})


// TURMAS

app.get("/avaliacoes/ranking/:turmaId", ...acessoAdminTurma, async (req, res) => {

  try {

    const turmaId = Number(req.params.turmaId)

    if (!Number.isInteger(turmaId) || turmaId <= 0) {
      return res.status(400).json({
        erro: "Turma inválida"
      })
    }

    const resultado = await pool.query(
      `SELECT
         j.id AS jogo_id,
         j.data,
         j.hora,
         j.local,
         COUNT(a.id)::INTEGER AS total_avaliacoes,
         ROUND(
           AVG(
             (
               a.nota_equipe +
               a.nota_defesa +
               a.nota_ataque +
               a.nota_organizacao +
               a.nota_adversario +
               a.nota_nivel_jogo
             )::NUMERIC / 6
           ),
           2
         ) AS media_geral
       FROM jogos j
       INNER JOIN turmas t ON t.id = j.turma_id AND t.tipo_gestao = 'mensalistas'
       INNER JOIN avaliacoes_jogos a
         ON a.jogo_id = j.id
       WHERE j.turma_id = $1
         AND j.status = 'FINALIZADO'
       GROUP BY j.id, j.data, j.hora, j.local
       ORDER BY j.data DESC, j.hora DESC`,
      [turmaId]
    )

    res.json(resultado.rows)

  } catch (err) {

    console.error("ERRO AO CARREGAR RANKING DE AVALIAÇÕES:", err)

    res.status(500).json({
      erro: "Erro ao carregar ranking de avaliações"
    })

  }

})


app.get("/turmas/:turmaId", ...acessoAdminTurma, async (req, res) => {
  try {
    const id = req.params.turmaId

    const result = await pool.query(
      `SELECT t.*, ${dadosValoresSQL}, ${calendarioTurmaSQL} AS meses_sem_cobranca FROM turmas t WHERE t.id = $1`,
      [id]
    )

    res.json(configurarValores(result.rows[0]))

  } catch (err) {
    console.error("ERRO TURMA:", err)
    res.status(500).json({ erro: "Erro ao buscar turma" })
  }
})

// ===============MODALIDADE================

app.put("/turmas/:turmaId", ...acessoAdminTurma, async (req,res) => {
  const {nome,modalidade}=req.body || {}
  const id = req.params.turmaId
  try {
    if (nome != null) {
      if (typeof nome!=="string" || !nome.trim() || nome.length>120 || /[<>]/.test(nome)) {
        return res.status(400).json({erro:"Nome de turma inválido."})
      }
      await pool.query("UPDATE turmas SET nome=$1 WHERE id=$2",[nome.trim(),id])
    } else {
      if (!["futebol","futebol7","volei","basquete","handebol","futsal"].includes(modalidade)) {
        return res.status(400).json({erro:"Modalidade inválida."})
      }
      await pool.query("UPDATE turmas SET modalidade=$1 WHERE id=$2",[modalidade,id])
    }
    res.json({ok:true})
  } catch {
    res.status(500).json({erro:"Erro ao atualizar turma."})
  }
})

//============== OUTRAS RECEITAS ================

app.post("/receitas", verificarToken, async (req, res) => {

  const { descricao, valor, turma_id } = req.body

  try{
    if (!await administraTurma(req.usuario.id,turma_id)) return res.status(403).json({erro:"Sem acesso ao financeiro desta turma."})

    if(!/^-?\d{1,15}(\.\d{1,2})?$/.test(String(valor)) || !["number","string"].includes(typeof valor))
      return res.status(400).json({erro:"Informe um valor com até duas casas decimais."})
    await pool.query(
      `INSERT INTO receitas (descricao, valor, turma_id, data) VALUES ($1,$2,$3,${hojeCaixaSQL})`,
      [descricao, valor, turma_id]
    )

    res.json({ ok: true })

  }catch(err){
    if(erroMesFechado(res,err)) return
    res.status(500).json({ erro: "Erro ao salvar receita" })
  }
})

app.get("/receitas/:turmaId", ...acessoAdminTurma, async (req, res) => {

  const { turmaId } = req.params

  try{

    const result = await pool.query(
      "SELECT * FROM receitas WHERE turma_id = $1 ORDER BY data DESC",
      [turmaId]
    )

    res.json(result.rows)

  }catch(err){
    res.status(500).json({ erro: "Erro ao buscar receitas" })
  }
})

app.delete("/receitas/:id", verificarToken, async (req, res) => {

  const { id } = req.params

  try{
    const alvo = await pool.query("SELECT turma_id FROM receitas WHERE id=$1",[id])
    if (!alvo.rowCount || !await administraTurma(req.usuario.id,alvo.rows[0].turma_id)) {
      return res.status(403).json({erro:"Sem acesso ao financeiro desta turma."})
    }
    await pool.query("DELETE FROM receitas WHERE id=$1 AND turma_id=$2",[id,alvo.rows[0].turma_id])
    res.json({ ok: true })
  }catch(err){
    if(erroMesFechado(res,err)) return
    res.status(500).json({ erro: "Erro ao excluir receita" })
  }
})

// ================= DASHBOARD =================
// Painel administrativo. Uma única leitura, sem gerar jogos, avisos ou cobranças.
const instantePainel="CURRENT_TIMESTAMP"
const basePendencias=`WITH turma AS (
  SELECT t.id,t.tipo_gestao,t.dia_vencimento,(${instantePainel} AT TIME ZONE 'America/Sao_Paulo')::date AS hoje
  FROM turmas t JOIN syngest_convites.vinculos_ativos u ON u.turma_id=t.id
  WHERE t.id=$1 AND u.id=$2 AND u.usuario_id=$3 AND u.perfil='ADMIN'
    AND t.tipo_gestao IN ('mensalistas','equipe_amadora')
), atrasos AS (
  SELECT a.id,a.nome,m.referencia::date AS mes,v.vence
  FROM turma t JOIN jogadores a ON a.turma_id=t.id
  CROSS JOIN LATERAL generate_series(
    date_trunc('month',GREATEST(a.data_cadastro::date,a.cobranca_desde)::timestamp),
    date_trunc('month',t.hoje::timestamp),interval '1 month'
  ) m(referencia)
  CROSS JOIN LATERAL (SELECT LEAST(m.referencia::date+(t.dia_vencimento-1),
    (m.referencia+interval '1 month')::date-1) AS vence) v
  WHERE t.tipo_gestao='mensalistas' AND a.status='ativo' AND a.mensalista_isento IS NOT TRUE
    AND a.data_cadastro IS NOT NULL AND v.vence<=t.hoje
    AND NOT EXISTS (SELECT 1 FROM meses_sem_cobranca f WHERE f.turma_id=t.id AND f.referencia=m.referencia::date)
    AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.turma_id=t.id AND p.jogador_id=a.id
      AND p.mes=($4::text[])[extract(month FROM m.referencia)::int]
      AND COALESCE(p.ano_referencia,extract(year FROM p.data)::int)=extract(year FROM m.referencia)::int)
    AND NOT EXISTS (SELECT 1 FROM syngest_financeiro.confirmacoes c
      WHERE c.turma_id=t.id AND c.jogador_id=a.id AND c.referencia=m.referencia::date AND c.situacao='pendente')
)`

const resumoPendencias=`${basePendencias}, agenda AS (
  SELECT j.id,j.local,j.data,j.hora,${inicioPartida}<=${instantePainel} AS ocorreu,
    CASE WHEN t.tipo_gestao='mensalistas' AND j.limite_vagas IS NOT NULL AND ${inicioPartida}>${instantePainel}
      THEN (SELECT count(*)::int FROM presencas p WHERE p.jogo_id=j.id AND p.fila_desde IS NOT NULL)
      ELSE 0 END AS espera
  FROM turma t JOIN jogos j ON j.turma_id=t.id WHERE j.status='AGENDADO'
)
SELECT t.id AS turma_id,t.tipo_gestao,to_char(t.hoje,'YYYY-MM-DD') AS hoje,
  (SELECT count(*)::int FROM jogadores a WHERE a.turma_id=t.id AND a.status='ativo'
    AND ${aniversarioEm("a.nascimento","t.hoje")}) AS aniversarios,
  COALESCE((SELECT json_agg(json_build_object('id',j.id,'local',j.local,'data',to_char(j.data,'DD/MM/YYYY'),
    'hora',to_char(j.hora::time,'HH24:MI'),'ocorreu',j.ocorreu,'espera',j.espera) ORDER BY j.data,j.hora,j.id)
    FROM agenda j WHERE j.ocorreu OR j.espera>0),'[]'::json) AS jogos,
  CASE WHEN t.tipo_gestao='mensalistas' THEN json_build_object(
    'comprovantes',(SELECT count(*) FROM syngest_financeiro.confirmacoes c
      JOIN jogadores a ON a.id=c.jogador_id AND a.turma_id=t.id WHERE c.turma_id=t.id AND c.situacao='pendente'),
    'atrasos',(SELECT count(*) FROM atrasos)) END AS financeiro
FROM turma t`

// Nomes e competências são consultados somente ao abrir a lista de atrasos.
const detalhesAtrasos=`${basePendencias}
  SELECT t.id AS turma_id,COALESCE((SELECT json_agg(json_build_object('id',a.id,'nome',a.nome,
    'referencia',to_char(a.mes,'YYYY-MM'),'vencimento',to_char(a.vence,'DD/MM/YYYY'))
    ORDER BY a.mes DESC,a.nome,a.id) FROM atrasos a),'[]'::json) AS itens
  FROM turma t WHERE t.tipo_gestao='mensalistas'`

app.get("/dashboard/:turmaId/pendencias",...acessoAdminTurma,async(req,res)=>{
  try {
    const {rows:[dados]}=await pool.query(req.query.atrasos==="1"?detalhesAtrasos:resumoPendencias,
      [req.params.turmaId,req.usuarioTurma.id,req.usuario.id,mesesCobranca])
    if(!dados) return res.status(403).json({erro:"Esta consulta não está disponível para o seu perfil nesta turma."})
    if(!dados.financeiro) delete dados.financeiro
    res.json(dados)
  } catch(e) {
    console.error("Falha ao consultar pendências do painel",e.code)
    res.status(503).json({erro:"Não foi possível carregar a Central de Pendências."})
  }
})

app.get("/dashboard/:turmaId", ...acessoAdminTurma, async (req, res) => {
  try {
    const { turmaId } = req.params

        // Jogador não pode acessar o dashboard
    if (req.usuarioTurma?.perfil === "JOGADOR") {
      return res.status(403).json({
        erro: "Você não tem permissão para acessar o dashboard"
      })
    }

    // 🔹 TOTAL JOGADORES ATIVOS
    const jogadores = await pool.query(
      "SELECT COUNT(*) FROM jogadores WHERE turma_id = $1 AND status = 'ativo'",
      [turmaId]
    )

    // 🔹 PAGAMENTOS
    const pagamentos = await pool.query(
      "SELECT *, COALESCE(ano_referencia,EXTRACT(YEAR FROM data)::int) AS ano FROM pagamentos WHERE turma_id = $1",
      [turmaId]
    )

    // 🔹 DESPESAS
    const despesas = await pool.query(
      "SELECT * FROM despesas WHERE turma_id = $1",
      [turmaId]
    )

    // 🔹 OUTRAS RECEITAS
const receitas = await pool.query(
  "SELECT * FROM receitas WHERE turma_id = $1",
  [turmaId]
)

    // 🔹 CALCULOS
    const quantidadePagamentos = pagamentos.rows.length

    const totalPagamentos = pagamentos.rows.reduce(
  (acc, p) => acc + Number(p.valor),
  0
)
const totalReceitas = receitas.rows.reduce(
  (acc, r) => acc + Number(r.valor),
  0
)
const totalAno = totalPagamentos + totalReceitas

    const totalDespesas = despesas.rows.reduce((acc, d) => acc + Number(d.valor), 0)

    const saldo = totalAno - totalDespesas

    // 🔹 MES ATUAL
    const nomesMeses = [
  "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"
    ]

    const agora = new Date().toLocaleDateString("sv-SE",{timeZone:"America/Sao_Paulo"})
    const mesAtual = nomesMeses[Number(agora.slice(5,7))-1]

    const totalPagamentosMes = pagamentos.rows
  .filter(p => p.mes === mesAtual && p.ano === Number(agora.slice(0,4)))
  .reduce((acc, p) => acc + Number(p.valor), 0)

const totalReceitasMes = receitas.rows
  .filter(r => {

    let data = new Date(r.data)

    return nomesMeses[data.getMonth()] === mesAtual
  })
  .reduce((acc, r) => acc + Number(r.valor), 0)

const totalMesAtual =
  totalPagamentosMes + totalReceitasMes

    res.json({
      totalJogadores: Number(jogadores.rows[0].count),
      totalPagamentos,
      totalMesAtual,
      totalAno,
      totalDespesas,
      saldo
    })

  } catch (err) {
    console.error("Erro dashboard:", err)
    res.status(500).json({ erro: err.message })
  }
})

// ================= PARTICIPAÇÕES DA TURMA =================
app.get("/dashboard/:turmaId/participacoes", ...acessoAdminTurma, async (req, res) => {

  try {

    const { turmaId } = req.params

    // Jogador não pode acessar o dashboard
    if (req.usuarioTurma?.perfil === "JOGADOR") {
      return res.status(403).json({
        erro: "Você não tem permissão para acessar o dashboard"
      })
    }

    
const resultado = await pool.query(
  `SELECT
     COUNT(*) FILTER (
       WHERE p.jogador_id IS NOT NULL
     )::INTEGER AS "totalMensalistas",

     COUNT(*) FILTER (
       WHERE p.convidado_id IS NOT NULL
     )::INTEGER AS "totalConvidados",

     COUNT(DISTINCT j.id)::INTEGER AS "totalJogos"

   FROM presencas p

   INNER JOIN jogos j
     ON j.id = p.jogo_id

   WHERE j.turma_id = $1
     AND j.status = 'FINALIZADO'
     AND p.presente_real = TRUE
     AND j.data >= CURRENT_DATE - INTERVAL '29 days'
     AND j.data < CURRENT_DATE + INTERVAL '1 day'`,
  [turmaId]
)

    res.json(resultado.rows[0])

  } catch (err) {

    console.error("Erro participações dashboard:", err)

    res.status(500).json({
      erro: "Erro ao buscar participações da turma"
    })

  }

})


 // ================= RELATÓRIO DE PARTICIPAÇÕES =================
app.get("/relatorios/:turmaId/participacoes", ...acessoAdminTurma, async (req, res) => {

  try {

    const { turmaId } = req.params
    const { dataInicial, dataFinal } = req.query

    // Jogador não pode acessar relatórios administrativos
    if (req.usuarioTurma?.perfil === "JOGADOR") {
      return res.status(403).json({
        erro: "Você não tem permissão para acessar este relatório"
      })
    }

    // Validar período informado
    if (!dataInicial || !dataFinal) {
      return res.status(400).json({
        erro: "Informe a data inicial e a data final"
      })
    }

    if (dataInicial > dataFinal) {
      return res.status(400).json({
        erro: "A data inicial não pode ser posterior à data final"
      })
    }

    const resultado = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE p.jogador_id IS NOT NULL
         )::INTEGER AS "totalMensalistas",

         COUNT(*) FILTER (
           WHERE p.convidado_id IS NOT NULL
         )::INTEGER AS "totalConvidados"

       FROM presencas p

       INNER JOIN jogos j
         ON j.id = p.jogo_id

       WHERE j.turma_id = $1
         AND j.status = 'FINALIZADO'
         AND p.presente_real = TRUE
         AND j.data >= $2::date
         AND j.data < ($3::date + INTERVAL '1 day')`,
      [turmaId, dataInicial, dataFinal]
    )

    res.json({
      dataInicial,
      dataFinal,
      ...resultado.rows[0]
    })

  } catch (err) {

    console.error("Erro relatório participações:", err)

    res.status(500).json({
      erro: "Erro ao gerar relatório de participações"
    })

  }

})


// ================= COMPETIÇÕES =================
// Identidade visual. Uma imagem pequena por time, nunca uma cópia por partida.
const rotaTimes = "/identidade/:turmaId"

async function temCadastroTimes(db) {
  const r = await db.query("SELECT to_regclass('adversarios_turma') IS NOT NULL AS pronta")
  return r.rows[0].pronta
}

async function prepararCadastroTimes() {
  if (await temCadastroTimes(pool)) return
  const db = await pool.connect()
  try {
    await db.query("BEGIN")
    await db.query("SELECT pg_advisory_xact_lock(71291, 4022)")
    await db.query(`
      CREATE TABLE IF NOT EXISTS escudos_turmas (
        turma_id INTEGER PRIMARY KEY REFERENCES turmas(id) ON DELETE CASCADE,
        escudo BYTEA NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adversarios_turma (
        id SERIAL PRIMARY KEY,
        turma_id INTEGER NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
        nome VARCHAR(120) NOT NULL CHECK (btrim(nome) <> ''),
        escudo BYTEA
      );
      CREATE UNIQUE INDEX IF NOT EXISTS adversarios_nome_por_turma
        ON adversarios_turma (turma_id, lower(nome));
      CREATE TABLE IF NOT EXISTS jogos_adversarios (
        jogo_id INTEGER PRIMARY KEY REFERENCES jogos(id) ON DELETE CASCADE,
        adversario_id INTEGER NOT NULL REFERENCES adversarios_turma(id) ON DELETE RESTRICT,
        nome_no_jogo VARCHAR(120) NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jogos_por_adversario ON jogos_adversarios(adversario_id)
    `)
    await db.query("COMMIT")
  } catch (err) {
    await db.query("ROLLBACK")
    throw err
  } finally {
    db.release()
  }
}

function escudoPublico(bytes) {
  return bytes ? "data:image/webp;base64," + bytes.toString("base64") : null
}

async function normalizarEscudo(dado) {
  if (dado === null) return null
  const erro = () => Object.assign(new Error("Use um escudo PNG, JPG ou WebP válido."), { statusCadastro: 400 })
  if (typeof dado !== "string" || dado.length > 480000 ||
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(dado)) throw erro()
  try {
    const imagem = sharp(Buffer.from(dado.split(",")[1], "base64"), { limitInputPixels: 16000000, failOn: "error" })
    const info = await imagem.metadata()
    if (!["png","jpeg","webp"].includes(info.format) || info.pages > 1) throw erro()
    return await imagem.rotate().resize(256, 256, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 88 }).toBuffer()
  } catch {
    throw erro()
  }
}

function responderErroTimes(res, err) {
  if (err.statusCadastro) return res.status(err.statusCadastro).json({erro: err.message})
  if (err.code === "23505") return res.status(409).json({erro: "Já existe um adversário com esse nome nesta turma."})
  console.error("Erro no cadastro de times:", err.code)
  return res.status(500).json({erro: "Não foi possível acessar o cadastro de times."})
}

app.get(rotaTimes, verificarToken, verificarAcessoTurma, async (req, res) => {
  try {
    const turma = Number(req.params.turmaId)
    if (!idElencoValido(turma)) return res.status(400).json({erro: "Turma inválida."})
    if (!await temCadastroTimes(pool)) return res.json({escudo:null, adversarios:[]})
    const [clube, lista] = await Promise.all([
      pool.query("SELECT escudo FROM escudos_turmas WHERE turma_id=$1", [turma]),
      pool.query(`SELECT a.id, a.nome, a.escudo FROM adversarios_turma a WHERE a.turma_id=$1
        AND ($2::boolean OR EXISTS (SELECT 1 FROM jogos_adversarios v JOIN jogos j ON j.id=v.jogo_id
          WHERE v.adversario_id=a.id AND j.turma_id=a.turma_id)) ORDER BY lower(a.nome), a.id`,
        [turma,req.usuarioTurma.perfil==="ADMIN"])
    ])
    res.json({
      escudo: escudoPublico(clube.rows[0]?.escudo),
      adversarios: lista.rows.map(a => ({id:a.id, nome:a.nome, escudo:escudoPublico(a.escudo)}))
    })
  } catch (err) { responderErroTimes(res,err) }
})

async function adminDoTime(req,res,next) {
  const turma = Number(req.params.turmaId)
  if (!idElencoValido(turma)) return res.status(400).json({erro:"Turma inválida."})
  try {
    const acesso = await pool.query(`SELECT 1 FROM turmas t
      JOIN syngest_convites.vinculos_ativos u ON u.turma_id=t.id
      WHERE t.id=$1 AND u.usuario_id=$2 AND u.perfil='ADMIN'
      AND t.tipo_gestao IN ('mensalistas','equipe_amadora')`, [turma,req.usuario.id])
    if (!acesso.rowCount) return res.status(403).json({erro:"Somente administradores da turma podem editar os times."})
    req.timeId = turma
    next()
  } catch (err) { responderErroTimes(res,err) }
}

const edicaoTime = [verificarToken, verificarAcessoTurma, adminDoTime]
app.put(rotaTimes + "/escudo", ...edicaoTime, async (req,res) => {
  try {
    const escudo = await normalizarEscudo(req.body?.escudo)
    if (escudo) {
      await prepararCadastroTimes()
      await pool.query(`INSERT INTO escudos_turmas (turma_id,escudo) VALUES ($1,$2)
        ON CONFLICT (turma_id) DO UPDATE SET escudo=excluded.escudo`, [req.timeId,escudo])
    } else if (await temCadastroTimes(pool)) {
      await pool.query("DELETE FROM escudos_turmas WHERE turma_id=$1", [req.timeId])
    }
    res.json({escudo:escudoPublico(escudo)})
  } catch (err) { responderErroTimes(res,err) }
})

async function salvarAdversario(req,res) {
  try {
    const editar = req.method === "PUT"
    const id = Number(req.params.adversarioId)
    const nome = typeof req.body?.nome === "string" ? req.body.nome.normalize("NFC").trim().replace(/\s+/g," ") : ""
    if (!nome || nome.length>120 || /[<>\u0000-\u001f]/.test(nome)) {
      return res.status(400).json({erro:"Informe o nome do adversário com até 120 caracteres."})
    }
    if (editar && !idElencoValido(id)) return res.status(400).json({erro:"Adversário inválido."})
    const alterarImagem = req.body.escudo !== undefined
    const escudo = alterarImagem ? await normalizarEscudo(req.body.escudo) : null
    await prepararCadastroTimes()
    const r = editar
      ? await pool.query(`UPDATE adversarios_turma SET nome=$1, escudo=CASE WHEN $5 THEN $2 ELSE escudo END
          WHERE turma_id=$3 AND id=$4 RETURNING id,nome,escudo`, [nome,escudo,req.timeId,id,alterarImagem])
      : await pool.query(`INSERT INTO adversarios_turma (nome,escudo,turma_id)
          VALUES ($1,$2,$3) RETURNING id,nome,escudo`, [nome,escudo,req.timeId])
    const time = r.rows[0]
    if (!time) return res.status(404).json({erro:"Adversário não encontrado nesta turma."})
    res.status(editar ? 200 : 201).json({...time,escudo:escudoPublico(time.escudo)})
  } catch (err) { responderErroTimes(res,err) }
}
app.post(rotaTimes + "/adversarios", ...edicaoTime, salvarAdversario)
app.put(rotaTimes + "/adversarios/:adversarioId", ...edicaoTime, salvarAdversario)

async function vincularAdversario(db, turma, jogo, tipo, id) {
  exigirSumula(tipo === "desafio" && idElencoValido(id), "Selecione um adversário válido para o desafio.")
  if (!await temCadastroTimes(db)) exigirSumula(false, "Adversário não encontrado nesta turma.", 404)
  const r = await db.query(`INSERT INTO jogos_adversarios (jogo_id,adversario_id,nome_no_jogo)
    SELECT $1,id,nome FROM adversarios_turma WHERE id=$2 AND turma_id=$3 RETURNING nome_no_jogo`,
    [jogo,id,turma])
  exigirSumula(r.rowCount, "Adversário não encontrado nesta turma.", 404)
  return r.rows[0].nome_no_jogo
}

async function incluirAdversarios(db, jogos) {
  if (!jogos.length || !await temCadastroTimes(db)) return
  const r = await db.query(`SELECT v.jogo_id, v.adversario_id, v.nome_no_jogo
    FROM jogos_adversarios v JOIN jogos j ON j.id=v.jogo_id
    JOIN adversarios_turma a ON a.id=v.adversario_id AND a.turma_id=j.turma_id
    WHERE v.jogo_id=ANY($1::int[])`, [jogos.map(j=>j.id)])
  const vinculos = new Map(r.rows.map(v=>[Number(v.jogo_id),v]))
  for (const j of jogos) {
    const v = vinculos.get(Number(j.id))
    if (v) {
      j.adversario_id = v.adversario_id
      j.adversario_nome = v.nome_no_jogo
    }
  }
}

// O primeiro cadastro válido cria a estrutura. Consultar uma lista vazia não grava dados.
let criacaoCompeticoes

function criarTabelaCompeticoes(){
  if(!criacaoCompeticoes){
    criacaoCompeticoes = pool.query(`
      CREATE TABLE IF NOT EXISTS competicoes (
        id SERIAL PRIMARY KEY,
        turma_id INTEGER NOT NULL REFERENCES turmas(id),
        nome VARCHAR(120) NOT NULL CHECK (btrim(nome) <> ''),
        temporada VARCHAR(30) NOT NULL DEFAULT '',
        organizador VARCHAR(120) NOT NULL DEFAULT '',
        criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS competicoes_edicao_unica
        ON competicoes (turma_id, lower(nome), lower(temporada), lower(organizador));
    `).finally(() => { criacaoCompeticoes = null })
  }
  return criacaoCompeticoes
}

async function verificarAdminCompeticao(req, res, next){
  const turmaId = Number(req.params.turmaId)
  if(!Number.isSafeInteger(turmaId) || turmaId <= 0 || turmaId > 2147483647){
    return res.status(400).json({ erro: "Equipe inválida." })
  }

  try {
    // Exige o perfil de administrador nesta equipe, inclusive em contas com mais de um vínculo.
    const acesso = await pool.query(
      `SELECT to_regclass('competicoes') IS NOT NULL AS pronta,
              to_regclass('competicao_atletas') IS NOT NULL AS elenco_pronto
       FROM turmas t
       JOIN syngest_convites.vinculos_ativos ut ON ut.turma_id = t.id
       WHERE t.id = $1 AND t.tipo_gestao = 'equipe_amadora'
         AND ut.usuario_id = $2 AND ut.perfil = 'ADMIN'`,
      [turmaId, req.usuario.id]
    )
    if(!acesso.rows.length){
      return res.status(403).json({ erro: "Apenas administradores da equipe podem acessar as competições." })
    }
    req.competicoes = {
      turmaId, pronta: acesso.rows[0].pronta, elencoPronto: acesso.rows[0].elenco_pronto
    }
    next()
  } catch(err){
    console.error("Erro ao verificar acesso às competições:", err.code)
    res.status(500).json({ erro: "Não foi possível confirmar o acesso às competições." })
  }
}

app.route("/competicoes/:turmaId")
  .all(verificarToken, verificarAcessoTurma, verificarAdminCompeticao)
  .get(async (req, res) => {
    const { turmaId, pronta } = req.competicoes
    if(!pronta) return res.json([])

    try {
      const totalAtletas = req.competicoes.elencoPronto
        ? `(SELECT COUNT(*)::int FROM competicao_atletas ca
            JOIN jogadores j ON j.id = ca.jogador_id
            WHERE ca.competicao_id = c.id AND j.turma_id = c.turma_id AND j.status = 'ativo')`
        : "0"
      const resultado = await pool.query(
        `SELECT c.id, c.nome, c.temporada, c.organizador, ${totalAtletas} AS total_atletas
         FROM competicoes c WHERE c.turma_id = $1 ORDER BY c.id DESC`,
        [turmaId]
      )
      res.json(resultado.rows)
    } catch(err){
      console.error("Erro ao consultar competições:", err.code)
      res.status(500).json({ erro: "Não foi possível consultar as competições." })
    }
  })
  .post(validarDadosCompeticao, async (req, res) => {
    const { turmaId, pronta } = req.competicoes

    try {
      if(!pronta) await criarTabelaCompeticoes()
      const resultado = await pool.query(
        `INSERT INTO competicoes (turma_id, nome, temporada, organizador)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING
         RETURNING id, nome, temporada, organizador`,
      [turmaId, ...req.dadosCompeticao]
      )
      if(!resultado.rows.length){
        return res.status(409).json({ erro: "Esta competição já está cadastrada para a equipe." })
      }
      res.status(201).json(resultado.rows[0])
    } catch(err){
      console.error("Erro ao cadastrar competição:", err.code)
      res.status(500).json({ erro: "Não foi possível cadastrar a competição." })
    }
  })

function validarDadosCompeticao(req, res, next){
  const { nome, temporada = "", organizador = "" } = req.body || {}
  if(typeof nome !== "string" || !nome.trim() || nome.trim().length > 120){
    return res.status(400).json({ erro: "Informe o nome da competição com até 120 caracteres." })
  }
  if(typeof temporada !== "string" || temporada.trim().length > 30 ||
     typeof organizador !== "string" || organizador.trim().length > 120){
    return res.status(400).json({ erro: "Confira a temporada e o organizador." })
  }
  req.dadosCompeticao = [nome.trim(), temporada.trim(), organizador.trim()]
  next()
}

function validarIdCompeticao(req, res, next){
  const id = Number(req.params.competicaoId)
  if(!idElencoValido(id)) return res.status(400).json({ erro: "Competição inválida." })
  if(!req.competicoes.pronta) return res.status(404).json({ erro: "Competição não encontrada." })
  req.competicoes.id = id
  next()
}

app.route("/competicoes/:turmaId/:competicaoId")
  .all(verificarToken, verificarAcessoTurma, verificarAdminCompeticao, validarIdCompeticao)
  .put(validarDadosCompeticao, async (req, res) => {
    const { turmaId, id } = req.competicoes
    try {
      const resultado = await pool.query(
        `UPDATE competicoes SET nome = $3, temporada = $4, organizador = $5
         WHERE turma_id = $1 AND id = $2
         RETURNING id, nome, temporada, organizador`,
        [turmaId, id, ...req.dadosCompeticao]
      )
      if(!resultado.rowCount) return res.status(404).json({ erro: "Competição não encontrada." })
      res.json(resultado.rows[0])
    } catch(err){
      if(err.code === "23505"){
        return res.status(409).json({ erro: "Esta competição já está cadastrada para a equipe." })
      }
      console.error("Erro ao editar competição:", err.code)
      res.status(500).json({ erro: "Não foi possível editar a competição." })
    }
  })
  .delete(async (req, res) => {
    const { turmaId, id } = req.competicoes
    try {
      // A chave estrangeira remove só os vínculos deste elenco. Os jogadores permanecem na equipe.
      const resultado = await pool.query(
        "DELETE FROM competicoes WHERE turma_id = $1 AND id = $2 RETURNING id",
        [turmaId, id]
      )
      if(!resultado.rowCount) return res.status(404).json({ erro: "Competição não encontrada." })
      res.json({ ok: true })
    } catch(err){
    if(err.code==="23503") return res.status(409).json({erro:"Esta competição tem jogos vinculados e não pode ser excluída."})
      console.error("Erro ao excluir competição:", err.code)
      res.status(500).json({ erro: "Não foi possível excluir a competição." })
    }
  })

// ================= ATLETAS POR COMPETIÇÃO =================
function idElencoValido(id){
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647
}

app.route("/competicoes/:turmaId/:competicaoId/atletas")
  .all(verificarToken, verificarAcessoTurma, verificarAdminCompeticao, validarIdCompeticao)
  .get(async (req, res) => {
    const { turmaId, id, elencoPronto } = req.competicoes
    try {
      const competicao = await pool.query(
        "SELECT id FROM competicoes WHERE turma_id = $1 AND id = $2", [turmaId, id]
      )
      if(!competicao.rowCount) return res.status(404).json({ erro: "Competição não encontrada." })

      const atletas = await pool.query(
        `SELECT j.id, j.nome, j.posicao, j.numero_camisa
         FROM jogadores j WHERE j.turma_id = $1 AND j.status = 'ativo'
         ORDER BY j.nome, j.id`,
        [turmaId]
      )
      const inscritos = new Set()
      if(elencoPronto){
        const vinculos = await pool.query(
          "SELECT jogador_id FROM competicao_atletas WHERE competicao_id = $1", [id]
        )
        for(const linha of vinculos.rows) inscritos.add(Number(linha.jogador_id))
      }
      res.json(atletas.rows.map(atleta => ({
        ...atleta, vinculado: inscritos.has(Number(atleta.id))
      })))
    } catch(err){
      console.error("Erro ao consultar elenco da competição:", err.code)
      res.status(500).json({ erro: "Não foi possível consultar o elenco." })
    }
  })
  .put(async (req, res) => {
    const { turmaId, id, elencoPronto } = req.competicoes
    const { adicionar, remover } = req.body || {}
    if(!Array.isArray(adicionar) || !Array.isArray(remover)){
      return res.status(400).json({ erro: "Informe os atletas a vincular ou desvincular." })
    }
    const ids = [...adicionar, ...remover]
    if(!ids.length || !ids.every(idElencoValido) || new Set(ids).size !== ids.length){
      return res.status(400).json({ erro: "Confira a seleção de atletas." })
    }

    let client
    try {
      client = await pool.connect()
      await client.query("BEGIN")
      const competicao = await client.query(
        "SELECT id FROM competicoes WHERE turma_id = $1 AND id = $2 FOR UPDATE", [turmaId, id]
      )
      if(!competicao.rowCount){
        await client.query("ROLLBACK")
        return res.status(404).json({ erro: "Competição não encontrada." })
      }
      const atletas = await client.query(
        `SELECT id FROM jogadores
         WHERE turma_id = $1 AND status = 'ativo' AND id = ANY($2::int[]) FOR SHARE`,
        [turmaId, ids]
      )
      if(atletas.rowCount !== ids.length){
        await client.query("ROLLBACK")
        return res.status(409).json({ erro: "Use apenas atletas ativos desta equipe. Reabra o elenco para atualizar a lista." })
      }

      if(!elencoPronto){
        // Serializa a criação inicial da tabela entre competições diferentes.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('syngest.competicao_atletas'))")
        await client.query(`
          CREATE TABLE IF NOT EXISTS competicao_atletas (
            competicao_id INTEGER NOT NULL REFERENCES competicoes(id) ON DELETE CASCADE,
            jogador_id INTEGER NOT NULL REFERENCES jogadores(id) ON DELETE CASCADE,
            PRIMARY KEY (competicao_id, jogador_id)
          )
        `)
      }
      // Altera apenas as marcações feitas nesta edição, preservando os demais vínculos.
      if(remover.length){
        await client.query(
          "DELETE FROM competicao_atletas WHERE competicao_id = $1 AND jogador_id = ANY($2::int[])",
          [id, remover]
        )
      }
      if(adicionar.length){
        await client.query(
          `INSERT INTO competicao_atletas (competicao_id, jogador_id)
           SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
          [id, adicionar]
        )
      }
      await client.query("COMMIT")
      res.json({ ok: true })
    } catch(err){
      if(client) await client.query("ROLLBACK").catch(() => {})
      console.error("Erro ao salvar elenco da competição:", err.code)
      res.status(500).json({ erro: "Não foi possível salvar o elenco." })
    } finally {
      if(client) client.release()
    }
  })

// O cadastro de atletas e a edição de elencos usam a mesma linha do jogador como trava.
async function alterarAtletaSemVinculos(req, res, turmaId, acao){
  const id = req.params.id
  let client
  try {
    client = await pool.connect()
    await client.query("BEGIN")
    const jogador = await client.query(
      "SELECT status FROM jogadores WHERE id = $1 AND turma_id = $2 FOR UPDATE",
      [id, turmaId]
    )
    if(!jogador.rowCount){
      await client.query("ROLLBACK")
      return res.status(404).json({ erro: "Jogador não encontrado." })
    }

    // A tabela só existe depois do primeiro elenco salvo.
    const estrutura = await client.query("SELECT to_regclass('competicao_atletas') IS NOT NULL AS pronta")
    if(estrutura.rows[0].pronta){
      const vinculos = await client.query(
        `SELECT c.nome, c.temporada, c.organizador,
                EXISTS (SELECT 1 FROM syngest_convites.vinculos_ativos ut
                        WHERE ut.turma_id = c.turma_id AND ut.usuario_id = $3 AND ut.perfil = 'ADMIN') AS admin
         FROM competicao_atletas ca
         JOIN competicoes c ON c.id = ca.competicao_id
         WHERE ca.jogador_id = $1 AND c.turma_id = $2
         ORDER BY c.nome, c.temporada, c.organizador`,
        [id, turmaId, req.usuario.id]
      )
      if(vinculos.rowCount){
        await client.query("ROLLBACK")
        const cabecalho = "Não é possível " + acao + " este atleta enquanto ele fizer parte de uma competição."
        if(!vinculos.rows[0].admin){
          return res.status(409).json({ erro: cabecalho + " Peça ao administrador para retirá-lo dos elencos." })
        }
        const lista = vinculos.rows.map(c =>
          "• " + [c.nome, c.temporada, c.organizador].filter(Boolean).join(" · ")
        ).join("\n")
        const reativar = jogador.rows[0].status === "ativo" ? "" : "Reative o atleta primeiro. "
        return res.status(409).json({
          erro: cabecalho + "\n\n" + lista + "\n\n" + reativar +
            "Na aba Competição, abra cada elenco, desmarque o atleta e clique em Salvar elenco."
        })
      }
    }

    const fila=await client.query(`SELECT 1 FROM syngest_financeiro.confirmacoes
      WHERE turma_id=$1 AND jogador_id=$2 AND situacao='pendente' LIMIT 1`,[turmaId,id])
    if(fila.rowCount){
      await client.query("ROLLBACK")
      return res.status(409).json({erro:"Confira o comprovante pendente deste atleta no Financeiro antes de "+acao+" o cadastro."})
    }
    await liberarInscricoesFuturas(client,turmaId,id)
    if(acao === "inativar"){
      await client.query("UPDATE jogadores SET status = 'inativo' WHERE id = $1 AND turma_id = $2", [id, turmaId])
    } else if(acao === "excluir"){
      await client.query("DELETE FROM jogadores WHERE id = $1 AND turma_id = $2", [id, turmaId])
    } else {
      throw new Error("Ação inválida")
    }
    await client.query("COMMIT")
    res.json({ ok: true })
  } catch(err){
    if(client) await client.query("ROLLBACK").catch(() => {})
    console.error("Erro ao alterar atleta:", err.code)
    res.status(500).json({ erro: "Não foi possível " + acao + " o atleta." })
  } finally {
    if(client) client.release()
  }
}

// ================= REGULAMENTO DA COMPETIÇÃO =================
// Um PDF por competição. A versão muda ao substituir o arquivo ou confirmar as regras.
let preparandoRegulamentos
function prepararRegulamentos(){
  if(!preparandoRegulamentos){
    preparandoRegulamentos = pool.query(`
      CREATE TABLE IF NOT EXISTS competicao_regulamentos (
        competicao_id INTEGER PRIMARY KEY REFERENCES competicoes(id) ON DELETE CASCADE,
        nome TEXT NOT NULL,
        pdf BYTEA NOT NULL,
        versao INTEGER NOT NULL DEFAULT 1,
        atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        regras JSONB,
        confirmado_por INTEGER,
        confirmado_em TIMESTAMPTZ
      )
    `).catch(err => {
      preparandoRegulamentos = null
      throw err
    })
  }
  return preparandoRegulamentos
}

const acessoRegulamento = [
  verificarToken, verificarAcessoTurma, verificarAdminCompeticao, validarIdCompeticao,
  async (req, res, next) => {
    res.set("Cache-Control", "private, no-store")
    const { turmaId, id } = req.competicoes
    try {
      const acesso = await pool.query(
        "SELECT id FROM competicoes WHERE id = $1 AND turma_id = $2", [id, turmaId]
      )
      if(!acesso.rowCount) return res.status(404).json({ erro: "Competição não encontrada." })
      await prepararRegulamentos()
      next()
    } catch(err){
      console.error("Erro ao consultar competição:", err.code)
      res.status(500).json({ erro: "Não foi possível acessar o regulamento." })
    }
  }
]

const camposRegulamento = "nome, versao, octet_length(pdf) AS tamanho, atualizado_em, regras, confirmado_em"
const rotaRegulamento = "/competicoes/:turmaId/:competicaoId/regulamento"
function responderRegulamento(res, resultado){
  if(!resultado.rowCount){
    return res.status(409).json({ erro: "O regulamento mudou. Feche e abra novamente para revisar a versão atual." })
  }
  res.json(resultado.rows[0])
}

app.route(rotaRegulamento)
  .all(...acessoRegulamento)
  .get(async (req, res) => {
    try {
      const resultado = await pool.query(
        "SELECT " + camposRegulamento + " FROM competicao_regulamentos WHERE competicao_id = $1",
        [req.competicoes.id]
      )
      res.json({ regulamento: resultado.rows[0] || null })
    } catch(err){
      console.error("Erro ao buscar regulamento:", err.code)
      res.status(500).json({ erro: "Não foi possível carregar o regulamento." })
    }
  })
  .put((req, res, next) => {
    if(!req.is("application/pdf")) return res.status(415).json({ erro: "Selecione um arquivo PDF." })
    express.raw({ type: "application/pdf", limit: "8mb", inflate: false })(req, res, err => {
      if(!err) return next()
      if(err.type === "entity.too.large") return res.status(413).json({ erro: "O PDF deve ter até 8 MB." })
      res.status(400).json({ erro: "Não foi possível receber o arquivo." })
    })
  }, async (req, res) => {
    const { id, turmaId } = req.competicoes
    const { nome, versao } = req.query
    const pdf = req.body
    if(typeof nome !== "string" || !/^[^\/\\\x00-\x1f\x7f]{1,176}\.pdf$/i.test(nome) ||
       typeof versao !== "string" || !/^(0|[1-9]\d{0,8})$/.test(versao)){
      return res.status(400).json({ erro: "Confira o nome e a versão do arquivo." })
    }
    if(!Buffer.isBuffer(pdf) || !pdf.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
       !pdf.subarray(-2048).includes("%%EOF")){
      return res.status(400).json({ erro: "O arquivo não parece ser um PDF completo." })
    }
    try {
      const valores = [id, turmaId, nome, pdf]
      // Uma substituição é atômica e invalida toda a conferência do documento anterior.
      const resultado = versao === "0"
        ? await pool.query(`
            INSERT INTO competicao_regulamentos (competicao_id, nome, pdf)
            SELECT id, $3, $4 FROM competicoes WHERE id = $1 AND turma_id = $2
            ON CONFLICT (competicao_id) DO NOTHING RETURNING ` + camposRegulamento, valores)
        : await pool.query(`
            UPDATE competicao_regulamentos SET nome = $3, pdf = $4,
              versao = versao + 1, atualizado_em = NOW(), regras = NULL,
              confirmado_por = NULL, confirmado_em = NULL
            WHERE competicao_id = $1 AND versao = $5
              AND EXISTS (SELECT 1 FROM competicoes WHERE id = $1 AND turma_id = $2)
            RETURNING ` + camposRegulamento, [...valores, Number(versao)])
      responderRegulamento(res, resultado)
    } catch(err){
      console.error("Erro ao salvar regulamento:", err.code)
      res.status(500).json({ erro: "Não foi possível salvar o regulamento." })
    }
  })

app.get(rotaRegulamento + "/pdf", ...acessoRegulamento, async (req, res) => {
  const versao = Number(req.query.versao)
  if(!Number.isSafeInteger(versao) || versao < 1 || versao > 2147483647){
    return res.status(400).json({ erro: "Versão inválida." })
  }
  try {
    const resultado = await pool.query(
      "SELECT pdf FROM competicao_regulamentos WHERE competicao_id = $1 AND versao = $2",
      [req.competicoes.id, versao]
    )
    if(!resultado.rowCount) return res.status(409).json({ erro: "Reabra o regulamento para carregar a versão atual." })
    res.set("X-Content-Type-Options", "nosniff")
    res.set("Content-Disposition", 'attachment; filename="regulamento.pdf"')
    res.type("application/pdf").send(resultado.rows[0].pdf)
  } catch(err){
    console.error("Erro ao baixar regulamento:", err.code)
    res.status(500).json({ erro: "Não foi possível abrir o PDF." })
  }
})

app.put(rotaRegulamento + "/regras", ...acessoRegulamento, async (req, res) => {
  const { versao, regras } = req.body || {}
  const inteiro = n => Number.isInteger(n) && n >= 0 && n <= 99
  if(!Number.isInteger(versao) || versao < 1 || versao > 2147483647 ||
     !regras || !inteiro(regras.limiteAmarelos) || !inteiro(regras.jogosAmarelo) ||
     !inteiro(regras.jogosVermelho) || (regras.limiteAmarelos === 0) !== (regras.jogosAmarelo === 0) ||
     !["somar", "maior", "revisar"].includes(regras.simultaneos) ||
     !["sem_reset", "fase", "revisar"].includes(regras.zerar) ||
     typeof regras.observacoes !== "string" || regras.observacoes.length > 2000 ||
     (regras.zerar === "fase" && !regras.observacoes.trim())){
    return res.status(400).json({ erro: "Confira as regras, a fase e as observações." })
  }
  const { limiteAmarelos, jogosAmarelo, jogosVermelho, simultaneos, zerar, observacoes } = regras
  try {
    const resultado = await pool.query(`
      UPDATE competicao_regulamentos SET regras = $3, confirmado_por = $4,
             confirmado_em = NOW(), versao = versao + 1
      WHERE competicao_id = $1 AND versao = $2
      RETURNING ` + camposRegulamento,
      [req.competicoes.id, versao, { limiteAmarelos, jogosAmarelo, jogosVermelho,
        simultaneos, zerar, observacoes: observacoes.trim() }, req.usuario.id]
    )
    responderRegulamento(res, resultado)
  } catch(err){
    console.error("Erro ao confirmar regras:", err.code)
    res.status(500).json({ erro: "Não foi possível salvar as regras." })
  }
})

// ================= JOGOS DE COMPETIÇÃO E SÚMULAS =================
function exigirSumula(ok, mensagem, status = 400){
  if(!ok) throw Object.assign(new Error(mensagem), { statusSumula: status })
}

async function estruturaJogos(db){
  const { rows } = await db.query("SELECT to_regclass('jogos_competicoes') IS NOT NULL AS pronta")
  return rows[0].pronta
}

async function vincularCompeticao(db, req, turmaId, jogoId, tipo, nomeAdversario){
  const { competicao_id: id, rodada } = req.body
  const adversario = nomeAdversario || req.body.adversario
  exigirSumula(idElencoValido(id) && tipo === "desafio", "Selecione uma competição válida para o desafio.")
  exigirSumula(typeof rodada === "string" && rodada.trim() && rodada.length <= 60 &&
    typeof adversario === "string" && adversario.trim() && adversario.length <= 120,
    "Informe a rodada e o adversário.")
  const { rows } = await db.query(`
    SELECT to_regclass('competicao_atletas') IS NOT NULL AS elenco
    FROM turmas t JOIN syngest_convites.vinculos_ativos u ON u.turma_id = t.id
    WHERE t.id = $1 AND t.tipo_gestao = 'equipe_amadora'
      AND u.usuario_id = $2 AND u.perfil = 'ADMIN'`, [turmaId, req.usuario.id])
  exigirSumula(rows.length, "Apenas administradores da equipe podem vincular jogos.", 403)
  exigirSumula(rows[0].elenco, "Vincule atletas à competição antes de criar o jogo.")
  const c = await db.query("SELECT id FROM competicoes WHERE id=$1 AND turma_id=$2 FOR UPDATE", [id, turmaId])
  exigirSumula(c.rowCount, "Competição não encontrada nesta equipe.", 404)

  if(!await estruturaJogos(db)){
    await db.query("SELECT pg_advisory_xact_lock(71291, 4021)")
    await db.query(`
      CREATE TABLE IF NOT EXISTS jogos_competicoes (
        jogo_id INTEGER PRIMARY KEY REFERENCES jogos(id) ON DELETE CASCADE,
        competicao_id INTEGER NOT NULL REFERENCES competicoes(id) ON DELETE RESTRICT,
        rodada VARCHAR(60) NOT NULL, adversario VARCHAR(120) NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jogos_por_competicao ON jogos_competicoes(competicao_id);
      CREATE TABLE IF NOT EXISTS sumulas_jogos (
        jogo_id INTEGER PRIMARY KEY REFERENCES jogos_competicoes(jogo_id) ON DELETE RESTRICT,
        nome VARCHAR(200), tipo TEXT, arquivo BYTEA,
        versao INTEGER NOT NULL, regras JSONB NOT NULL, eventos JSONB NOT NULL,
        zerar BOOLEAN NOT NULL, simultaneos TEXT NOT NULL,
        revisado_por INTEGER NOT NULL, revisado_em TIMESTAMPTZ NOT NULL DEFAULT now()
      )`)
  }
  const conflito = await db.query(`
    SELECT 1 FROM jogos_competicoes v JOIN jogos j ON j.id=v.jogo_id
    JOIN jogos novo ON novo.id=$2 WHERE v.competicao_id=$1
      AND j.status<>'CANCELADO' AND ((j.data, j.hora) = (novo.data, novo.hora) OR
        (j.status='FINALIZADO' AND (j.data, j.hora) > (novo.data, novo.hora)))`, [id, jogoId])
  exigirSumula(!conflito.rowCount, "Já há jogo nesse horário ou uma súmula posterior finalizada nesta competição.", 409)
  await db.query(`INSERT INTO jogos_competicoes(jogo_id,competicao_id,rodada,adversario)
    VALUES($1,$2,$3,$4)`, [jogoId,id,rodada.trim(),adversario.trim()])
  const atletas = await db.query(`INSERT INTO presencas(jogo_id,jogador_id,resposta)
    SELECT $1,j.id,'PENDENTE' FROM jogadores j JOIN competicao_atletas a ON a.jogador_id=j.id
    WHERE j.turma_id=$2 AND a.competicao_id=$3 AND j.status='ativo'`, [jogoId,turmaId,id])
  exigirSumula(atletas.rowCount, "Vincule atletas ativos à competição antes de criar o jogo.", 409)
}

async function incluirCompeticoes(db, jogos){
  await incluirAdversarios(db, jogos)
  if(!jogos.length || !await estruturaJogos(db)) return
  const { rows } = await db.query(`
    SELECT v.jogo_id, c.id, c.nome, c.temporada, v.rodada, v.adversario
    FROM jogos_competicoes v JOIN competicoes c ON c.id=v.competicao_id
    JOIN jogos j ON j.id=v.jogo_id AND j.turma_id=c.turma_id
    WHERE v.jogo_id=ANY($1::int[])`, [jogos.map(j => j.id)])
  const porJogo = new Map(rows.map(r => [Number(r.jogo_id), r]))
  for(const j of jogos){
    const vinculo = porJogo.get(Number(j.id))
    if(vinculo) j.competicao = vinculo
  }
}

// Cada jogo consome uma suspensão apenas nesta competição. As regras ficam
// congeladas na súmula, inclusive a decisão da equipe sobre virada de fase.
function calcularDisciplina(partidas){
  const atletas = new Map()
  for(const jogo of partidas){
    if(!jogo.eventos) continue
    const presentes = new Set(jogo.eventos.map(e => e.id))
    jogo.suspensos = []
    for(const a of atletas.values()){
      if(jogo.zerar) a.ciclo = 0
      if(a.suspensao > 0){
        jogo.suspensos.push({ id:a.id, nome:a.nome, participou:presentes.has(a.id) })
        if(!presentes.has(a.id)) a.suspensao--
      }
    }
    const r = jogo.regras
    for(const evento of jogo.eventos){
      const { id, nome, gols, amarelos, vermelhos } = evento
      const a = atletas.get(id) || { id, jogos:0, gols:0, amarelos:0, vermelhos:0, ciclo:0, suspensao:0 }
      a.nome = nome
      a.jogos++
      a.gols += gols
      a.amarelos += amarelos
      a.vermelhos += vermelhos
      a.ciclo += amarelos
      const limites = r.limiteAmarelos ? Math.floor(a.ciclo / r.limiteAmarelos) : 0
      a.ciclo -= limites * r.limiteAmarelos
      const porAmarelo = limites * r.jogosAmarelo
      const porVermelho = vermelhos * r.jogosVermelho
      a.suspensao += jogo.simultaneos === "maior"
        ? Math.max(porAmarelo, porVermelho) : porAmarelo + porVermelho
      atletas.set(id, a)
    }
  }
  return Array.from(atletas.values()).sort((a,b) => b.suspensao-a.suspensao || a.nome.localeCompare(b.nome,"pt-BR"))
}

async function consultarSumulas(db, turma, id){
  if(!await estruturaJogos(db)) return []
  const { rows } = await db.query(`
    SELECT j.id, j.data::text AS data, j.status, j.placar_a, j.placar_b, v.rodada, v.adversario,
      s.nome, (s.arquivo IS NOT NULL) AS tem_anexo, s.eventos, s.zerar, s.simultaneos, s.regras, s.versao
    FROM jogos_competicoes v JOIN jogos j ON j.id=v.jogo_id
    LEFT JOIN sumulas_jogos s ON s.jogo_id=j.id
    WHERE v.competicao_id=$1 AND j.turma_id=$2 AND j.status<>'CANCELADO' ORDER BY j.data,j.hora,j.id`, [id,turma])
  return rows
}

// O painel individual usa o mesmo cálculo do boletim da equipe.
// Mesmo sem o atleta em campo, uma súmula pode descontar uma suspensão.
function boletimIndividual(copa) {
  const {id,nome,temporada,limite,partidas} = copa
  const apuradas = partidas.filter(j=>j.status==="FINALIZADO" && j.eventos)
  const [a] = calcularDisciplina(apuradas)
  const suspensao = a?.suspensao || 0
  const ciclo = a?.ciclo || 0
  const incompleto = partidas.some(j=>j.status==="FINALIZADO" && !j.eventos)
  const situacao = suspensao ? "SUSPENSO" : incompleto || limite==null ? "PENDENTE"
    : limite>1 && ciclo===limite-1 ? "PENDURADO" : "SEM_SUSPENSAO"
  const rodadas = []
  for (const j of apuradas) {
    const evento = j.eventos[0]
    const suspenso = j.suspensos.length>0
    if (!evento && !suspenso) continue
    rodadas.push({
      data:j.data, rodada:j.rodada, adversario:j.adversario, suspenso, participou:!!evento,
      gols:evento?.gols || 0, amarelos:evento?.amarelos || 0, vermelhos:evento?.vermelhos || 0
    })
  }
  return {
    id,nome,temporada,limite,ciclo,suspensao,situacao,incompleto,
    jogos:a?.jogos || 0, gols:a?.gols || 0, amarelos:a?.amarelos || 0, vermelhos:a?.vermelhos || 0,
    proximo_id:partidas.find(j=>j.status==="AGENDADO")?.id || null,
    rodadas:rodadas.reverse()
  }
}

app.get("/meu-painel/:turmaId/competicoes", verificarToken, verificarAcessoTurma, async (req,res)=>{
  const turma = Number(req.params.turmaId)
  const atleta = req.usuarioTurma.jogador_id
  if (!atleta) return res.status(403).json({erro:"Sua conta não está vinculada a um atleta desta equipe."})
  try {
    // A primeira leitura nunca cria as tabelas opcionais de uma equipe nova.
    const {rows:[estrutura]} = await pool.query(`
      SELECT to_regclass('competicoes') IS NOT NULL AND to_regclass('competicao_atletas') IS NOT NULL AS elenco,
             to_regclass('competicao_regulamentos') IS NOT NULL AS regulamento,
             to_regclass('jogos_competicoes') IS NOT NULL AND to_regclass('sumulas_jogos') IS NOT NULL AS jogos
      FROM turmas t JOIN jogadores a ON a.turma_id=t.id
      WHERE t.id=$1 AND t.tipo_gestao='equipe_amadora' AND a.id=$2 AND a.status='ativo'`,[turma,atleta])
    if (!estrutura) return res.status(403).json({erro:"As competições são exclusivas de atletas ativos da equipe."})
    if (!estrutura.elenco) return res.json([])

    const inscricoes = await pool.query(`
      SELECT c.id,c.nome,c.temporada,
             ${estrutura.regulamento ? "(r.regras->>'limiteAmarelos')::int" : "NULL::int"} AS limite
      FROM competicoes c JOIN competicao_atletas ca ON ca.competicao_id=c.id
      ${estrutura.regulamento ? "LEFT JOIN competicao_regulamentos r ON r.competicao_id=c.id" : ""}
      WHERE c.turma_id=$1 AND ca.jogador_id=$2 ORDER BY c.id DESC`,[turma,atleta])
    const copas = new Map(inscricoes.rows.map(c=>[c.id,{...c,partidas:[]}]))
    if (copas.size && estrutura.jogos) {
      const {rows} = await pool.query(`
        SELECT v.competicao_id,j.id,j.data::date::text AS data,j.status,v.rodada,v.adversario,
               s.zerar,s.simultaneos,s.regras,
               CASE WHEN s.jogo_id IS NOT NULL THEN
                 ARRAY(SELECT e FROM jsonb_array_elements(s.eventos) e WHERE e->>'id'=$2::text)
               END AS eventos
        FROM jogos_competicoes v JOIN jogos j ON j.id=v.jogo_id
        LEFT JOIN sumulas_jogos s ON s.jogo_id=j.id
        WHERE j.turma_id=$1 AND v.competicao_id=ANY($3::int[])
          AND j.status IN ('FINALIZADO','AGENDADO')
        ORDER BY j.data,j.hora,j.id`,[turma,atleta,[...copas.keys()]])
      for (const j of rows) copas.get(j.competicao_id).partidas.push(j)
    }
    res.json([...copas.values()].map(boletimIndividual))
  } catch (err) {
    console.error("Erro ao consultar competições do atleta:",err.code)
    res.status(500).json({erro:"Não foi possível carregar suas competições."})
  }
})

const rotaSumulas = "/competicoes/:turmaId/:competicaoId/sumulas"
app.get(rotaSumulas, ...acessoRegulamento, async (req,res) => {
  try {
    const { turmaId, id } = req.competicoes
    const jogos = await consultarSumulas(pool,turmaId,id)
    const atletas = calcularDisciplina(jogos)
    const reg = await pool.query("SELECT versao,regras FROM competicao_regulamentos WHERE competicao_id=$1", [id])
    res.json({ jogos, atletas, regulamento:reg.rows[0] || null })
  } catch(err){
    console.error("Erro ao carregar súmulas:", err.code)
    res.status(500).json({erro:"Não foi possível carregar as súmulas."})
  }
})

app.get(rotaSumulas + "/:jogoId/arquivo", ...acessoRegulamento, async (req,res) => {
  try {
    const { turmaId,id } = req.competicoes
    const jogoId = Number(req.params.jogoId)
    if(idElencoValido(jogoId) && await estruturaJogos(pool)){
      const { rows } = await pool.query(`SELECT s.arquivo,s.tipo FROM sumulas_jogos s
        JOIN jogos_competicoes v ON v.jogo_id=s.jogo_id JOIN jogos j ON j.id=s.jogo_id
        WHERE v.competicao_id=$1 AND j.turma_id=$2 AND j.id=$3 AND s.arquivo IS NOT NULL`, [id,turmaId,jogoId])
      if(rows.length) return res.set("X-Content-Type-Options","nosniff").type(rows[0].tipo).send(rows[0].arquivo)
    }
    res.status(404).json({erro:"Arquivo não encontrado nesta competição."})
  } catch(err){
    res.status(500).json({erro:"Não foi possível abrir o arquivo."})
  }
})

// Clientes antigos não podem enviar anexos ao finalizar a partida.
function receberSumula(req,res,next){
  if(req.is("application/vnd.syngest.sumula+json")){
    return res.status(415).json({erro:"Atualize a página e lance a súmula manualmente, sem anexos."})
  }
  next()
}

// Nas instalações anteriores, retire apenas a obrigatoriedade do arquivo.
// Os anexos históricos continuam disponíveis nas respectivas partidas.
async function prepararSumulaManual(db){
  const antigas=await db.query(`SELECT 1 FROM pg_attribute
    WHERE attrelid='sumulas_jogos'::regclass AND attnotnull
      AND attname IN ('nome','tipo','arquivo') LIMIT 1`)
  if(!antigas.rowCount) return
  await db.query("SELECT pg_advisory_xact_lock(71291,4021)")
  await db.query(`ALTER TABLE sumulas_jogos
    ALTER COLUMN nome DROP NOT NULL,
    ALTER COLUMN tipo DROP NOT NULL,
    ALTER COLUMN arquivo DROP NOT NULL`)
}

async function salvarSumula(db,req,jogoId,turmaId){
  const s = req.body.sumula
  const jogo = {id:jogoId}
  await incluirCompeticoes(db,[jogo])
  if(!jogo.competicao){
    exigirSumula(s === undefined, "Este jogo não está vinculado a uma competição.")
    return
  }
  const id = jogo.competicao.id
  const campos=["origem","competicaoId","versao","conferida","eventos","semOcorrencias","cienteSuspensos","golsContra","zerar","simultaneos"]
  exigirSumula(s?.origem==="manual" && s.conferida===true && s.competicaoId===id &&
    Array.isArray(s.eventos) && Object.keys(s).every(k=>campos.includes(k)),
    "Lance e confira a súmula manualmente, sem anexos, antes de finalizar.")
  const acesso = await db.query(`SELECT c.id FROM competicoes c JOIN turmas t ON t.id=c.turma_id
    JOIN syngest_convites.vinculos_ativos u ON u.turma_id=c.turma_id
    WHERE c.id=$1 AND t.id=$2 AND t.tipo_gestao='equipe_amadora'
      AND u.usuario_id=$3 AND u.perfil='ADMIN' FOR UPDATE OF c`, [id,turmaId,req.usuario.id])
  exigirSumula(acesso.rowCount, "Apenas um administrador da equipe pode finalizar a súmula.",403)
  const agenda = await db.query("SELECT status FROM jogos WHERE id=$1 FOR UPDATE", [jogoId])
  exigirSumula(agenda.rows[0]?.status==="AGENDADO", "Este jogo já foi finalizado ou excluído.",409)
  await prepararSumulaManual(db)
  const jogos = await consultarSumulas(db,turmaId,id)
  const proximo = jogos.find(j => !j.eventos)
  exigirSumula(proximo?.id===jogoId, "Finalize primeiro o jogo anterior desta competição.",409)
  const reg = await db.query("SELECT versao,regras FROM competicao_regulamentos WHERE competicao_id=$1 FOR SHARE",[id])
  const regras = reg.rows[0]?.regras
  exigirSumula(regras && s.versao===reg.rows[0].versao,
    "Confira o regulamento atualizado e reabra a súmula.",409)
  exigirSumula(typeof s.zerar==="boolean" && (!s.zerar || regras.zerar!=="sem_reset") &&
    ["somar","maior"].includes(s.simultaneos) &&
    (regras.simultaneos==="revisar" || s.simultaneos===regras.simultaneos),
    "Confira como aplicar o regulamento nesta rodada.")
  const presencas = await db.query(`SELECT p.jogador_id AS id,j.nome
    FROM presencas p JOIN jogadores j ON j.id=p.jogador_id
    WHERE p.jogo_id=$1 AND j.turma_id=$2 FOR UPDATE OF p`,[jogoId,turmaId])
  const reais = new Set(req.body.presentesReais)
  const atuaram = new Map(presencas.rows.filter(p=>reais.has(p.id)).map(p=>[p.id,p.nome]))
  const mesmos = ids => Array.isArray(ids) && ids.length===atuaram.size &&
    new Set(ids).size===ids.length && ids.every(i=>atuaram.has(i))
  exigirSumula(atuaram.size &&
    mesmos(req.body.presentesReais) && mesmos(req.body.composicao.equipes[1]) &&
    Object.keys(req.body.composicao.equipes).length===1 && mesmos(s.eventos.map(e=>e?.id)),
    "A súmula deve incluir exatamente os atletas que jogaram.",409)
  const suspensos = calcularDisciplina(jogos).filter(a=>a.suspensao && atuaram.has(a.id))
  exigirSumula(!suspensos.length || s.cienteSuspensos===true,
    "Há atleta suspenso na lista de quem jogou. Confira a participação antes de finalizar.",409)
  const quantidade = (n,max) => Number.isInteger(n) && n>=0 && n<=max
  const eventos = s.eventos.map(({id,gols,amarelos,vermelhos}) => {
    exigirSumula(quantidade(gols,99) && quantidade(amarelos,2) && quantidade(vermelhos,1),
      "Confira todos os gols e cartões. Use zero quando não houver ocorrência.")
    return { id, nome:atuaram.get(id), gols, amarelos, vermelhos }
  })
  // Os gols contra do adversário completam o placar sem entrar na artilharia.
  const contra = s.golsContra === undefined ? 0 : s.golsContra
  exigirSumula(quantidade(contra,99) && eventos.reduce((n,e)=>n+e.gols,0) + contra === req.body.placar?.a,
    "A soma dos gols dos atletas e dos gols contra do adversário deve bater com o placar da equipe.")
  const semOcorrencias = eventos.every(e=>!e.gols && !e.amarelos && !e.vermelhos)
  exigirSumula(s.semOcorrencias===semOcorrencias, "Confira se a equipe teve gols ou cartões nesta partida.")
  await db.query(`INSERT INTO sumulas_jogos
    (jogo_id,versao,regras,eventos,zerar,simultaneos,revisado_por)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [jogoId,s.versao,regras,JSON.stringify(eventos),s.zerar,s.simultaneos,req.usuario.id])
}

// Avisos do app. O provedor recebe apenas um sinal, sem o conteúdo da mensagem.
// Caixa individual. Uma inscrição push pode ser removida ou lida pelo aparelho
// sem apagar o histórico nem marcar a notificação como lida pelo usuário.
// A revisão muda quando o jogo, o vínculo ou a presença muda. Um aviso antigo
// nunca deve substituir uma resposta já dada por outro aparelho ou pela gestão.
const revisaoAvisoSQL="concat(u.id,':',j.xmin::text,':',p.id,':',p.xmin::text)"
const aceitaRespostaSQL=`n.tipo IN ('novo','lembrete','alteracao') AND j.status='AGENDADO'
  AND ${inicioPartida}>clock_timestamp() AND p.resposta='PENDENTE' AND p.fila_desde IS NULL`

const votarCraqueSQL=`(j.status='FINALIZADO' AND p.presente_real IS TRUE AND EXISTS (
  SELECT 1 FROM syngest_craque.eleicoes e JOIN syngest_craque.candidatos c USING(jogo_id)
  WHERE e.jogo_id=j.id AND e.turma_id=j.turma_id AND c.jogador_id=a.id
    AND e.encerra_em>now() AND e.apurada_em IS NULL
    AND NOT EXISTS(SELECT 1 FROM syngest_craque.votantes v WHERE v.jogo_id=j.id
      AND (v.jogador_id=a.id OR v.usuario_id=u.usuario_id))))`
const premioCraqueSQL=`(j.status='FINALIZADO' AND p.presente_real IS TRUE AND EXISTS (
  SELECT 1 FROM syngest_craque.eleicoes e JOIN syngest_craque.cards d USING(jogo_id)
  WHERE e.jogo_id=j.id AND e.turma_id=j.turma_id AND e.apurada_em IS NOT NULL))`
const rotaCentral="/central/:turmaId"
const donoCentral=`u.id=$1 AND u.usuario_id=$2 AND u.turma_id=$3 AND u.perfil IN ('ADMIN','JOGADOR')`
const mesmoDestinatario=`n.vinculo_id=u.id AND n.usuario_id=u.usuario_id AND n.turma_id=u.turma_id
  AND n.jogador_id IS NOT DISTINCT FROM u.jogador_id
  AND (a.id IS NOT NULL OR (u.jogador_id IS NULL AND u.perfil='ADMIN'))
  AND n.criado_em>=now()-interval '30 days'`
const parametrosCentral=req=>[req.usuarioTurma.id,req.usuario.id,Number(req.params.turmaId)]

// O vencimento e as exceções seguem o painel do atleta. A cobrança é sempre a
// da competência atual. Ao pagar ou entrar em férias ela desaparece da caixa.
// A Central lê a própria solicitação. Só o vínculo que abriu o aviso recebe a marca de leitura.
const avisosConfirmacao=`avisos AS (
  SELECT (CASE WHEN c.situacao='pendente' THEN 'c' ELSE 'r' END)||c.id::text AS id,
    c.id AS confirmacao_id,u.id AS vinculo_id,
    CASE WHEN c.situacao='pendente' THEN 'analise' ELSE 'resultado' END AS etapa,
    CASE WHEN c.situacao='pendente' THEN 'comprovante' ELSE 'pix_'||c.situacao END AS tipo,
    CASE WHEN c.situacao='pendente' THEN c.enviado_em ELSE c.decidido_em END AS criado_em,
    jsonb_build_object('mes',to_char(c.referencia,'MM/YYYY'),'motivo',c.motivo) AS detalhe
  FROM syngest_convites.vinculos_ativos u JOIN turmas t ON t.id=u.turma_id AND t.tipo_gestao='mensalistas'
  JOIN syngest_financeiro.confirmacoes c ON c.turma_id=u.turma_id
  JOIN jogadores j ON j.id=c.jogador_id AND j.turma_id=c.turma_id
  WHERE ${donoCentral} AND (
    (c.situacao='pendente' AND u.perfil='ADMIN' AND c.enviado_em>=now()-interval '30 days')
    OR (c.situacao<>'pendente' AND c.enviado_por=u.usuario_id AND c.jogador_id=u.jogador_id AND j.status='ativo'
      AND c.decidido_em>=now()-interval '30 days' AND (c.situacao='recusado' OR c.pagamento_id IS NOT NULL))
  )
)`

// Lembretes por turma. Sem configuração, o envio fica desligado.
const rotaLembretes="/turmas/:turmaId/lembretes-mensalidade"
const relogioMensal="(now() AT TIME ZONE 'America/Sao_Paulo')"
async function configLembretes(db,req,travar=false){
  const turma=Number(req.params.turmaId)
  const {rows:[t]}=await db.query(`SELECT ${valorDoMesSQL()} AS valor_mensalidade,t.dia_vencimento
    FROM turmas t JOIN syngest_convites.vinculos_ativos u ON u.turma_id=t.id
    WHERE t.id=$1 AND t.tipo_gestao='mensalistas' AND u.id=$2 AND u.usuario_id=$3 AND u.perfil='ADMIN'
    ${travar?"FOR UPDATE OF t,u":""}`,[turma,req.usuarioTurma.id,req.usuario.id])
  validarConfirmacao(t,"Apenas administradores de turmas de mensalistas podem configurar os lembretes.",403)
  const {rows:[regra]}=await db.query(`SELECT ativo,dias_antes,no_dia,dias_depois,
    to_char(horario,'HH24:MI') AS horario,versao FROM syngest_financeiro.lembretes WHERE turma_id=$1`,[turma])
  return {...t,...(regra || {ativo:false,dias_antes:3,no_dia:true,dias_depois:3,horario:"09:00",versao:0})}
}
function falhaLembretes(res,e){
  if(e.statusConfirmacao) return res.status(e.statusConfirmacao).json({erro:e.message})
  console.error("Erro na configuração de lembretes",e.code)
  res.status(503).json({erro:"Não foi possível consultar ou salvar os lembretes. Recarregue a configuração."})
}
app.get(rotaLembretes,...acessoAdminTurma,async(req,res)=>{
  try {res.set("Cache-Control","no-store").json(await configLembretes(pool,req))}
  catch(e){falhaLembretes(res,e)}
})
app.put(rotaLembretes,...acessoAdminTurma,async(req,res)=>{
  const {ativo,dias_antes,no_dia,dias_depois,horario,versao}=req.body||{}
  const dias=x=>x===null || (Number.isInteger(x) && x>=1 && x<=30)
  if(typeof ativo!=="boolean" || typeof no_dia!=="boolean" || !dias(dias_antes) || !dias(dias_depois) ||
    !Number.isInteger(versao) || versao<0 || typeof horario!=="string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(horario))
    return res.status(400).json({erro:"Confira o horário e os prazos de 1 a 30 dias."})
  if(ativo && !dias_antes && !no_dia && !dias_depois)
    return res.status(400).json({erro:"Escolha pelo menos um momento para avisar."})
  try {
    const salva=await transacaoMensalidade(async db=>{
      const atual=await configLembretes(db,req,true)
      validarConfirmacao(versao===atual.versao,"Outra pessoa alterou os lembretes. Recarregue antes de salvar.")
      validarConfirmacao(!ativo || Number(atual.valor_mensalidade)>0,"Salve o valor da mensalidade antes de ativar os lembretes.")
      await db.query(`INSERT INTO syngest_financeiro.lembretes AS l
        (turma_id,ativo,dias_antes,no_dia,dias_depois,horario)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (turma_id) DO UPDATE SET
        ativo=EXCLUDED.ativo,dias_antes=EXCLUDED.dias_antes,no_dia=EXCLUDED.no_dia,
        dias_depois=EXCLUDED.dias_depois,horario=EXCLUDED.horario,versao=l.versao+1,alterado_em=clock_timestamp()`,
        [req.params.turmaId,ativo,dias_antes,no_dia,dias_depois,horario])
      return configLembretes(db,req)
    })
    res.json(salva)
  }catch(e){falhaLembretes(res,e)}
})

// O mês da mensalidade pode ser diferente do mês do aviso. Revalidar também
// antes de sinalizar, entregar ao aparelho ou mostrar a pendência na Central.
const venceMensal=`LEAST(n.referencia+(t.dia_vencimento-1),(n.referencia+interval '1 month')::date-1)`
const emAbertoMensal=param=>`t.tipo_gestao='mensalistas' AND ${valorDoMesSQL("n.referencia")}>0 AND l.ativo
  AND u.perfil IN ('ADMIN','JOGADOR') AND j.status='ativo' AND j.mensalista_isento IS NOT TRUE
  AND j.data_cadastro IS NOT NULL AND GREATEST(j.data_cadastro::date,j.cobranca_desde)<n.referencia+interval '1 month'
  AND n.vence=${venceMensal}
  AND NOT EXISTS (SELECT 1 FROM meses_sem_cobranca f WHERE f.turma_id=t.id
    AND f.referencia IN (n.referencia,date_trunc('month',${relogioMensal})::date))
  AND NOT EXISTS (SELECT 1 FROM syngest_financeiro.confirmacoes c WHERE c.turma_id=t.id AND c.jogador_id=j.id
    AND c.referencia=n.referencia AND c.situacao='pendente')
  AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.turma_id=t.id AND p.jogador_id=j.id
    AND p.mes=(${param}::text[])[extract(month FROM n.referencia)::int]
    AND COALESCE(p.ano_referencia,extract(year FROM p.data)::int)=extract(year FROM n.referencia)::int)`
const origemMensal=`syngest_financeiro.avisos_mensais n
  JOIN syngest_convites.vinculos_ativos u ON u.id=n.vinculo_id AND u.usuario_id=n.usuario_id AND u.turma_id=n.turma_id AND u.jogador_id=n.jogador_id
  JOIN turmas t ON t.id=u.turma_id JOIN syngest_financeiro.lembretes l ON l.turma_id=t.id
  JOIN jogadores j ON j.id=u.jogador_id AND j.turma_id=t.id`
const detalheMensal=`to_char(n.referencia,'YYYY-MM') AS referencia,to_char(n.vence,'DD/MM/YYYY') AS vencimento,
  n.vence-${relogioMensal}::date AS dias,${valorDoMesSQL("n.referencia")} AS valor,
  (n.referencia=date_trunc('month',${relogioMensal})::date AND EXISTS
    (SELECT 1 FROM pix_turmas px WHERE px.turma_id=t.id AND px.ativo)) AS pix`
const caixaMensal=`mensais AS (
  SELECT DISTINCT ON (n.referencia) n.id,n.etapa,n.criado_em,n.lido_em,${detalheMensal}
  FROM ${origemMensal} WHERE ${donoCentral} AND ${emAbertoMensal("$4")}
    AND n.previsto>=${relogioMensal}-interval '30 days' AND n.previsto<=${relogioMensal}
  ORDER BY n.referencia,n.previsto DESC,n.id DESC
)`

const pendenciasCentral=`WITH pessoa AS (
  SELECT u.id,u.usuario_id,u.turma_id,a.id AS jogador_id,a.nascimento,
         a.data_cadastro,a.mensalista_isento,a.cobranca_desde,t.tipo_gestao,t.dia_vencimento,
         (now() AT TIME ZONE 'America/Sao_Paulo')::date AS hoje
    FROM syngest_convites.vinculos_ativos u JOIN turmas t ON t.id=u.turma_id
    JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=u.turma_id AND a.status='ativo'
    WHERE ${donoCentral}
), mensal AS (
  SELECT *,LEAST(mes+(dia_vencimento-1),(mes+interval '1 month')::date-1) AS vence
  FROM pessoa CROSS JOIN LATERAL (SELECT date_trunc('month',hoje)::date AS mes) ref
  WHERE tipo_gestao='mensalistas' AND mensalista_isento IS NOT TRUE AND data_cadastro IS NOT NULL
    AND GREATEST(data_cadastro::date,cobranca_desde)<mes+interval '1 month'
    AND NOT EXISTS (SELECT 1 FROM syngest_financeiro.lembretes l WHERE l.turma_id=pessoa.turma_id AND l.ativo)
    AND NOT EXISTS (SELECT 1 FROM meses_sem_cobranca f WHERE f.turma_id=pessoa.turma_id AND f.referencia=mes)
    AND NOT EXISTS (SELECT 1 FROM syngest_financeiro.confirmacoes c WHERE c.turma_id=pessoa.turma_id
      AND c.jogador_id=pessoa.jogador_id AND c.referencia=mes AND c.situacao='pendente')
    AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.turma_id=pessoa.turma_id AND p.jogador_id=pessoa.jogador_id
      AND p.mes=($4::text[])[EXTRACT(MONTH FROM hoje)::int]
      AND COALESCE(p.ano_referencia,EXTRACT(YEAR FROM p.data)::int)=EXTRACT(YEAR FROM hoje)::int)
), pessoais AS (
  SELECT id,usuario_id,turma_id,jogador_id,'aniversario' AS tipo,hoje AS referencia
    FROM pessoa WHERE ${aniversarioEm("nascimento","hoje")}
  UNION ALL
  SELECT id,usuario_id,turma_id,jogador_id,CASE WHEN hoje>=vence THEN 'atrasada' ELSE 'aberta' END,vence FROM mensal
)`

app.post(rotaCentral+"/sincronizar",verificarToken,verificarAcessoTurma,async(req,res)=>{
  const args=[...parametrosCentral(req),mesesCobranca]
  try {
    // Uma segunda consulta vê também o registro criado por outra aba concorrente.
    await pool.query(`${pendenciasCentral}
      INSERT INTO syngest_push.central(vinculo_id,usuario_id,turma_id,jogador_id,tipo,referencia)
      SELECT id,usuario_id,turma_id,jogador_id,tipo,referencia FROM pessoais
      ON CONFLICT DO NOTHING`,args)
    const {rows}=await pool.query(`${pendenciasCentral}, ${avisosConfirmacao}, ${caixaMensal}
      SELECT n.id::text,n.tipo,n.jogo_id,
        CASE WHEN ${aceitaRespostaSQL} THEN n.detalhe || jsonb_build_object(
          'revisao',${revisaoAvisoSQL},'quando',to_char(j.data+j.hora,'DD/MM · HH24:MI'),'local',j.local)
          ELSE n.detalhe END AS detalhe,n.criado_em,n.lido_em IS NOT NULL AS lida,
        to_char(n.referencia,'DD/MM/YYYY') AS referencia,j.status,
        CASE WHEN n.tipo='avaliacao' THEN EXISTS (SELECT 1 FROM avaliacoes_jogos av
          WHERE av.jogo_id=n.jogo_id AND av.jogador_id=n.jogador_id) ELSE false END AS avaliada
      FROM syngest_push.central n JOIN syngest_convites.vinculos_ativos u ON u.id=n.vinculo_id
      JOIN turmas t ON t.id=u.turma_id
      LEFT JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=u.turma_id AND a.status='ativo'
      LEFT JOIN jogos j ON j.id=n.jogo_id AND j.turma_id=u.turma_id
      LEFT JOIN presencas p ON p.jogo_id=j.id AND p.jogador_id=a.id
      WHERE ${donoCentral} AND ${mesmoDestinatario}
        AND (n.jogo_id IS NULL OR j.id IS NOT NULL)
        AND (n.tipo NOT IN ('aberta','atrasada') OR EXISTS
          (SELECT 1 FROM pessoais x WHERE x.tipo=n.tipo AND x.referencia=n.referencia))
        AND (n.tipo<>'craque_votar' OR ${votarCraqueSQL})
        AND (n.tipo<>'craque_resultado' OR ${premioCraqueSQL})
        AND (n.tipo<>'avaliacao' OR (t.tipo_gestao='mensalistas' AND j.status='FINALIZADO'
          AND EXISTS(SELECT 1 FROM presencas p WHERE p.jogo_id=j.id AND p.jogador_id=a.id AND p.presente_real)))
        AND (n.tipo<>'lembrete' OR (j.status='AGENDADO' AND ${inicioPartida}>now()
          AND EXISTS(SELECT 1 FROM presencas p WHERE p.jogo_id=j.id AND p.jogador_id=a.id
            AND p.resposta='PENDENTE' AND p.fila_desde IS NULL)))
      UNION ALL
      SELECT a.id,a.tipo,NULL,a.detalhe,a.criado_em,l.lido_em IS NOT NULL,NULL,NULL,false
      FROM avisos a LEFT JOIN syngest_financeiro.leituras l USING(confirmacao_id,vinculo_id,etapa)
      UNION ALL
      SELECT 'm'||m.id,'mensal_'||m.etapa,NULL,
        jsonb_build_object('referencia',m.referencia,'vencimento',m.vencimento,'dias',m.dias,'valor',m.valor,'pix',m.pix),
        m.criado_em,m.lido_em IS NOT NULL,m.vencimento,NULL,false FROM mensais m
      ORDER BY criado_em DESC,id DESC`,args)
    res.json(rows)
  } catch(e) {
    console.error("Erro ao carregar a central",e.code)
    res.status(503).json({erro:"Não foi possível carregar suas notificações."})
  }
})

// Marcar todas afeta só os IDs exibidos, inclusive se um aviso chegar durante o clique.
app.put(rotaCentral+"/lidas",verificarToken,verificarAcessoTurma,async(req,res)=>{
  const ids=req.body?.ids
  if(!Array.isArray(ids) || !ids.length || ids.length>500 ||
    ids.some(id=>typeof id!=="string" || (!/^[cr][1-9]\d{0,9}$/.test(id) && (!/^m?[1-9]\d{0,18}$/.test(id) || BigInt(id.replace(/^m/,""))>9223372036854775807n))))
    return res.status(400).json({erro:"Seleção inválida."})
  try {
    const comuns=ids.filter(id=>/^\d/.test(id))
    const {rows}=await pool.query(`WITH ${avisosConfirmacao}, recibos AS (
      INSERT INTO syngest_financeiro.leituras(confirmacao_id,vinculo_id,etapa)
      SELECT confirmacao_id,vinculo_id,etapa FROM avisos WHERE id=ANY($5::text[])
      ON CONFLICT DO NOTHING
    ), lidos_mensais AS (
      UPDATE syngest_financeiro.avisos_mensais n SET lido_em=COALESCE(n.lido_em,now())
      FROM syngest_convites.vinculos_ativos u JOIN jogadores j ON j.id=u.jogador_id AND j.turma_id=u.turma_id AND j.status='ativo'
      WHERE ${donoCentral} AND n.vinculo_id=u.id AND n.usuario_id=u.usuario_id AND n.turma_id=u.turma_id
        AND n.jogador_id=u.jogador_id AND ('m'||n.id)=ANY($5::text[])
      RETURNING 'm'||n.id AS id
    ), outros AS (
      UPDATE syngest_push.central n SET lido_em=COALESCE(n.lido_em,now())
      FROM syngest_convites.vinculos_ativos u LEFT JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=u.turma_id AND a.status='ativo'
      WHERE ${donoCentral} AND ${mesmoDestinatario} AND n.id=ANY($4::bigint[])
      RETURNING n.id::text
    ) SELECT id FROM outros UNION ALL SELECT id FROM lidos_mensais UNION ALL SELECT id FROM avisos WHERE id=ANY($5::text[])`,
      [...parametrosCentral(req),comuns,ids])
    res.json({ids:rows.map(x=>x.id)})
  } catch(e) {
    console.error("Erro ao salvar a leitura",e.code)
    res.status(503).json({erro:"Não foi possível marcar a leitura."})
  }
})


const aniversariosPush = (() => {
  const ambiente = process.env.RENDER==="true" || process.env.NODE_ENV==="production" ? "producao" : "local"
  const senha = process.env.PUSH_KEY_PASSWORD || process.env.JWT_SECRET
  const zona = "America/Sao_Paulo"
  let carregandoChave, emAndamento = false

  // Mantém o fluxo anterior de aniversários durante a atualização do banco.
  let filaPronta=false,verificarDepois=0
  async function temFila(db){
    if(filaPronta || Date.now()<verificarDepois) return filaPronta
    const r=await db.query("SELECT to_regclass('syngest_push.avisos_jogos') IS NOT NULL AS pronta")
    filaPronta=r.rows[0].pronta
    verificarDepois=Date.now()+60000
    return filaPronta
  }

  // O par VAPID é independente da chave de login e sobrevive a reinícios do servidor.
  async function carregarChave() {
    if (!senha) throw Error("Chave de proteção não configurada")
    const consultar = async () => (await pool.query(
      "SELECT publica,privada_cifrada FROM syngest_push.chaves WHERE ambiente=$1",[ambiente])).rows[0]
    let par = await consultar()
    if (!par) {
      const chaves = crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"})
      const {x,y} = chaves.publicKey.export({format:"jwk"})
      const publica = Buffer.concat([Buffer.from([4]),Buffer.from(x,"base64url"),Buffer.from(y,"base64url")]).toString("base64url")
      const cifrada = chaves.privateKey.export({type:"pkcs8",format:"pem",cipher:"aes-256-cbc",passphrase:senha})
      await pool.query(`INSERT INTO syngest_push.chaves(ambiente,publica,privada_cifrada)
        VALUES($1,$2,$3) ON CONFLICT (ambiente) DO NOTHING`,[ambiente,publica,cifrada])
      par = await consultar()
    }
    return {publica:par.publica, privada:crypto.createPrivateKey({key:par.privada_cifrada,passphrase:senha})}
  }

  function chave() {
    if (!carregandoChave) carregandoChave = carregarChave().catch(e=>{carregandoChave=null;throw e})
    return carregandoChave
  }

  function destino(valor) {
    if (typeof valor!=="string" || Buffer.byteLength(valor)>2048 || valor.length<24) return null
    try {
      const u = new URL(valor)
      if (u.protocol!=="https:" || u.port || u.username || u.password || u.hash || u.pathname==="/") return null
      if (!["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(u.hostname)
        && !u.hostname.endsWith(".push.apple.com") && !u.hostname.endsWith(".notify.windows.com")) return null
      return u.href===valor ? u : null
    } catch { return null }
  }

  // Credencial limitada a respostas de presença no aparelho. O login nunca vai para o worker.
  const publicoResposta="syngest:presenca:"+ambiente
  const chaveResposta=()=>crypto.createHmac("sha256",senha).update(publicoResposta+"/v1").digest()
  function autorizarResposta(usuario,aparelho) {
    if (!Number.isSafeInteger(usuario.exp) || usuario.exp<=Date.now()/1000) return null
    return jwt.sign({id:usuario.id,vs:usuario.vs ?? 0,aparelho:String(aparelho),exp:usuario.exp},
      chaveResposta(),{algorithm:"HS256",audience:publicoResposta})
  }

  const rota = "/meu-painel/:turmaId/aniversario"
  async function verificarAtleta(req,res,next) {
    try {
      const r = await pool.query(`SELECT nascimento IS NOT NULL AS tem_data
        FROM jogadores WHERE turma_id=$1 AND id=$2 AND status='ativo'`,
        [req.params.turmaId,req.usuarioTurma.jogador_id])
      if (!r.rowCount) return res.status(403).json({erro:"É necessário um vínculo com um atleta ativo."})
      req.temNascimento = r.rows[0].tem_data
      next()
    } catch { res.status(503).json({erro:"Não foi possível verificar o atleta."}) }
  }

  app.get(rota,verificarToken,verificarAcessoTurma,verificarAtleta,async(req,res)=>{
    try {
      res.json({publica:(await chave()).publica,tem_data:req.temNascimento,assinatura:assinaturaTurmas(req.usuario.id)})
    } catch (e) {
      console.error("Falha ao preparar os avisos de aniversário",e.code)
      res.status(503).json({erro:"Avisos temporariamente indisponíveis."})
    }
  })

  app.put(rota,verificarToken,verificarAcessoTurma,verificarAtleta,async(req,res)=>{
    const url = destino(req.body?.endpoint)
    if (!url) return res.status(400).json({erro:"Serviço de notificações incompatível."})
    try {
      const fila=await temFila(pool)
      const aceitaJogos=fila && req.body?.jogos===true && process.env.PUSH_JOGOS!=="off"
      const aceitaMensalidades=fila && req.body?.mensalidades===true
      if(!req.temNascimento && !aceitaJogos && !aceitaMensalidades) return res.status(409).json({erro:"Não há avisos disponíveis para esse aparelho."})
      const par = await chave()
      if (req.body.publica!==par.publica) return res.status(409).json({erro:"Atualize o aplicativo e tente novamente."})
      const r = fila ? await pool.query(`INSERT INTO syngest_push.aparelhos AS a(usuario_id,ambiente,endpoint,jogos_ativos,mensalidades_ativas)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(endpoint) DO UPDATE SET atualizado_em=now(),
          jogos_ativos=EXCLUDED.jogos_ativos,mensalidades_ativas=EXCLUDED.mensalidades_ativas
        WHERE a.usuario_id=EXCLUDED.usuario_id AND a.ambiente=EXCLUDED.ambiente RETURNING id`,
        [req.usuario.id,ambiente,url.href,aceitaJogos,aceitaMensalidades]) : await pool.query(`INSERT INTO syngest_push.aparelhos AS a(usuario_id,ambiente,endpoint)
        VALUES($1,$2,$3) ON CONFLICT(endpoint) DO UPDATE SET atualizado_em=now()
        WHERE a.usuario_id=EXCLUDED.usuario_id AND a.ambiente=EXCLUDED.ambiente RETURNING id`,
        [req.usuario.id,ambiente,url.href])
      if (!r.rowCount) return res.status(409).json({erro:"Desative as notificações da outra conta neste aparelho."})
      const autorizacao=aceitaJogos && req.body.respostaRapida===true
        ? autorizarResposta(req.usuario,r.rows[0].id) : null
      res.set("Cache-Control","private, no-store").json({ok:true,autorizacao,expira:autorizacao ? req.usuario.exp : null})
      executar()
    } catch (e) {
      console.error("Falha ao salvar aviso de aniversário",e.code)
      res.status(503).json({erro:"Não foi possível ativar os avisos."})
    }
  })

  // A saída continua permitida mesmo se o último vínculo do jogador tiver sido removido.
  app.post("/notificacoes/aniversario/desativar",verificarToken,async(req,res)=>{
    const url = destino(req.body?.endpoint)
    if (!url) return res.status(400).json({erro:"Inscrição inválida."})
    try {
      await pool.query("DELETE FROM syngest_push.aparelhos WHERE usuario_id=$1 AND ambiente=$2 AND endpoint=$3",
        [req.usuario.id,ambiente,url.href])
      res.json({ok:true})
    } catch { res.status(503).json({erro:"Não foi possível remover a inscrição."}) }
  })

  function horario(agora) {
    const local = agora.toLocaleString("sv-SE",{timeZone:zona,hourCycle:"h23"})
    const [h,m,s] = local.slice(11,19).split(":").map(Number)
    return {dia:local.slice(0,10),aberto:h>=9,ttl:Math.max(0,86399-h*3600-m*60-s)}
  }

  // O serviço de push recebe só um sinal. O aparelho consulta apenas os nomes
  // do dia, sem precisar gravar o token de login no service worker.
  function assinaturaTurmas(usuario) {
    return crypto.createHmac("sha256",senha)
      .update("aniversario/turmas/v1/"+ambiente+"/"+usuario).digest("base64url")
  }

  // A reserva e o texto do aviso usam os mesmos vínculos, inclusive em 01/03.
  const turmasDoDia = `
    SELECT t.nome FROM syngest_convites.vinculos_ativos u
    JOIN jogadores j ON j.id=u.jogador_id AND j.turma_id=u.turma_id
    JOIN turmas t ON t.id=u.turma_id
    WHERE u.usuario_id=d.usuario_id AND u.perfil IN ('ADMIN','JOGADOR')
      AND j.status='ativo' AND ${aniversarioEm("j.nascimento","$2::date")}`

  app.post("/notificacoes/aniversario/turmas",async(req,res)=>{
    res.set("Cache-Control","private, no-store")
    const url = destino(req.body?.endpoint)
    const assinatura = req.body?.assinatura
    const hoje = horario(new Date())
    if (!hoje.aberto || !url || typeof assinatura!=="string" || !/^[\w-]{43}$/.test(assinatura))
      return res.status(403).end()
    try {
      // A notificação pode chegar enquanto o provedor ainda confirma o envio.
      const {rows:[aviso]} = await pool.query(`
        SELECT d.usuario_id,ARRAY(${turmasDoDia} ORDER BY t.nome,t.id) AS turmas
        FROM syngest_push.aparelhos d
        WHERE d.ambiente=$1 AND d.endpoint=$3
          AND (d.ultimo_envio=$2::date OR d.tentar_apos>now())`,[ambiente,hoje.dia,url.href])
      if (!aviso || !crypto.timingSafeEqual(Buffer.from(assinatura),Buffer.from(assinaturaTurmas(aviso.usuario_id))))
        return res.status(403).end()
      res.json({turmas:aviso.turmas})
    } catch { res.status(503).end() }
  })

  // Reserva atômica entre réplicas. Um atleta em duas turmas recebe uma vez por aparelho.
  async function reservar(dia) {
    const {rows} = await pool.query(`
      UPDATE syngest_push.aparelhos AS a SET tentar_apos=now()+interval '30 minutes'
      WHERE a.id=(
        SELECT d.id FROM syngest_push.aparelhos d
        WHERE d.ambiente=$1 AND d.ultimo_envio IS DISTINCT FROM $2::date AND d.tentar_apos<=now()
          AND EXISTS (${turmasDoDia})
        ORDER BY d.tentar_apos,d.id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) RETURNING a.id,a.endpoint`,[ambiente,dia])
    return rows[0]
  }

  async function sinal(url,ttl,topic){
    const par=await chave()
    const token = jwt.sign({aud:url.origin,sub:"https://www.syngest.tec.br/"},par.privada,{algorithm:"ES256",expiresIn:"1h"})
    const resposta = await fetch(url.href,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{Authorization:"vapid t="+token+", k="+par.publica,TTL:String(ttl),Topic:topic}
    })
    await resposta.body?.cancel().catch(()=>{})
    return resposta
  }

  async function enviar(aparelho,dia) {
    const url = destino(aparelho.endpoint)
    if (!url) return
    const agora = horario(new Date())
    if (agora.dia!==dia || !agora.aberto || !agora.ttl) return
    const resposta=await sinal(url,agora.ttl,"syngest-aniversario")
    if (resposta.ok) {
      await pool.query("UPDATE syngest_push.aparelhos SET ultimo_envio=$1 WHERE id=$2",[dia,aparelho.id])
    } else if ([404,410].includes(resposta.status)) {
      await pool.query("DELETE FROM syngest_push.aparelhos WHERE id=$1",[aparelho.id])
    } else {
      console.warn("Serviço de aniversário recusou a entrega",resposta.status)
    }
  }

  async function executar() {
    if (emAndamento || process.env.PUSH_ANIVERSARIO==="off") return
    const inicio = horario(new Date())
    if (!inicio.aberto) return
    emAndamento = true
    try {
      while (horario(new Date()).dia===inicio.dia) {
        const dispositivo = await reservar(inicio.dia)
        if (!dispositivo) break
        try { await enviar(dispositivo,inicio.dia) }
        catch (e) { console.warn("Aviso pendente para nova tentativa",e.code || e.name) }
      }
    } catch (e) { console.error("Falha na rotina de aniversários",e.code) }
    finally { emAndamento = false }
  }

  const mensalidades = (() => {
    // Partir da data de hoje e desfazer o deslocamento contempla viradas de mês e de ano.
    const gerar=`WITH agenda AS (
      SELECT l.turma_id,x.etapa,${relogioMensal}::date-x.deslocamento AS vence,
        ${relogioMensal}::date+l.horario AS previsto
      FROM syngest_financeiro.lembretes l
      CROSS JOIN LATERAL (VALUES ('antes',-l.dias_antes),('dia',CASE WHEN l.no_dia THEN 0 END),
        ('depois',l.dias_depois)) x(etapa,deslocamento)
      WHERE l.ativo AND x.deslocamento IS NOT NULL AND l.horario<=${relogioMensal}::time
        AND l.alterado_em AT TIME ZONE 'America/Sao_Paulo'<=${relogioMensal}::date+l.horario
    )
    INSERT INTO syngest_financeiro.avisos_mensais(vinculo_id,usuario_id,turma_id,jogador_id,referencia,vence,etapa,previsto)
    SELECT u.id,u.usuario_id,t.id,j.id,n.referencia,n.vence,n.etapa,n.previsto
    FROM (SELECT *,date_trunc('month',vence)::date AS referencia FROM agenda) n
    JOIN turmas t ON t.id=n.turma_id JOIN syngest_financeiro.lembretes l ON l.turma_id=t.id
    JOIN syngest_convites.vinculos_ativos u ON u.turma_id=t.id JOIN jogadores j ON j.id=u.jogador_id AND j.turma_id=t.id
    WHERE ${emAbertoMensal("$1")} ON CONFLICT DO NOTHING`
    const aparelhos=`${origemMensal}
      JOIN syngest_push.aparelhos d ON d.usuario_id=u.usuario_id AND d.mensalidades_ativas`
    const enfileirado=`${aparelhos} JOIN syngest_push.entregas_mensais e ON e.aviso_id=n.id AND e.aparelho_id=d.id`
    const valido=`n.previsto>=${relogioMensal}::date AND n.previsto<=${relogioMensal}
      AND n.previsto>=l.alterado_em AT TIME ZONE 'America/Sao_Paulo' AND n.lido_em IS NULL
      AND ${emAbertoMensal("$2")}`
    async function retirar(){
      const {rows}=await pool.query(`WITH alvo AS (
        SELECT n.id,d.id AS aparelho,d.endpoint FROM ${enfileirado}
        WHERE d.ambiente=$1 AND e.sinal_em IS NULL AND e.lido_em IS NULL AND e.tentativas<6
          AND e.tentar_apos<=now() AND ${valido}
        ORDER BY e.tentar_apos,n.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
      ) UPDATE syngest_push.entregas_mensais e SET tentativas=e.tentativas+1,
          tentar_apos=now()+make_interval(secs=>LEAST(900,60*(1<<e.tentativas)))
        FROM alvo a WHERE e.aviso_id=a.id AND e.aparelho_id=a.aparelho
        RETURNING a.*,GREATEST(1,LEAST(3600,floor(extract(epoch FROM
          ((${relogioMensal}::date+1)::timestamp-${relogioMensal})))))::int AS ttl`,[ambiente,mesesCobranca])
      return rows[0]
    }
    async function consumir(id){
      if(process.env.PUSH_MENSALIDADES==="off") return []
      const {rows}=await pool.query(`WITH atuais AS (
        SELECT n.id,t.id AS turma_id,t.nome AS turma,${detalheMensal} FROM ${enfileirado}
        WHERE d.id=$1 AND d.ambiente=$3 AND e.tentativas>0 AND e.lido_em IS NULL AND ${valido}
      ) UPDATE syngest_push.entregas_mensais e SET lido_em=now() FROM atuais a
        WHERE e.aparelho_id=$1 AND e.aviso_id=a.id AND e.lido_em IS NULL RETURNING a.*`,[id,mesesCobranca,ambiente])
      return rows
    }
    async function enviar(a){
      const url=destino(a.endpoint)
      if(!url) return
      const r=await sinal(url,a.ttl,"syngest-mensalidades")
      if(r.ok) await pool.query("UPDATE syngest_push.entregas_mensais SET sinal_em=now() WHERE aviso_id=$1 AND aparelho_id=$2",[a.id,a.aparelho])
      else if([404,410].includes(r.status))
        await pool.query("DELETE FROM syngest_push.aparelhos WHERE id=$1 AND ambiente=$2",[a.aparelho,ambiente])
      else console.warn("Provedor recusou o lembrete",r.status)
    }
    let rodando=false,limpeza=0
    async function processar(){
      if(rodando) return
      rodando=true
      try {
        if(Date.now()>=limpeza){
          await pool.query(`DELETE FROM syngest_financeiro.avisos_mensais WHERE previsto<${relogioMensal}-interval '60 days'`)
          limpeza=Date.now()+86400000
        }
        await pool.query(gerar,[mesesCobranca])
        if(process.env.PUSH_MENSALIDADES==="off") return
        await pool.query(`INSERT INTO syngest_push.entregas_mensais(aviso_id,aparelho_id)
          SELECT n.id,d.id FROM ${aparelhos} WHERE d.ambiente=$1 AND ${valido} ON CONFLICT DO NOTHING`,[ambiente,mesesCobranca])
        for(let i=0;i<100;i++){
          const a=await retirar()
          if(!a) break
          try {await enviar(a)} catch(e){console.warn("Nova tentativa de lembrete agendada",e.code||e.name)}
        }
      } catch(e){console.error("Falha na fila de mensalidades",e.code)}
      finally{rodando=false}
    }
    return {processar,consumir}
  })()

  // A fila guarda referências, nunca o endereço do aparelho nem o texto da mensagem.
  // Os vínculos e a presença são conferidos na gravação, no envio e na leitura.
  const jogos = (() => {
    const horas=Number(process.env.LEMBRETE_JOGO_HORAS || 6)
    const antecedencia=Number.isInteger(horas) && horas>=1 && horas<=72 ? horas : 6
    const habilitado=()=>process.env.PUSH_JOGOS!=="off"
    const convocado=`(p.id IS NOT NULL AND p.resposta IS DISTINCT FROM 'RECUSADO')`
    const cancelavel=`(${convocado} OR (j.programacao_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM presencas x WHERE x.jogo_id=j.id)))`
    const pendente=`p.resposta='PENDENTE' AND p.fila_desde IS NULL`
    // Revalidar ao reservar e ao abrir o aviso, inclusive se o atleta já avaliou em outro aparelho.
    const avaliavel=`(j.status='FINALIZADO' AND p.presente_real IS TRUE
      AND EXISTS (SELECT 1 FROM turmas t WHERE t.id=j.turma_id AND t.tipo_gestao='mensalistas')
      AND NOT EXISTS (SELECT 1 FROM avaliacoes_jogos av WHERE av.jogo_id=j.id AND av.jogador_id=a.id))`
    const ativos=`JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=j.turma_id AND a.status='ativo'
      LEFT JOIN presencas p ON p.jogo_id=j.id AND p.jogador_id=a.id`
    const destinoAtual=`JOIN syngest_push.aparelhos d ON d.id=n.aparelho_id AND d.jogos_ativos
      JOIN jogos j ON j.id=n.jogo_id
      JOIN syngest_convites.vinculos_ativos u ON u.usuario_id=d.usuario_id AND u.turma_id=j.turma_id
        AND u.jogador_id=n.jogador_id AND u.perfil IN ('ADMIN','JOGADOR')
      ${ativos}`
    const valido=`n.expira_em>now() AND n.lido_em IS NULL AND (
      (n.tipo='avaliacao' AND ${avaliavel})
      OR (n.tipo='craque_votar' AND ${votarCraqueSQL})
      OR (n.tipo='craque_resultado' AND ${premioCraqueSQL})
      OR (n.tipo='cancelamento' AND j.status='CANCELADO' AND ${cancelavel})
      OR (j.status='AGENDADO' AND ${inicioPartida}>now() AND ${convocado} AND
         CASE n.tipo WHEN 'lembrete' THEN ${pendente}
              WHEN 'novo' THEN ${pendente}
              WHEN 'vaga' THEN p.resposta='CONFIRMADO'
              ELSE n.tipo='alteracao' END))`
    const inserir=`INSERT INTO syngest_push.avisos_jogos AS n
      (aparelho_id,jogo_id,jogador_id,tipo,expira_em)
      SELECT DISTINCT d.id,j.id,a.id,$2::text,
        CASE WHEN $2='avaliacao' THEN now()+interval '24 hours'
             WHEN $2='craque_votar' THEN (SELECT encerra_em FROM syngest_craque.eleicoes WHERE jogo_id=j.id)
             WHEN $2='craque_resultado' THEN now()+interval '24 hours'
             WHEN $2='cancelamento' THEN LEAST(${inicioPartida}+interval '2 hours',now()+interval '6 hours')
             ELSE ${inicioPartida} END
      FROM jogos j JOIN syngest_convites.vinculos_ativos u ON u.turma_id=j.turma_id AND u.perfil IN ('ADMIN','JOGADOR')
      JOIN syngest_push.aparelhos d ON d.usuario_id=u.usuario_id AND d.ambiente=$1 AND d.jogos_ativos
      ${ativos}`

    // A caixa da conta independe do aparelho e da entrega pelo provedor de push.
    const inicioCentral=`INSERT INTO syngest_push.central
      (vinculo_id,usuario_id,turma_id,jogador_id,jogo_id,tipo,detalhe)
      SELECT u.id,u.usuario_id,j.turma_id,u.jogador_id,j.id,$1::text,
        jsonb_build_object('quando',to_char(j.data+j.hora,'DD/MM · HH24:MI'),
          'local',j.local,'motivo',CASE WHEN $1='cancelamento' THEN j.motivo_cancelamento END)
      FROM jogos j JOIN syngest_convites.vinculos_ativos u ON u.turma_id=j.turma_id AND u.perfil IN ('ADMIN','JOGADOR')`
    const adminSemAtleta=`(u.perfil='ADMIN' AND u.jogador_id IS NULL)`

    async function registrarCentral(db,id,tipo,atletas){
      await db.query("SAVEPOINT central_partida")
      try {
        await db.query(`${inicioCentral}
          LEFT ${ativos}
          WHERE j.id=$2 AND ($3::int[] IS NULL OR a.id=ANY($3))
            AND CASE WHEN $1='avaliacao' THEN ${avaliavel}
              WHEN $1='craque_votar' THEN ${votarCraqueSQL}
              WHEN $1='craque_resultado' THEN ${premioCraqueSQL}
              WHEN $1='cancelamento' THEN j.status='CANCELADO' AND (${cancelavel} OR ${adminSemAtleta})
              WHEN $1='vaga' THEN j.status='AGENDADO' AND p.resposta='CONFIRMADO'
              ELSE j.status='AGENDADO' AND ${inicioPartida}>now() AND (${convocado} OR ${adminSemAtleta}) END
            AND (a.id IS NOT NULL OR ${adminSemAtleta})
          ON CONFLICT DO NOTHING`,[tipo,id,atletas])
      } catch(e) {
        await db.query("ROLLBACK TO SAVEPOINT central_partida")
        console.error("Falha ao registrar na central",e.code)
      } finally { await db.query("RELEASE SAVEPOINT central_partida") }
    }

    // A automação também atende quem nunca cadastrou um telefone.
    let proximaRotina=0,proximoDia=""
    async function rotinaCentral(){
      if(Date.now()<proximaRotina) return
      const dia=horario(new Date()).dia
      if(dia!==proximoDia){
        await pool.query("DELETE FROM syngest_push.central WHERE criado_em<now()-interval '30 days'")
        await pool.query(`INSERT INTO syngest_push.central
          (vinculo_id,usuario_id,turma_id,jogador_id,tipo,referencia)
          SELECT u.id,u.usuario_id,u.turma_id,a.id,'aniversario',$1::date
          FROM syngest_convites.vinculos_ativos u JOIN jogadores a ON a.turma_id=u.turma_id AND a.id=u.jogador_id
          WHERE u.perfil IN ('ADMIN','JOGADOR') AND a.status='ativo'
            AND ${aniversarioEm("a.nascimento","$1::date")} ON CONFLICT DO NOTHING`,[dia])
        proximoDia=dia
      }
      await pool.query(`${inicioCentral} ${ativos}
        WHERE j.status='AGENDADO' AND ${pendente}
          AND ${inicioPartida}>now()+interval '10 minutes'
          AND ${inicioPartida}<=now()+make_interval(hours=>$2::int)
          AND NOT EXISTS (SELECT 1 FROM syngest_push.central c
            WHERE c.vinculo_id=u.id AND c.jogo_id=j.id AND (c.tipo='lembrete'
              OR (c.tipo IN ('novo','alteracao') AND
                  c.criado_em>=${inicioPartida}-make_interval(hours=>$2::int)-interval '1 hour')))
        ON CONFLICT DO NOTHING`,["lembrete",antecedencia])
      proximaRotina=Date.now()+60000
    }


    async function registrar(db,id,tipo,atletas=null){
      await registrarCentral(db,id,tipo,atletas)
      if(!habilitado()) return
      // A falha de um aviso não pode impedir a confirmação de uma vaga ou o cancelamento.
      await db.query("SAVEPOINT avisos_partida")
      try {
        if(!await temFila(db)) return
        if(tipo==="alteracao" || tipo==="cancelamento"){
          await db.query(`UPDATE syngest_push.avisos_jogos n SET lido_em=now()
            FROM syngest_push.aparelhos d WHERE d.id=n.aparelho_id AND d.ambiente=$1
            AND n.jogo_id=$2 AND n.lido_em IS NULL AND (n.tipo<>'vaga' OR $3='cancelamento')`,
            [ambiente,id,tipo])
        }
        await db.query(`${inserir}
          WHERE j.id=$3 AND ($4::int[] IS NULL OR a.id=ANY($4))
            AND CASE WHEN $2='avaliacao' THEN ${avaliavel}
                     WHEN $2='craque_votar' THEN ${votarCraqueSQL}
                     WHEN $2='craque_resultado' THEN ${premioCraqueSQL}
                     WHEN $2='cancelamento' THEN j.status='CANCELADO' AND ${cancelavel}
                        AND ${inicioPartida}+interval '2 hours'>now()
                     ELSE j.status='AGENDADO' AND ${inicioPartida}>now() AND ${convocado} END
          ON CONFLICT(aparelho_id,jogo_id,tipo) DO UPDATE SET
            id=DEFAULT,jogador_id=EXCLUDED.jogador_id,criado_em=now(),expira_em=EXCLUDED.expira_em,
            tentar_apos=now(),tentativas=0,sinal_em=NULL,lido_em=NULL
          WHERE n.tipo IN ('alteracao','vaga')`,[ambiente,tipo,id,atletas])
      } catch(e){
        await db.query("ROLLBACK TO SAVEPOINT avisos_partida")
        console.error("Aviso de partida não registrado",e.code)
      } finally { await db.query("RELEASE SAVEPOINT avisos_partida") }
    }

    async function lembrar(){
      // Uma única janela por partida. Não duplicar um convite ou alteração recém-enviados.
      await pool.query(`${inserir}
        WHERE j.status='AGENDADO' AND ${pendente}
          AND ${inicioPartida}>now()+interval '10 minutes'
          AND ${inicioPartida}<=now()+make_interval(hours=>$3::int)
          AND NOT EXISTS (SELECT 1 FROM syngest_push.avisos_jogos x
            WHERE x.aparelho_id=d.id AND x.jogo_id=j.id AND
              (x.tipo='lembrete' OR (x.tipo IN ('novo','alteracao') AND
                (x.criado_em>=${inicioPartida}-make_interval(hours=>$3::int)-interval '1 hour'
                 OR (x.lido_em IS NULL AND x.sinal_em IS NULL)))))
        ON CONFLICT(aparelho_id,jogo_id,tipo) DO NOTHING`,[ambiente,"lembrete",antecedencia])
    }

    // Reúne os eventos do aparelho em um sinal. Réplicas não reservam o mesmo lote.
    async function retirar(){
      const {rows}=await pool.query(`WITH alvo AS (
        SELECT d.id,d.endpoint FROM syngest_push.avisos_jogos n ${destinoAtual}
        WHERE d.ambiente=$1 AND n.sinal_em IS NULL AND n.tentar_apos<=now()
          AND n.tentativas<6 AND ${valido}
        ORDER BY n.tentar_apos,n.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
      ), lote AS (
        UPDATE syngest_push.avisos_jogos n SET tentativas=n.tentativas+1,
          tentar_apos=now()+make_interval(secs=>LEAST(900,60*(1<<n.tentativas)))
        FROM alvo WHERE n.aparelho_id=alvo.id AND n.sinal_em IS NULL AND n.lido_em IS NULL
          AND n.tentar_apos<=now() AND n.tentativas<6 AND n.expira_em>now()
        RETURNING n.id,n.expira_em,alvo.endpoint,alvo.id AS aparelho
      ) SELECT aparelho,endpoint,array_agg(id) AS ids,
        GREATEST(1,LEAST(3600,floor(extract(epoch FROM max(expira_em)-now()))))::int AS ttl
        FROM lote GROUP BY aparelho,endpoint`,[ambiente])
      return rows[0]
    }
    async function sinalizar(lote){
      const url=destino(lote.endpoint)
      if(!url) return
      const resposta=await sinal(url,lote.ttl,"syngest-jogos")
      if(resposta.ok){
        await pool.query("UPDATE syngest_push.avisos_jogos SET sinal_em=now() WHERE id=ANY($1::bigint[])",[lote.ids])
      } else if([404,410].includes(resposta.status)){
        await pool.query("DELETE FROM syngest_push.aparelhos WHERE id=$1 AND ambiente=$2",[lote.aparelho,ambiente])
      } else console.warn("Provedor recusou o aviso do jogo",resposta.status)
    }

    let rodando=false,proximaLimpeza=0
    async function processar(){
      if(rodando) return
      rodando=true
      try {
        await craquePartida.apurar().catch(e=>console.error("Falha ao apurar craques",e.code))
        await rotinaCentral().catch(e=>console.error("Falha na rotina da central",e.code))
        if(!habilitado() || !await temFila(pool)) return
        if(Date.now()>=proximaLimpeza){
          await pool.query("DELETE FROM syngest_push.avisos_jogos WHERE expira_em<now()-interval '7 days'")
          proximaLimpeza=Date.now()+3600000
        }
        await lembrar()
        for(let i=0;i<100;i++){
          const lote=await retirar()
          if(!lote) break
          try { await sinalizar(lote) }
          catch(e){ console.warn("Nova tentativa de aviso de partida agendada",e.code || e.name) }
        }
      } catch(e){ console.error("Falha na fila de avisos de jogos",e.code) }
      finally { rodando=false }
    }

    // A Central usa a sessão normal. A notificação só pode responder ao aviso
    // entregue ao próprio aparelho e ainda associado ao mesmo jogador.
    app.put(rotaCentral+"/resposta",verificarToken,verificarAcessoTurma,(req,res)=>
      responderAviso(req,res,null))
    app.post("/notificacoes/partidas/resposta",(req,res)=>{
      res.set("Cache-Control","private, no-store")
      const url=destino(req.body?.endpoint)
      if(!habilitado() || !url) return res.status(403).json({erro:"Abra o jogo no aplicativo."})
      try {
        const escopo=jwt.verify(req.body.autorizacao,chaveResposta(),{algorithms:["HS256"],audience:publicoResposta})
        req.usuario=escopo
        return responderAviso(req,res,{id:escopo.aparelho,endpoint:url.href})
      } catch {
        return res.status(401).json({erro:"Entre no aplicativo para responder."})
      }
    })

    async function responderAviso(req,res,aparelho){
      const {aviso,jogo,turma,revisao,resposta}=req.body || {}
      const permitidos=["aviso","jogo","turma","revisao","resposta"]
      if(aparelho) permitidos.push("endpoint","autorizacao")
      if(!["CONFIRMADO","RECUSADO"].includes(resposta) || !idElencoValido(jogo) || !idElencoValido(turma) ||
         typeof aviso!=="string" || !/^[1-9]\d{0,18}$/.test(aviso) || BigInt(aviso)>9223372036854775807n ||
         typeof revisao!=="string" || !/^\d+:\d+:\d+:\d+$/.test(revisao) || revisao.length>80 ||
         Object.keys(req.body).some(k=>!permitidos.includes(k)))
        return res.status(400).json({erro:"Resposta de jogo inválida."})
      if(!aparelho && Number(req.params.turmaId)!==turma)
        return res.status(403).json({erro:"Confira a turma do aviso."})

      const parametros=[aviso,jogo,turma,req.usuario.id,req.usuario.vs ?? 0]
      const origem=aparelho ? `syngest_push.avisos_jogos n
        JOIN syngest_push.aparelhos d ON d.id=n.aparelho_id AND d.usuario_id=$4 AND d.ambiente=$6
          AND d.id=$7 AND d.endpoint=$8 AND d.jogos_ativos
        JOIN syngest_convites.vinculos_ativos u ON u.usuario_id=d.usuario_id AND u.turma_id=$3
          AND u.jogador_id=n.jogador_id AND n.lido_em IS NOT NULL AND n.tentativas>0 AND n.expira_em>clock_timestamp()` :
        `syngest_push.central n JOIN syngest_convites.vinculos_ativos u ON u.id=n.vinculo_id
          AND n.turma_id=u.turma_id AND n.usuario_id=u.usuario_id AND n.jogador_id=u.jogador_id
          AND n.criado_em>=now()-interval '30 days' AND u.id=$6`
      if(aparelho) parametros.push(ambiente,aparelho.id,aparelho.endpoint)
      else parametros.push(req.usuarioTurma.id)
      let db
      try {
        db=await pool.connect()
        await db.query("BEGIN")
        // Obter primeiro o bloqueio do jogo, na mesma ordem da tela Jogos.
        const partida=await bloquearInscricoes(db,jogo)
        exigirSumula(partida.turma_id===turma,"Confira a turma do jogo.",403)
        const {rows:[alvo]}=await db.query(`SELECT u.id,u.jogador_id,${revisaoAvisoSQL} AS revisao
          FROM ${origem}
          JOIN usuarios conta ON conta.id=u.usuario_id AND conta.versao_sessao=$5
          JOIN jogos j ON j.id=n.jogo_id AND j.turma_id=u.turma_id
          JOIN jogadores a ON a.id=u.jogador_id AND a.turma_id=j.turma_id AND a.status='ativo'
          JOIN presencas p ON p.jogador_id=a.id AND p.jogo_id=j.id
          WHERE n.id=$1 AND n.jogo_id=$2 AND u.turma_id=$3 AND u.usuario_id=$4
            AND u.perfil IN ('ADMIN','JOGADOR') AND ${aceitaRespostaSQL}
          FOR SHARE OF u,a,conta${aparelho?",d":""} FOR UPDATE OF p`,parametros)
        exigirSumula(alvo && alvo.revisao===revisao,"O aviso perdeu a validade ou o jogo já foi respondido. Confira em Jogos.",409)
        if(aparelho) exigirSumula(req.usuario.exp>Date.now()/1000,"Entre no aplicativo para responder.",401)
        const presenca=await registrarInscricao(db,partida,alvo.jogador_id,null,resposta)
        await db.query(`UPDATE syngest_push.central SET lido_em=now()
          WHERE vinculo_id=$1 AND usuario_id=$2 AND turma_id=$3 AND jogador_id=$4 AND jogo_id=$5
            AND tipo IN ('novo','lembrete','alteracao') AND lido_em IS NULL`,
          [alvo.id,req.usuario.id,turma,alvo.jogador_id,jogo])
        await db.query("COMMIT")
        res.json({ok:true,presenca:{resposta:presenca.resposta,posicao_fila:presenca.posicao_fila}})
      } catch(e) {
        if(db) await db.query("ROLLBACK").catch(()=>{})
        if(e.statusSumula) return res.status(e.statusSumula).json({erro:e.message})
        console.error("Falha ao responder ao aviso de jogo",e.code)
        res.status(503).json({erro:"Não foi possível confirmar a resposta. Confira o jogo antes de tentar novamente."})
      } finally { db?.release() }
    }

    app.post("/notificacoes/pendentes",async(req,res)=>{
      res.set("Cache-Control","private, no-store")
      const url=destino(req.body?.endpoint), assinatura=req.body?.assinatura
      if(!url || typeof assinatura!=="string" || !/^[\w-]{43}$/.test(assinatura)) return res.status(403).end()
      try {
        if(!await temFila(pool)) return res.status(404).end()
        const {rows:[d]}=await pool.query(`SELECT id,usuario_id,jogos_ativos,mensalidades_ativas FROM syngest_push.aparelhos
          WHERE ambiente=$1 AND endpoint=$2`,[ambiente,url.href])
        if(!d || !crypto.timingSafeEqual(Buffer.from(assinatura),Buffer.from(assinaturaTurmas(d.usuario_id))))
          return res.status(403).end()
        const hoje=horario(new Date())
        let turmas=[],partidas=[]
        if(hoje.aberto){
          const r=await pool.query(`UPDATE syngest_push.aparelhos d SET aniversario_lido=$2::date
            WHERE d.id=$1 AND d.aniversario_lido IS DISTINCT FROM $2::date
              AND (d.ultimo_envio=$2::date OR d.tentar_apos>now()) AND EXISTS (${turmasDoDia})
            RETURNING ARRAY(${turmasDoDia} ORDER BY t.nome,t.id) AS nomes`,[d.id,hoje.dia])
          turmas=r.rows[0]?.nomes || []
        }
        if(d.jogos_ativos && habilitado()){
          const r=await pool.query(`WITH atuais AS (
            SELECT n.id,n.tipo,j.id AS jogo,j.turma_id,t.nome AS turma,
              CASE WHEN ${aceitaRespostaSQL} THEN ${revisaoAvisoSQL} END AS revisao,
              to_char(j.data,'DD/MM') AS dia,to_char(j.hora,'HH24:MI') AS hora,j.local,
              CASE WHEN n.tipo='cancelamento' THEN j.motivo_cancelamento END AS motivo
            FROM syngest_push.avisos_jogos n ${destinoAtual}
            JOIN turmas t ON t.id=j.turma_id
            WHERE n.aparelho_id=$1 AND n.tentativas>0 AND ${valido}
          ) UPDATE syngest_push.avisos_jogos n SET lido_em=now() FROM atuais x
            WHERE n.id=x.id AND n.lido_em IS NULL RETURNING x.*`,[d.id])
          partidas=r.rows
        }
        const dados={turmas,partidas}
        if(d.mensalidades_ativas && req.body?.mensalidades===true)
          dados.mensalidades=await mensalidades.consumir(d.id).catch(e=>{
            console.error("Falha ao consultar lembretes",e.code)
            return []
          })
        res.json(dados)
      } catch(e){ console.error("Falha ao consultar avisos",e.code);res.status(503).end() }
    })
    return {registrar,processar}
  })()

  function iniciar() {
    executar()
    setInterval(executar,15*60*1000).unref()
    jogos.processar()
    setInterval(jogos.processar,30000).unref()
    mensalidades.processar()
    setInterval(mensalidades.processar,60000).unref()
  }
  return {iniciar,horario,jogos}
})()

// Permite uma verificação de disponibilidade sem expor atletas ou forçar envios.
app.get("/saude",(_req,res)=>res.status(200).json({ok:true}))

// ================= START =================
const PORT = process.env.PORT || 3000

app.listen(PORT, () => {
  console.log("Servidor rodando na porta", PORT)
  aniversariosPush.iniciar()
  agendaSemanal.iniciar()
})