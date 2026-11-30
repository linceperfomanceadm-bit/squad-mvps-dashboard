import { initializeApp } from 'firebase/app';
import {
  getFirestore, initializeFirestore, persistentLocalCache,
  persistentMultipleTabManager, memoryLocalCache,
} from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { getStorage } from 'firebase/storage';
import { getFunctions } from 'firebase/functions';

const firebaseConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY,
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID,
  storageBucket: process.env.REACT_APP_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.REACT_APP_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.REACT_APP_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);

// ─── Firestore com cache local ────────────────────────────────
// O projeto está no plano gratuito do Firebase, que tem limite diário
// de leituras. Cada hook assina a coleção inteira, então sem cache
// TODA recarga de página, troca de painel ou aba nova relia todos os
// clientes, tasks e solicitações do zero — foi isso que estourou a
// cota ("Quota exceeded") em out/2026.
// Com o cache em disco, o listener que volta em até 30 min retoma de
// onde parou e o Firebase cobra só o que mudou nesse meio tempo.
// O gerenciador multi-aba deixa várias abas dividirem o mesmo cache.
//
// Telas públicas e de aparelho compartilhado (TV, link de aprovação
// do cliente, portal) ficam só na memória: não faz sentido gravar
// dado da agência no disco de uma Smart TV ou do celular do cliente.
// Se o navegador não tiver IndexedDB, o SDK cai sozinho para memória.
const ROTA_PUBLICA = /^\/(tv|aprovar|portal)(\/|$)/;
function criarFirestore() {
  const publica = typeof window !== 'undefined' && ROTA_PUBLICA.test(window.location.pathname);
  try {
    return initializeFirestore(app, {
      localCache: publica
        ? memoryLocalCache()
        : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch (e) {
    // initializeFirestore só pode rodar uma vez por app; em qualquer
    // falha, segue com a instância padrão para o app nunca abrir em branco.
    return getFirestore(app);
  }
}
export const db = criarFirestore();
export const auth = getAuth(app);
export const storage = getStorage(app); // fotos dos produtos do portal
export const functions = getFunctions(app); // Cloud Functions (reset de senha)

// ─── Mensagem de erro do Firebase para a tela ─────────────────
// O SDK devolve mensagens em inglês e técnicas ("Quota exceeded.").
// Os casos que a equipe realmente vê ganham texto em português; o
// resto passa como veio, para não esconder erro desconhecido.
const ERROS_FIREBASE = {
  'resource-exhausted': 'O limite diário do banco de dados foi atingido. Avise o admin; o acesso volta sozinho de madrugada.',
  'permission-denied': 'Você não tem permissão para fazer isso.',
  unavailable: 'Sem conexão com o servidor. Confira a internet e tente de novo.',
  'deadline-exceeded': 'O servidor demorou para responder. Tente de novo.',
};
export const mensagemDeErro = (err) =>
  ERROS_FIREBASE[err?.code] || err?.message || 'Algo deu errado. Tente de novo.';

// ─── Auth: synthetic email domain ─────────────────────────────
// Firebase Auth autentica por email. O usuário continua digitando
// apenas o loginId; o app converte loginId -> email sintético com
// este domínio interno (nunca enviado a lugar nenhum).
export const AUTH_EMAIL_DOMAIN = 'squadmvps.interno';
export const loginIdToEmail = (loginId) =>
  `${String(loginId).trim().toLowerCase()}@${AUTH_EMAIL_DOMAIN}`;

// ─── Sectors ──────────────────────────────────────────────────
// FONTE ÚNICA da identidade de cada setor (cor do emblema, emoji,
// logo). Tanto a tela de login quanto os painéis leem daqui — então
// alterar uma cor aqui atualiza o app inteiro. As cores são extraídas
// do emblema de cada time.
// Para trocar a logo: coloque o PNG em /public/logos/ e ajuste `logo`.
export const SECTORS = {
  webdesign:   { id: 'webdesign',   label: 'WebDesign',     color: '#FD2534', c2: '#FF9A3D', on: '#ffffff', light: { color: '#D61C28', c2: '#D46A10' }, emoji: '🌐', logo: '/logos/webdesign.png' },
  design:      { id: 'design',      label: 'Design',        color: '#8F97A0', c2: '#C7D1DA', on: '#0d0d10', light: { color: '#59636E', c2: '#76838F' }, emoji: '🎨', logo: '/logos/design.png' },
  socialmedia: { id: 'socialmedia', label: 'Social Media',  color: '#E91E63', c2: '#B23DFF', on: '#ffffff', light: { color: '#CF1A57', c2: '#8A2BD9' }, emoji: '📱', logo: '/logos/socialmedia.png' },
  videomaker:  { id: 'videomaker',  label: 'VideoMaker',    color: '#3636D1', c2: '#7C5CFF', on: '#ffffff', light: { color: '#3232C4', c2: '#6247E3' }, emoji: '🎬', logo: '/logos/videomaker.png' },
  cs:          { id: 'cs',          label: 'CS',            color: '#3EFFFF', c2: '#4DA6FF', on: '#052226', light: { color: '#0A7588', c2: '#1E63C4' }, emoji: '🎧', logo: '/logos/cs.png' },
  trafego:     { id: 'trafego',     label: 'Tráfego Pago',  color: '#FFC107', c2: '#FF7A3D', on: '#1a1400', light: { color: '#9C6500', c2: '#C94A17' }, emoji: '📊', logo: '/logos/trafego.png' },
  // TikTok Shop (nov/2026): uma pessoa só cuida dessa frente, então o
  // setor existe para mostrar quem é o responsável no cliente — não tem
  // painel, rota nem cartão na tela inicial (`semPainel`), e não tem
  // líder: quem indica a pessoa é a CS, no cadastro (`indicadoPelaCs`).
  // Cores da marca TikTok (rosa → ciano); no claro, versões escurecidas.
  tiktokshop:  { id: 'tiktokshop',  label: 'TikTok Shop',   color: '#F50645', c2: '#02EEEA', on: '#ffffff', light: { color: '#C8043A', c2: '#0A8A87' }, emoji: '🛍️', logo: null, semPainel: true, indicadoPelaCs: true },
};

// Setores que recebem task. Setor sem painel fica de fora da criação e
// da atribuição de tasks: a pessoa não teria onde ver nem entregar.
export const SETORES_COM_PAINEL = Object.values(SECTORS).filter(s => !s.semPainel);
// Setores sem líder: a CS indica o responsável direto (cadastro, edição
// e quadro de responsáveis), em vez de cobrar um líder que não existe.
export const SETORES_INDICADOS_PELA_CS = Object.values(SECTORS).filter(s => s.indicadoPelaCs).map(s => s.id);

// Entrada do Admin (não é um "setor" comum, mas a tela de login usa).
export const ADMIN_CONFIG = { id: 'admin', label: 'Admin', color: '#EE3363', c2: '#FF7A3D', on: '#ffffff', light: { color: '#D4224F', c2: '#E0521F' }, emoji: '👑', logo: '/logos/admin.png' };

// ─── Identidade por tema ──────────────────────────────────────
// `color` é a cor do emblema; `c2` o fim do gradiente; `on` o texto
// que passa em contraste sobre elas. No light, ciano e amarelo não
// existem sobre branco (1,2:1 e 1,6:1), por isso cada setor tem uma
// versão escurecida — e ali o texto sobre a cor é sempre branco.
export function sectorTheme(sectorId, theme = 'dark') {
  const s = SECTORS[sectorId] || ADMIN_CONFIG;
  if (theme === 'light') return { c: s.light.color, c2: s.light.c2, on: '#ffffff', color: s.light.color };
  return { c: s.color, c2: s.c2, on: s.on, color: s.color };
}

// ─── Subpapéis (funções dentro do setor) ──────────────────────
// A CS era dividida em Comercial e Operacional. Hoje é um time só:
// toda CS faz o fluxo inteiro, do cadastro à entrada na base. A lista
// fica com uma função só para não quebrar quem ainda lê `csRole`
// (colaboradores antigos com 'comercial' caem no mesmo painel).
export const CS_ROLES = [
  { id: 'operacional', label: 'CS Operacional', desc: 'Cadastro, Kick Off, onboarding e saúde dos clientes' },
];

// ─── Ciclo de vida do cliente ─────────────────────────────────
// O cliente nasce no cadastro da CS e passa por quatro estágios antes
// de virar rotina. A CS conduz tudo; os líderes só indicam o time.
//
//   kickoff    → cadastrado. A CS agenda e realiza a call de Kick Off.
//   staffing   → Kick Off realizado, faltando responsável em algum
//                setor. Os líderes indicam o time e, EM PARALELO, a
//                CS já pode agendar a call de onboarding.
//   onboarding → quadro completo (com ou sem call agendada).
//   live       → call de onboarding realizada. Rotina normal. Só dá
//                para marcar a call como realizada com o quadro
//                completo.
//
// Até a call de onboarding ser AGENDADA o cliente grava
// `active: false` — é o que já o esconde de todos os filtros do app
// (`active !== false`) sem precisar mexer em dezenas de telas. Quem já
// foi indicado vê o cliente antes disso, pela regra de `naCarteira`.
//
// Cliente antigo, sem o campo `stage`, conta como 'live'.
// `curto` é o rótulo de selo (card da Carteira da CS), onde o nome
// longo tomaria o espaço do nome do cliente.
export const CLIENT_STAGES = {
  staffing:   { id: 'staffing',   label: 'Aguardando responsáveis', curto: 'Staffing',   color: '#f59e0b' },
  kickoff:    { id: 'kickoff',    label: 'Kick Off',                curto: 'Kick Off',   color: '#a78bfa' },
  onboarding: { id: 'onboarding', label: 'Onboarding',              curto: 'Onboarding', color: '#3EFFFF' },
  live:       { id: 'live',       label: 'Ativo',                   curto: 'Na base',    color: '#22c55e' },
};

/*
 * Estágio efetivo do cliente.
 *
 * Deriva em vez de confiar cegamente no campo, porque os clientes
 * cadastrados no fluxo antigo (uma call só) têm `stage: 'live'` com
 * `kickoff.pending: true`. Eles continuam funcionando: caem em
 * 'onboarding' e seguem o caminho normal até o fim, sem migração.
 */
export const stageOf = (c) => {
  if (!c) return 'live';
  if (c.stage === 'staffing')   return 'staffing';
  if (c.stage === 'kickoff')    return 'kickoff';
  if (c.stage === 'onboarding') return 'onboarding';
  if (c.kickoff?.pending)       return 'onboarding'; // legado do fluxo antigo
  return 'live';
};

export const isStaffing = (c) => stageOf(c) === 'staffing';

/*
 * Cliente que já aceita a PRIMEIRA indicação dos líderes.
 *
 * Desde nov/2026 os líderes indicam o time já no Kick Off, sem esperar
 * a call acontecer — antes a indicação só abria no staffing, e o
 * cliente ficava com setor "aguardando o líder" sem ninguém conseguir
 * agir. O estágio continua o mesmo: quem leva ao staffing é o Kick Off
 * realizado, e quem fecha o quadro é o staffing (ver useClients).
 */
export const aceitaIndicacao = (c) => {
  const st = stageOf(c);
  return st === 'kickoff' || st === 'staffing';
};

/*
 * Call de onboarding agendada e ainda não realizada.
 *
 * Com o staffing correndo em paralelo, a call pode ser marcada com o
 * cliente ainda em `staffing` — por isso não dá para olhar só o
 * estágio. Vale para os dois estágios pré-base.
 */
export const onboardingAgendado = (c) => {
  const st = stageOf(c);
  return (st === 'staffing' || st === 'onboarding') && !!c?.kickoff?.at && c.kickoff?.pending !== false;
};

/*
 * Cliente fora da base — pausado ou encerrado. O histórico fica.
 *
 * Tirar da base grava `active: false` (o que já tira o cliente de toda
 * visão geral, métrica, carteira e da TV, sem mexer em tela nenhuma) e
 * o bloco `inativo = { at, by, motivo, tipo }`, que é o que diferencia
 * quem saiu da base do cliente que só está correndo o fluxo de entrada
 * — os dois gravam `active: false`. Reativar apaga o bloco e volta
 * `active: true`. Só cliente já na base (`live`) sai; desistência no
 * meio do fluxo continua sendo exclusão.
 *
 * Duas situações (nov/2026 — antes era tudo "Inativo"):
 *   · Pausado   — o cliente parou e deve voltar. O contrato continua
 *                 aberto e não conta como churn.
 *   · Encerrado — saiu de vez. O contrato é encerrado junto e entra no
 *                 churn do mês da TV comercial.
 *
 * O campo continua se chamando `inativo` de propósito (mesma lógica do
 * `kickoff{}`): renomear exigiria migrar a base sem ganho. Docs de antes
 * da divisão não têm `tipo`; a situação sai do contrato — quem saiu com
 * o contrato encerrado é Encerrado, quem desmarcou "encerrar o contrato"
 * (o modal antigo dizia "desmarque se o cliente só pausou") é Pausado.
 *
 * `isInativo` segue valendo "fora da base" (pausado ou encerrado) e é o
 * que as carteiras, o Kanban e as entregas usam. Para saber qual dos
 * dois, use `situacaoFora`.
 */
export const isInativo = (c) => !!c?.inativo?.at;

export const CLIENTE_FORA = {
  pausado: {
    id: 'pausado', label: 'Pausado', plural: 'Pausados', desde: 'Pausado desde',
    cor: 'var(--amber)', fundo: 'var(--amber-dim)', borda: 'var(--amber-b)',
  },
  encerrado: {
    id: 'encerrado', label: 'Encerrado', plural: 'Encerrados', desde: 'Encerrado em',
    cor: 'var(--muted)', fundo: 'var(--bg3)', borda: 'var(--border)',
  },
};

export const situacaoFora = (c) => {
  if (!isInativo(c)) return null;
  const tipo = c.inativo.tipo;
  if (tipo === 'pausado' || tipo === 'encerrado') return tipo;
  return contractState(c).status === 'closed' ? 'encerrado' : 'pausado';
};
export const isPausado   = (c) => situacaoFora(c) === 'pausado';
export const isEncerrado = (c) => situacaoFora(c) === 'encerrado';

/*
 * Cliente que já pertence à carteira de alguém.
 *
 * `active: false` é o que esconde o cliente enquanto ele corre o
 * fluxo (kickoff → staffing → onboarding), e isso vale para as
 * visões gerais: métricas, TV, listas da agência. Mas para QUEM FOI
 * INDICADO pelo líder o cliente já é trabalho — a social media
 * precisa começar a pré-estratégia antes da call de onboarding, não
 * depois dela.
 *
 * Então a carteira pessoal de cada setor usa esta regra, e não
 * `active !== false`: o cliente aparece assim que a indicação
 * acontece. Quem não foi indicado continua sem ver nada, porque o
 * filtro de responsável vem junto.
 */
const EM_FLUXO = ['kickoff', 'staffing', 'onboarding'];
export const naCarteira = (c) => !isInativo(c) && (c?.active !== false || EM_FLUXO.includes(stageOf(c)));

// Dias sem indicação de responsável até o sistema cobrar os líderes.
// O alerta vai para o admin e para o líder do setor travado.
export const STAFFING_ALERT_DAYS = 2;

// ─── Contrato: prazo, aviso e renovação ───────────────────────
// A duração vem do cadastro da CS (`contrato.contractMonths`)
// e vira um relógio interno. O contador só começa quando o cliente
// entra em produção de verdade — ou seja, na call de onboarding
// realizada. Antes disso não há contrato correndo.
//
// O bloco `contract{}` só nasce quando alguém renova ou encerra. Até
// lá o estado é 100% derivado, que é o mesmo princípio do `stageOf`:
// nada de migrar a base para ligar a funcionalidade.
//
//   contract: {
//     addedMonths,                  // meses somados por renovações
//     status: 'active' | 'closed',
//     renewals: [{ months, by, at, until }],
//     closedAt, closedBy, closeReason,
//   }
export const CONTRACT_ALERT_DAYS = 30;

export const CONTRACT_STATUS = {
  active:  { id: 'active',  label: 'Em vigência',      color: '#22c55e' },
  ending:  { id: 'ending',  label: 'Vencendo',         color: '#f59e0b' },
  expired: { id: 'expired', label: 'Prazo vencido',    color: '#EE3363' },
  closed:  { id: 'closed',  label: 'Encerrado',        color: '#8b8b9a' },
  unknown: { id: 'unknown', label: 'Sem prazo',        color: '#8b8b9a' },
};

// Soma meses preservando o fim de mês: 31/jan + 1 mês = 28/fev, e não
// 03/mar como o Date faz sozinho.
export const addMonths = (date, months) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const dia = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + Number(months || 0));
  const ultimoDia = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(dia, ultimoDia));
  return d;
};

// `createdAt` é Timestamp do Firestore nos docs novos e string nos
// antigos — normaliza os dois.
const toDate = (v) => {
  if (!v) return null;
  if (typeof v?.toDate === 'function') return v.toDate();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/*
 * Estado do contrato de um cliente.
 *
 * Retorna sempre o mesmo formato, inclusive quando não há prazo
 * definido (`status: 'unknown'`), para a tela não precisar checar
 * nulo em cada campo.
 */
export const contractState = (c) => {
  const vazio = {
    status: 'unknown', months: null, baseMonths: null, addedMonths: 0,
    startAt: null, endAt: null, daysLeft: null, renewals: [],
    closedAt: null, closedBy: null, closeReason: '',
  };
  if (!c) return vazio;

  const contract = c.contract || {};
  const renewals = Array.isArray(contract.renewals) ? contract.renewals : [];
  const addedMonths = Number(contract.addedMonths || 0);

  const baseMonths = Number(
    contract.baseMonths
    ?? c.contrato?.contractMonths
    ?? c.contractMonths
    ?? 0
  );

  // O relógio começa na call de onboarding realizada. Cliente do fluxo
  // antigo cai no kickoff confirmado; em último caso, na criação.
  const startAt = toDate(
    contract.startAt
    || c.kickoff?.confirmedAt
    || c.kickoffCall?.confirmedAt
    || c.createdAt
  );

  if (contract.status === 'closed') {
    return {
      ...vazio,
      status: 'closed', months: baseMonths + addedMonths, baseMonths, addedMonths,
      startAt: startAt ? startAt.toISOString() : null,
      renewals,
      closedAt: contract.closedAt || null,
      closedBy: contract.closedBy || null,
      closeReason: contract.closeReason || '',
    };
  }

  if (!baseMonths || !startAt) return { ...vazio, baseMonths, addedMonths, renewals };

  const endAt = addMonths(startAt, baseMonths + addedMonths);
  if (!endAt) return { ...vazio, baseMonths, addedMonths, renewals };

  const daysLeft = Math.ceil((endAt.getTime() - Date.now()) / 86400000);
  const status = daysLeft < 0 ? 'expired' : (daysLeft <= CONTRACT_ALERT_DAYS ? 'ending' : 'active');

  return {
    status,
    months: baseMonths + addedMonths,
    baseMonths,
    addedMonths,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    daysLeft,
    renewals,
    closedAt: null, closedBy: null, closeReason: '',
  };
};

// Precisa da atenção da CS: vencendo ou já vencido, e ainda aberto.
export const contractNeedsAttention = (c) => {
  const st = contractState(c);
  return st.status === 'ending' || st.status === 'expired';
};


// ─── Serviço contratado → setor responsável ───────────────────
// Usado só para SUGERIR os setores no cadastro do cliente. A CS
// confirma na mão, porque nem todo serviço mapeia para um setor
// (SEO, Consultoria e Outro não têm dono fixo).
export const SERVICE_SECTOR_MAP = {
  gestao_trafego: 'trafego',
  social_media:   'socialmedia',
  webdesign:      'webdesign',
  video:          'videomaker',
  design:         'design',
  // Desde nov/2026 o TikTok Shop tem setor próprio: o cliente só de
  // TikTok não precisa mais de Tráfego, Social ou Web marcados.
  tiktok_shop:    'tiktokshop',
};

// ─── Pasta do cliente no Drive ────────────────────────────────
// A CS cola o link da pasta no cadastro (`contrato.driveUrl`). Link
// colado sem protocolo ("drive.google.com/...") viraria um caminho
// relativo do app ao clicar — por isso sempre passa por aqui.
export const normalizaLink = (v) => {
  const t = String(v || '').trim();
  if (!t) return '';
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
};
// Aceita qualquer endereço com domínio e sem espaço.
export const linkValido = (v) => {
  const t = String(v || '').trim();
  return !t || /^(https?:\/\/)?[^\s/]+\.[^\s/]+(\/\S*)?$/i.test(t);
};
export const driveDoCliente = (c) => normalizaLink(c?.contrato?.driveUrl || c?.driveUrl || '');

// ─── Briefing do cliente (cadastro) ───────────────────────────
// O briefing é o que o time operacional lê para entender o negócio do
// cliente antes de produzir. Só "não pode ficar vazio" não bastava: a
// CS digitava um ponto, "teste" ou "ver contrato" e passava. Por isso a
// trava mede conteúdo de verdade — palavras, palavras diferentes (para
// não valer repetir a mesma coisa) e nada de "aaaaaa" ou "......".
// Os títulos do roteiro não contam como texto escrito.
export const BRIEFING_MIN_PALAVRAS = 40;
export const BRIEFING_MIN_DISTINTAS = 20;
export const BRIEFING_ROTEIRO = [
  'O que o cliente faz e o que vende',
  'Público-alvo',
  'Diferenciais',
  'Concorrentes',
  'Referências',
  'Tom de voz',
  'Objetivos e expectativas com a Lince',
];

// Formas de pagamento do cadastro de cliente (CS).
export const PAYMENT_METHODS = [
  'PIX', 'Boleto', 'Cartão de Crédito', 'Cartão de Débito', 'Transferência', 'Outro',
];

// ─── WebDesign service config ─────────────────────────────────
export const WD_SERVICE_CONFIG = {
  ecommerce: {
    label: 'E-commerce', days: 30,
    checklist: ['Criar Loja','Logo','Banner','Páginas','Checkout','Gateway de Pagamento','Produtos','Frete','Card','Domínio'],
    hasNotes: true,
  },
  landing_page: {
    label: 'Landing Page', days: 15,
    checklist: ['MVP','Domínio','Publicação'],
    hasNotes: false,
  },
  lp_catalogo: {
    label: 'LP Catálogo', days: 20,
    checklist: ['MVP','Domínio','Produtos','Publicação'],
    hasNotes: false,
  },
  id_visual: {
    label: 'ID Visual', days: 20,
    checklist: ['Envio de Namings','Aprovação Paleta de Cor e Tipografia','Apresentação da ID Visual','Entrega do Manual de Marca'],
    hasNotes: false,
  },
};

// Serviços de SITE oferecidos no cadastro novo. ID Visual saiu daqui:
// virou um bloco próprio (`idv`) que vive no painel do Design, não no
// do WebDesign. WD_SERVICE_CONFIG continua completo por causa dos
// clientes antigos, que seguem funcionando como sempre.
export const WD_WEB_SERVICES = ['ecommerce', 'landing_page', 'lp_catalogo'];

// Prazo do onboarding do Web, em dias corridos, contado da call de
// onboarding agendada pela CS (ver wdOnboardingStart em lib/wdJobs).
export const WD_ONBOARDING_DIAS = 7;

// Relógio do Web zerado (nov/2026). Até aqui o temporizador era só um
// lembrete; com a pontuação ele passou a valer ponto, então toda
// contagem anterior foi descartada: nenhum prazo de Web começa antes
// desta data, e nenhum ponto conta antes dela. É uma data, e não uma
// migração na base, para não gravar em centenas de clientes de uma vez
// e poder ser conferida/revertida sem mexer em dado.
export const WD_PRAZO_ZERADO_EM = '2026-11-23T00:00:00-03:00';

// Pontuação do time de Web (decisão nov/2026). Cada item do checklist
// marcado vale ponto para quem marcou; o projeto concluído vale para
// cada responsável dele, conforme terminou dentro ou fora do prazo de
// produção (descontadas as pausas aprovadas pelo líder).
export const WD_PONTOS = { check: 1, noPrazo: 5, foraDoPrazo: 2 };

// ─── ID Visual (bloco `idv` do cliente) ───────────────────────
// Mesmas fases do WebDesign (onboarding → produção → finalizado),
// mas com dono próprio: só o designer responsável enxerga.
export const ID_VISUAL_CONFIG = {
  label: 'ID Visual',
  days: 20,
  onboardingDays: 7,
  checklist: [
    'Envio de Namings',
    'Aprovação Paleta de Cor e Tipografia',
    'Apresentação da ID Visual',
    'Entrega do Manual de Marca',
  ],
};

// ─── Reporte da CS (coleção `requests`) ───────────────────────
// Solicitação pontual que a CS abre para um colaborador específico.
// Não é task de produção e por isso não encosta no Kanban.
//   open     → aberta, aguardando o colaborador
//   answered → colaborador respondeu (com ou sem \"resolvido\")
//   closed   → CS encerrou; some da lista do colaborador
export const REQUEST_STATUS = {
  open:     { id: 'open',     label: 'Aguardando',  color: '#f59e0b' },
  answered: { id: 'answered', label: 'Respondida',  color: '#38bdf8' },
  closed:   { id: 'closed',   label: 'Encerrada',   color: '#22c55e' },
};

// Setores de produção que recebem Reporte da CS.
export const REQUEST_SECTORS = ['socialmedia', 'webdesign', 'design', 'videomaker', 'trafego'];

// SLA de resposta por urgência, em HORAS ÚTEIS (seg-sex, 09h-18h48).
// Serve para ordenar a fila e marcar o que está estourando — não
// bloqueia nada, só dá à CS um critério objetivo para cobrar.
export const REQUEST_SLA_HOURS = {
  urgent: 4,
  high:   24,
  medium: 48,
  low:    72,
};

// ─── Social Media Kanban columns ─────────────────────────────
export const SM_COLUMNS = [
  { id: 'production', label: 'Em Produção',      color: '#EE3363' },
  { id: 'client',     label: 'Com o Cliente',     color: '#f59e0b' },
  { id: 'scheduled',  label: 'Agendado / Pronto', color: '#a78bfa' },
  { id: 'published',  label: 'Publicado',         color: '#22c55e' },
];

// ─── Task Kanban columns ──────────────────────────────────────
export const TASK_COLUMNS = [
  { id: 'todo',     label: 'Não Iniciada', color: '#52526e' },
  { id: 'doing',    label: 'Em Produção',  color: '#38bdf8' },
  { id: 'approval', label: 'Em Aprovação', color: '#f59e0b' },
  { id: 'done',     label: 'Concluída',    color: '#22c55e' },
];

// Concluídas que o ADMIN acompanha ao vivo: no mínimo estas semanas
// para trás (e sempre desde o início do mês passado). Os painéis de
// setor ouvem só o mês corrente. O histórico mais antigo só carrega no
// admin, sob demanda. Ver useTasks.js.
export const TASKS_RECENTES_SEMANAS = 8;

// ─── Task priority — "low" changed to cyan for better visibility ──
export const TASK_PRIORITIES = [
  { id: 'low',    label: 'Baixa',   color: '#67e8f9' }, // was #52526e (too close to bg)
  { id: 'medium', label: 'Média',   color: '#38bdf8' },
  { id: 'high',   label: 'Alta',    color: '#f59e0b' },
  { id: 'urgent', label: 'Urgente', color: '#EE3363' },
];

// ─── Design/Video approval ────────────────────────────────────
export const APPROVAL_STATUS = [
  { id: 'first',  label: 'De Primeira',    color: '#22c55e' },
  { id: 'simple', label: 'Ajuste Simples', color: '#f59e0b' },
  { id: 'redo',   label: 'Refação',        color: '#EE3363' },
];

export const REQUESTING_SECTORS = ['Social Media','WebDesign','Tráfego Pago','Outro'];

export const RECURRENCE_SERVICES = [
  'Gestão de Tráfego','Social Media','SEO','Manutenção de Site',
  'E-mail Marketing','Consultoria Mensal','Suporte Técnico','Outro',
];

export const SLA_DAYS = 3;

// Serviços que podem ser contratados (cadastro de cliente do CS).
// Cada serviço marcado exige uma descrição >= 350 chars do que foi vendido.
export const SALE_SERVICES = [
  { id: 'gestao_trafego', label: 'Gestão de Tráfego' },
  { id: 'social_media',   label: 'Social Media' },
  { id: 'webdesign',      label: 'Site / WebDesign' },
  { id: 'video',          label: 'Vídeo / Audiovisual' },
  { id: 'design',         label: 'Design / Criativos' },
  { id: 'tiktok_shop',    label: 'TikTok Shop' },
  { id: 'seo',            label: 'SEO' },
  { id: 'consultoria',    label: 'Consultoria' },
  { id: 'outro',          label: 'Outro' },
];

// ─── TikTok Shop ──────────────────────────────────────────────
// O que foi vendido é um serviço contratado como os outros
// (contrato.servicos); quem cuida é o setor `tiktokshop` (ver SECTORS). Assim a CS marca no cadastro, corrige pela
// edição (marcar em cliente antigo ou desmarcar cadastro errado) e o
// app inteiro lê do mesmo lugar. `services` é o espelho legado no topo
// do doc; cliente antigo pode ter só ele, e em formato não-array.
export const TIKTOK_SHOP = 'tiktok_shop';
export const temTiktokShop = (c) => {
  const lista = c?.contrato?.servicos || c?.services;
  return (Array.isArray(lista) ? lista : lista ? [lista] : []).some(sv => sv?.id === TIKTOK_SHOP);
};
// Cores da marca TikTok, só nos clientes com TikTok Shop (contorno de
// card e modal, via `bordaTiktok` no kit). Exceção pedida pela agência
// à regra de superfície neutra: aqui a cor É a informação — "este
// cliente é de TikTok Shop".
export const TIKTOK_SHOP_CORES = { ciano: '#02EEEA', rosa: '#F50645' };

// ─── Entregas do contrato (escopo mensal) ─────────────────────
// O contrato diz o que o cliente recebe todo mês (ex.: 16 artes de
// feed + 8 artes para tráfego). A CS cadastra esse escopo no cliente;
// quem produz vai marcando o que entregou; admin e CS acompanham.
//
// Regras da agência:
//   · o mês vira no dia 1 para todos os clientes;
//   · o que faltou NÃO acumula para o mês seguinte, mas cada mês fica
//     no histórico do cliente (consulta contratual e avaliação do time);
//   · mudança de escopo vale a partir do próximo dia 1 — o mês em
//     andamento e o histórico não mudam;
//   · no primeiro mês (cliente que entrou no meio do mês) a CS pode
//     ajustar as quantidades só daquele mês.
//
// Sugestões de entregável por setor. São só atalhos do formulário:
// a CS pode digitar qualquer outro nome.
export const ENTREGAVEIS = {
  socialmedia: ['Artes de feed', 'Artes para tráfego pago', 'Stories', 'Reels', 'Carrosséis'],
  design:      ['Peças gráficas', 'Criativos para anúncio', 'Materiais impressos'],
  videomaker:  ['Vídeos editados', 'Reels', 'Captações'],
  trafego:     ['Relatórios de desempenho', 'Reuniões de resultado', 'Campanhas novas'],
};

// Setores que podem ter entregas recorrentes no escopo. WebDesign
// saiu (decisão de set/2026): tudo o que o Web faz é serviço único.
export const ENTREGA_SECTORS = ['socialmedia', 'design', 'videomaker', 'trafego'];

// ─── Entregas únicas: site e ID Visual ────────────────────────
// Landing Page, LP Catálogo, E-commerce (WD_SERVICE_CONFIG) e ID
// Visual são SEMPRE serviço único, com ou sem manutenção depois. A
// entrega é a FINALIZAÇÃO do serviço no painel de Web ou de Design
// (`finishedAt`, gravado ao ir para Finalizado ou Recorrência) e conta
// no mês em que aconteceu. Ninguém marca nada à mão.
//
// Escopos antigos cadastraram esses serviços como "1 por mês". Em vez
// de migrar, `ehEntregaUnica` (lib/entregas.js) tira esses itens das
// contas mensais: qualquer item de um setor de SETORES_ENTREGA_UNICA e
// qualquer item cujo nome traga um de TERMOS_ENTREGA_UNICA. Os termos
// são só os inequívocos — "e-commerce" ou "landing page" aparecem em
// entregas legítimas de outros setores (campanha de e-commerce, arte
// para LP) e por isso não entram.
export const SETORES_ENTREGA_UNICA = ['webdesign'];
export const TERMOS_ENTREGA_UNICA = ['id visual', 'identidade visual'];

// Checklist mensal do Social Media, no card do cliente no Mural.
// Marcos do mês que não são peça contável (por isso não entram no
// escopo de entregas): quem marca é a social media, vira no dia 1
// junto com as entregas e cada mês fica guardado no cliente, em
// `smMensal['AAAA-MM'][id] = { by, at }`. Vale o que foi feito
// DENTRO do mês — o relatório de setembro feito em 2 de outubro conta
// em outubro.
export const SM_MARCOS_MENSAIS = [
  { id: 'planejamento', label: 'Planejamento mensal aprovado' },
  { id: 'relatorio',    label: 'Relatório mensal criado' },
];

// Pendências de cadastro. Clientes antigos nasceram antes de vários
// campos existirem; o selo de "cadastro incompleto" aponta o que falta
// para a CS completar sem precisar de migração.
// Arquivo do contrato e briefing são opcionais e não entram aqui.
export const CADASTRO_PENDENCIAS = {
  prazo:    { id: 'prazo',    label: 'Tempo de contrato' },
  servicos: { id: 'servicos', label: 'Serviços contratados' },
  escopo:   { id: 'escopo',   label: 'Escopo de entregas' },
};

// Saúde manual sem revisão há mais que isso vira "desatualizada" no
// painel do líder da CS.
export const HEALTH_STALE_DAYS = 30;

// Cliente há mais que isso entre o cadastro e a entrada na base aparece
// como "fluxo parado" no painel do líder da CS.
export const FLUXO_PARADO_DIAS = 10;

// ─── Planejamento de conteúdo e calendário ────────────────────
// Coleção `planejamentos`: um documento por cliente e mês, montado
// pela social media e aprovado pelo cliente num link sem login
// (`/aprovar/:token`). O id do documento É o token do link — é o que
// deixa o acesso anônimo ler só aquele planejamento (regra `get`, sem
// `list`). Regras puras em `src/lib/planejamento.js`.
//
// O status do post é DERIVADO (`statusDoPost`), nunca gravado:
//   rodada 0 → rascunho; enviado e sem resposta daquela rodada → cliente;
//   resposta da rodada → aprovado/ajuste; aprovado + `etapa` manual →
//   producao/publicado. Atraso é data passada sem publicação.
// A aprovação do cliente muda só esse status do calendário. Entregas do
// Mês e o checklist do Mural continuam marcados à mão (decisão out/2026).
export const POST_FORMATOS = {
  feed:  { id: 'feed',  label: 'Post',      tag: 'FEED',  maxMidias: 1,  aceita: 'image/*',         dica: 'Uma imagem, de preferência 1080 × 1350' },
  car:   { id: 'car',   label: 'Carrossel', tag: 'CARR',  maxMidias: 10, aceita: 'image/*',         dica: 'Até 10 imagens, na ordem das lâminas' },
  reel:  { id: 'reel',  label: 'Reel',      tag: 'REEL',  maxMidias: 1,  aceita: 'image/*,video/*', dica: 'O vídeo ou a capa do reel' },
  story: { id: 'story', label: 'Story',     tag: 'STORY', maxMidias: 1,  aceita: 'image/*,video/*', dica: 'Imagem ou vídeo vertical, 1080 × 1920' },
};
export const POST_STATUS = {
  rascunho:  { id: 'rascunho',  label: 'Rascunho',      cor: 'var(--dim)',    oco: true },
  cliente:   { id: 'cliente',   label: 'Com o cliente', cor: 'var(--amber)' },
  ajuste:    { id: 'ajuste',    label: 'Ajuste pedido', cor: 'var(--purple)' },
  aprovado:  { id: 'aprovado',  label: 'Aprovado',      cor: 'var(--green)',  oco: true },
  producao:  { id: 'producao',  label: 'Em produção',   cor: 'var(--blue)' },
  publicado: { id: 'publicado', label: 'Publicado',     cor: 'var(--green)' },
  atrasado:  { id: 'atrasado',  label: 'Atrasado',      cor: 'var(--red)' },
};
// Ordem da linha do tempo no detalhe do post (ajuste ocupa o lugar de "cliente").
export const POST_ETAPAS_ORDEM = ['rascunho', 'cliente', 'aprovado', 'producao', 'publicado'];
// Como o reel aparece para o Videomaker. Prazo de entrega do vídeo:
// VIDEO_PRAZO_DIAS_UTEIS antes da publicação.
export const VIDEO_STATUS = {
  aguarda:  { id: 'aguarda',  label: 'Aguardando o cliente aprovar', cor: 'var(--dim)', oco: true },
  produzir: { id: 'produzir', label: 'Aprovado · a produzir',        cor: 'var(--blue)' },
  perto:    { id: 'perto',    label: 'Entregar até amanhã',          cor: 'var(--amber)' },
  atrasado: { id: 'atrasado', label: 'Vídeo atrasado',               cor: 'var(--red)' },
  entregue: { id: 'entregue', label: 'Vídeo entregue',               cor: 'var(--green)' },
};
export const VIDEO_PRAZO_DIAS_UTEIS = 2;
// Agenda manual do Videomaker (coleção `vm_marcacoes`). Captação com
// cliente aparece para a social media no reel daquele cliente.
export const MARCACAO_TIPOS = {
  cap: { id: 'cap', label: 'Captação',    tag: 'CAPT' },
  tre: { id: 'tre', label: 'Treinamento', tag: 'TREI' },
  reu: { id: 'reu', label: 'Reunião',     tag: 'REUN' },
  out: { id: 'out', label: 'Outro',       tag: 'OUTRO' },
};
// Endereço público do link de aprovação (o domínio é o do app).
export const APROVACAO_PATH = '/aprovar/';
// Limite de upload de arte por arquivo.
export const MIDIA_MAX_MB = 200;

// ─── Comercial (Hunters) ──────────────────────────────────────
// Dados da TV da sala comercial. Tudo é lançado à mão pelo líder do
// comercial (o CRM é externo). Ficam em `app_config` porque é a única
// coleção que a TV anônima já tem permissão de ler:
//   app_config/comercial            → controles da TV + time (Closers/SDRs)
//   app_config/comercial_AAAA-MM    → meta e lançamentos de cada mês
//   app_config/comercial_fotos      → foto de cada pessoa do time (pódio)
// `patas`: a pata da Lince que marca 1º, 2º e 3º no pódio da TV
// (ouro, prata e bronze), no lugar do troféu.
export const COMERCIAL_TEAM = {
  id: 'comercial',
  label: 'Hunters',
  logo: '/logos/hunters.png',
  patas: { 1: '/comercial/pata-1.png', 2: '/comercial/pata-2.png', 3: '/comercial/pata-3.png' },
};

// Pontuação dos SDRs (regra do comercial): cada reunião que o SDR agendou
// e que foi realizada vale 1 ponto; cada assistência — call agendada por
// ele que virou venda — vale 5. O ranking dos SDRs é por pontos.
export const SDR_PONTOS = { realizada: 1, assistencia: 5 };

// ─── Portal de Coleta de Produtos (clientes externos) ─────────
// Plataformas de e-commerce que o cliente pode ter. "Outro" abre
// campo de texto livre na criação do acesso.
export const ECOMMERCE_PLATFORMS = [
  { id: 'shopify',   label: 'Shopify',   color: '#95BF47' },
  { id: 'tray',      label: 'Tray',      color: '#00A8E0' },
  { id: 'nuvemshop', label: 'Nuvemshop', color: '#2C6EF2' },
  { id: 'outro',     label: 'Outro',     color: '#8F97A0' },
];

// Categorias sugeridas para produtos (livre — o cliente pode digitar).
export const PRODUCT_CATEGORIES = [
  'Roupas', 'Calçados', 'Acessórios', 'Beleza', 'Casa', 'Eletrônicos',
  'Alimentos', 'Pet', 'Infantil', 'Esporte', 'Outro',
];

// Status da coleta de um cliente do portal.
export const PORTAL_STATUS = {
  collecting: { label: 'Coletando',  color: '#f59e0b' },
  complete:   { label: 'Completo',   color: '#22c55e' },
  paused:     { label: 'Pausado',    color: '#8F97A0' },
};
