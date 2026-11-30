import { useState, useEffect } from 'react';
import { collection, onSnapshot, doc, serverTimestamp, query, orderBy, where, getDocs, arrayUnion, arrayRemove, deleteField } from 'firebase/firestore';
// Gravações passam pela trava contra loop (lib/gravacoes.js).
import { addDoc, updateDoc, deleteDoc, writeBatch, runTransaction } from '../lib/gravacoes';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { db, mensagemDeErro, storage, WD_SERVICE_CONFIG, WD_WEB_SERVICES, ID_VISUAL_CONFIG, contractState, stageOf, normalizaLink, situacaoFora, CLIENTE_FORA, SETORES_INDICADOS_PELA_CS } from '../lib/firebase';
import { wdJobsOf, WD_ACTIVE_STATUSES, wdConclusao } from '../lib/wdJobs';
import { versoesDoEscopo, inicioNovaVersao, novoIdItem, aplicarCorrecoesNoMes, mesChave } from '../lib/entregas';
import { linhaEndereco } from '../lib/cadastro';
import { planoSemNomes } from '../lib/responsaveis';

// Responsável pode estar salvo como string (docs antigos) ou array.
const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);

// Estágios em que o cliente ainda não entrou na base (Kick Off,
// staffing e onboarding). É nesse intervalo que o cadastro pode ser
// corrigido por inteiro — setores, site, ID Visual e CS.
const EM_FLUXO = ['kickoff', 'staffing', 'onboarding'];

// O que muda no documento quando o último setor recebe responsável.
// Como a call de onboarding pode ter sido agendada enquanto os
// líderes indicavam, o bloco `kickoff` só nasce se ainda não houver
// agendamento — senão a data marcada seria apagada e o cliente
// sumiria do time. Usado pela indicação do líder e pela correção de
// cadastro em fluxo (tirar um setor também pode fechar o quadro).
const fechamentoDoQuadro = (client, agora) => {
  const patch = { stage: 'onboarding', 'staffing.completedAt': agora };
  if (!client?.kickoff?.at) {
    patch.active = false;
    patch.kickoff = {
      pending: true, at: null, meetLink: '',
      scheduledBy: null, scheduledAt: null,
      confirmedAt: null, confirmedBy: null,
    };
  }
  return patch;
};

export function useClients() {
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const q = query(collection(db, 'clients'), orderBy('createdAt', 'desc'));
    return onSnapshot(q, snap => {
      setClients(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoading(false);
    }, err => {
      // Falha do listener (cota estourada, sem permissão) não pode
      // deixar a tela presa no carregamento.
      console.error('[useClients] listener de clientes falhou:', err);
      setLoading(false);
    });
  }, []);

  // Add client — a CS cadastra o cliente novo (estágio `kickoff`) ou
  // o admin cadastra direto. Campos extras (bloco
  // `contrato`, `kickoff`, etc.) são preservados: só `name`,
  // `responsibles` e os blocos de setor têm tratamento especial.
  //
  // Fora de `live` o cliente grava `active: false` de propósito: é o
  // que já o esconde de todos os filtros do app (`active !== false`)
  // sem precisar mexer em dezenas de telas. Ele volta a `true` no
  // agendamento da call de onboarding.
  const addClient = async (data) => {
    try {
      const { name, responsibles, wdService, idVisualResponsible, stage, ...extra } = data || {};
      const emFluxo = stage === 'kickoff' || stage === 'staffing' || stage === 'onboarding';
      // Cadastro da CS: a call de Kick Off já nasce aberta,
      // sem depender de responsáveis — eles vêm depois dela.
      const kickoffCall = stage === 'kickoff'
        ? { pending: true, at: null, meetLink: '', scheduledBy: null, scheduledAt: null, confirmedAt: null, confirmedBy: null }
        : undefined;
      const newClient = {
        ...extra,
        name,
        stage: stage || 'live',
        // Responsible per sector (optional)
        responsibles: responsibles || {},
        // ID Visual — bloco próprio, dono próprio. Só o designer
        // responsável enxerga; o time de web não vê nada disso.
        idv: idVisualResponsible ? {
          responsible: idVisualResponsible,
          status: 'onboarding',
          onboardingStartedAt: new Date().toISOString(),
          productionStartedAt: null,
          checklist: [],
          notes: '',
        } : null,
        // WebDesign data
        wd: {
          service: wdService || null,
          status: wdService ? 'onboarding' : null,
          onboardingStartedAt: wdService ? new Date().toISOString() : null,
          productionStartedAt: null,
          checklist: [],
          notes: '',
          recurrenceService: '',
        },
        // Social Media data
        sm: { posts: [] },
        // Design data
        design: { deliveries: [] },
        // VideoMaker data
        video: { deliveries: [] },
        // Brandbook (shared Design + Video)
        brandbook: { colors: [], typography: '', driveLink: '' },
        ...(kickoffCall ? { kickoffCall } : {}),
        createdAt: serverTimestamp(),
        active: !emFluxo,
      };
      const ref = await addDoc(collection(db, 'clients'), newClient);
      return { success: true, id: ref.id };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const updateClient = async (id, data) => {
    try { await updateDoc(doc(db, 'clients', id), data); return { success: true }; }
    catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const deleteClient = async (id) => {
    try { await deleteDoc(doc(db, 'clients', id)); return { success: true }; }
    catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ─── Brand Hub: materiais (upload de arquivo OU link de vídeo) ───
  // Cada material: { id, type, name, url, path, fileType, addedBy,
  //   addedBySector, addedAt }. Registro de autoria para rastreio.
  const ALLOWED_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon', 'application/pdf'];

  // Toda ação no Brand Hub vira uma linha de histórico. É o que permite
  // saber depois quem subiu ou apagou cada arquivo — o Brand Hub é
  // compartilhado entre Design, Vídeo, Social Media e admin.
  const logBrand = (clientId, entry) => updateDoc(doc(db, 'clients', clientId), {
    'brandbook.log': arrayUnion({
      id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      at: new Date().toISOString(),
      ...entry,
    }),
  });

  // Aceita um arquivo (`file`) ou vários (`files`) de uma vez. Cada
  // arquivo vira um material com o próprio nome de origem.
  const addBrandMaterial = async (clientId, { type, name, file, files, videoUrl }, addedBy, addedBySector) => {
    try {
      const by = addedBy || 'Desconhecido';
      const sector = addedBySector || '';
      const stamp = () => `mat_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

      if (type === 'video') {
        if (!videoUrl?.trim()) return { success: false, error: 'Informe o link do vídeo.' };
        const material = {
          id: stamp(), type: 'video',
          name: name?.trim() || 'Vídeo',
          url: videoUrl.trim(), path: null, fileType: 'video',
          addedBy: by, addedBySector: sector, addedAt: new Date().toISOString(),
        };
        await updateDoc(doc(db, 'clients', clientId), { 'brandbook.materials': arrayUnion(material) });
        await logBrand(clientId, { action: 'add', name: material.name, by, sector });
        return { success: true };
      }

      const lista = (files && files.length) ? Array.from(files) : (file ? [file] : []);
      if (lista.length === 0) return { success: false, error: 'Selecione ao menos um arquivo.' };

      const invalido = lista.find(f => !ALLOWED_FILE_TYPES.includes(f.type));
      if (invalido) {
        return { success: false, error: `"${invalido.name}": formato não suportado. Use JPG, PNG, WEBP, ICO ou PDF.` };
      }
      const grande = lista.find(f => f.size > 25 * 1024 * 1024);
      if (grande) return { success: false, error: `"${grande.name}" passa de 25MB.` };

      for (const f of lista) {
        const id = stamp();
        const clean = f.name.replace(/[^a-zA-Z0-9.]/g, '_');
        const path = `brand-hub/${clientId}/${id}_${clean}`;
        const storageRef = ref(storage, path);
        await uploadBytes(storageRef, f);
        const material = {
          id, type: 'file',
          name: f.name,
          url: await getDownloadURL(storageRef),
          path, fileType: f.type,
          addedBy: by, addedBySector: sector, addedAt: new Date().toISOString(),
        };
        await updateDoc(doc(db, 'clients', clientId), { 'brandbook.materials': arrayUnion(material) });
        await logBrand(clientId, { action: 'add', name: material.name, by, sector });
      }
      return { success: true, count: lista.length };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Remove material. Permissão (criador/admin) é checada na UI; aqui
  // só executa. Apaga o arquivo do Storage se houver.
  const removeBrandMaterial = async (clientId, material, byName, bySector) => {
    try {
      if (material.path) { try { await deleteObject(ref(storage, material.path)); } catch {} }
      await updateDoc(doc(db, 'clients', clientId), {
        'brandbook.materials': arrayRemove(material),
      });
      await logBrand(clientId, {
        action: 'remove',
        name: material.name || 'material',
        by: byName || 'Desconhecido',
        sector: bySector || '',
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── WebDesign actions ──────────────────────────────────────
  // Todas recebem `jobId` por último (opcional). 'main' (padrão) é o
  // bloco `wd`; qualquer outro id é um item de `wdJobs[]`. Chamadas
  // antigas sem jobId continuam mexendo no serviço principal.
  const wdPatch = async (clientId, jobId, fields) => {
    const ref = doc(db, 'clients', clientId);
    if (!jobId || jobId === 'main') {
      const upd = {};
      Object.entries(fields).forEach(([k, v]) => { upd[`wd.${k}`] = v; });
      await updateDoc(ref, upd);
      return;
    }
    // Array inteiro reescrito dentro de transação: não atropela
    // outro serviço do mesmo cliente editado ao mesmo tempo.
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Cliente não encontrado');
      const jobs = snap.data().wdJobs || [];
      if (!jobs.some(j => j.id === jobId)) throw new Error('Serviço não encontrado');
      tx.update(ref, { wdJobs: jobs.map(j => (j.id === jobId ? { ...j, ...fields } : j)) });
    });
  };

  // Aceita chaves no formato antigo ('wd.status') ou simples ('status').
  const stripWd = (extra) => Object.fromEntries(Object.entries(extra || {}).map(([k, v]) => [k.replace(/^wd\./, ''), v]));

  // Variante transacional do wdPatch para o que precisa LER o serviço
  // antes de gravar (pausa, troca, conclusão). `montar(job, data)`
  // recebe o serviço normalizado (wdJobsOf) e o doc cru, e devolve
  // `{ campos, extra }`: `campos` vão para o serviço, `extra` são
  // caminhos do topo do doc (ex.: 'responsibles.webdesign').
  const wdTx = async (clientId, jobId, montar) => {
    const ref = doc(db, 'clients', clientId);
    const id = jobId || 'main';
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Cliente não encontrado');
      const data = snap.data();
      const job = wdJobsOf({ id: clientId, ...data }).find(j => j.id === id);
      if (!job) throw new Error('Serviço não encontrado');
      const { campos = {}, extra = {} } = montar(job, data) || {};
      const upd = { ...extra };
      if (id === 'main') {
        Object.entries(campos).forEach(([k, v]) => { upd[`wd.${k}`] = v; });
      } else {
        upd.wdJobs = (data.wdJobs || []).map(j => (j.id === id ? { ...j, ...campos } : j));
      }
      tx.update(ref, upd);
    });
  };

  // Fecha a pausa corrente indo para o histórico: a ativa vira
  // 'encerrada' (com `ate`, conta como tempo pausado); a pendente vira
  // 'cancelada' (nunca descontou nada). Usada ao retomar, ao cancelar
  // o pedido e quando o serviço muda de fase.
  const fecharPausa = (job, quem, agora) => {
    const p = job?.pausa;
    if (!p) return {};
    const reg = p.estado === 'ativa'
      ? { ...p, estado: 'encerrada', ate: agora, retomadoPor: quem || null }
      : { ...p, estado: 'cancelada', canceladoPor: quem || null, canceladoEm: agora };
    return { pausa: null, pausas: [...asArray(job.pausas), reg] };
  };

  // Entrar em produção encerra a pausa do onboarding: se o trabalho
  // começou, o projeto não está mais parado.
  const wdMoveToProduction = async (clientId, jobId = 'main', byName = null) => {
    try {
      await wdTx(clientId, jobId, (job) => {
        const cfg = WD_SERVICE_CONFIG[job.service];
        if (!cfg) throw new Error('Serviço sem configuração de checklist');
        const agora = new Date().toISOString();
        const checklist = cfg.checklist.map((label, i) => ({ id: `item_${i}`, label, checked: false, checkedAt: null, checkedBy: null }));
        return {
          campos: {
            ...fecharPausa(job, byName, agora),
            status: 'production',
            onboardingCompletedAt: agora,
            productionStartedAt: agora,
            checklist,
          },
        };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const wdMoveBackToOnboarding = async (clientId, jobId = 'main') => {
    try {
      await wdPatch(clientId, jobId, {
        status: 'onboarding',
        onboardingStartedAt: new Date().toISOString(),
        productionStartedAt: null,
        checklist: [],
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const wdUpdateChecklist = async (clientId, updatedChecklist, jobId = 'main') => {
    try {
      await wdPatch(clientId, jobId, { checklist: updatedChecklist });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const wdUpdateNotes = async (clientId, notes, jobId = 'main') => {
    try { await wdPatch(clientId, jobId, { notes }); return { success: true }; }
    catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Ao concluir, grava `finishedAt` (igual ao ID Visual): é a data que
  // o card de entregas únicas e o histórico do cliente usam para dizer
  // quando o site foi entregue. Recorrência mantém a data da conclusão
  // original; site que já nasceu sem a data ganha a do momento.
  //
  // Pontuação (nov/2026): sair da PRODUÇÃO para finalizado ou
  // recorrência carimba `conclusao` (no prazo ou não, pontos e quem
  // recebe — wdConclusao). Reativar arquiva o ciclo anterior em
  // `ciclos[]` antes de zerar o checklist, para os pontos já ganhos
  // não sumirem. Qualquer saída de onboarding/produção fecha a pausa.
  const wdMoveStatus = async (clientId, newStatus, extra = {}, jobId = 'main', byName = null) => {
    try {
      await wdTx(clientId, jobId, (job) => {
        const agora = new Date().toISOString();
        const campos = { ...stripWd(extra), status: newStatus };
        if (!campos.finishedAt && (newStatus === 'finished' || (newStatus === 'recurrence' && !job.finishedAt))) {
          campos.finishedAt = agora;
        }
        if (job.status === 'production' && ['finished', 'recurrence'].includes(newStatus)) {
          campos.conclusao = wdConclusao(job, byName);
        }
        if (newStatus === 'onboarding' && job.status !== 'onboarding') {
          const ganhou = asArray(job.checklist).some(i => i?.checked) || job.conclusao;
          if (ganhou) {
            campos.ciclos = [...asArray(job.ciclos), {
              checklist: asArray(job.checklist),
              conclusao: job.conclusao || null,
              arquivadoEm: agora,
            }];
          }
          campos.conclusao = null;
        }
        if (!WD_ACTIVE_STATUSES.includes(newStatus)) Object.assign(campos, fecharPausa(job, byName, agora));
        return { campos };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── WebDesign · líder do setor ─────────────────────────────
  // Troca de responsável de UM serviço. Os outros serviços do cliente
  // que ainda herdavam o responsável do cliente passam a guardar os
  // próprios (senão ganhariam a pessoa nova junto). Quem sai deixa o
  // `responsibles.webdesign` do cliente só se não estiver em nenhum
  // outro serviço de Web dele. Cada troca fica registrada em `trocas[]`.
  const wdTrocarResponsaveis = async (clientId, jobId, nomes, byName = null) => {
    try {
      const novos = [...new Set(asArray(nomes))];
      if (!novos.length) throw new Error('Selecione ao menos um responsável.');
      const ref = doc(db, 'clients', clientId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado');
        const data = snap.data();
        const doCliente = asArray(data.responsibles?.webdesign);
        const jobs = wdJobsOf({ id: clientId, ...data });
        const alvo = jobs.find(j => j.id === jobId);
        if (!alvo) throw new Error('Serviço não encontrado');
        const antes = alvo.responsibles;
        const registro = { de: antes, para: novos, por: byName || null, em: new Date().toISOString() };
        const upd = {};
        if (data.wd?.status) {
          if (jobId === 'main') {
            upd['wd.responsibles'] = novos;
            upd['wd.trocas'] = [...asArray(data.wd.trocas), registro];
          } else if (!asArray(data.wd.responsibles).length) {
            upd['wd.responsibles'] = doCliente;
          }
        }
        if (Array.isArray(data.wdJobs) && data.wdJobs.length) {
          upd.wdJobs = data.wdJobs.map(j => {
            if (j.id === jobId) return { ...j, responsibles: novos, trocas: [...asArray(j.trocas), registro] };
            return asArray(j.responsibles).length ? j : { ...j, responsibles: doCliente };
          });
        }
        const emOutros = jobs.filter(j => j.id !== jobId).flatMap(j => j.responsibles);
        const saem = antes.filter(n => !novos.includes(n) && !emOutros.includes(n));
        upd['responsibles.webdesign'] = [...new Set([...doCliente.filter(n => !saem.includes(n)), ...novos])];
        tx.update(ref, upd);
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Troca do tipo do projeto (ex.: E-commerce → Landing Page). Em
  // produção o checklist é refeito pelo tipo novo, mantendo marcado o
  // que existe nos dois (MVP, Domínio, Publicação...). O prazo de
  // produção passa a ser o do tipo novo, contado do mesmo início. O
  // serviço principal espelha o tipo em `contrato.wdService`.
  const wdTrocarServico = async (clientId, jobId, service, byName = null) => {
    try {
      if (!WD_WEB_SERVICES.includes(service)) throw new Error('Selecione o tipo do projeto.');
      await wdTx(clientId, jobId, (job, data) => {
        if (job.service === service) throw new Error('O projeto já é desse tipo.');
        const cfg = WD_SERVICE_CONFIG[service];
        const outros = wdJobsOf({ id: clientId, ...data }).filter(j => j.id !== job.id);
        if (WD_ACTIVE_STATUSES.includes(job.status) && outros.some(j => j.service === service && WD_ACTIVE_STATUSES.includes(j.status))) {
          throw new Error(`${data.name} já tem ${cfg.label} em andamento.`);
        }
        const campos = {
          service,
          trocasServico: [...asArray(job.trocasServico), { de: job.service || null, para: service, por: byName || null, em: new Date().toISOString() }],
        };
        if (job.status === 'production') {
          const velhos = asArray(job.checklist);
          campos.checklist = cfg.checklist.map((label, i) => {
            const igual = velhos.find(v => v?.label === label);
            return igual
              ? { id: `item_${i}`, label, checked: !!igual.checked, checkedAt: igual.checkedAt || null, checkedBy: igual.checkedBy || null }
              : { id: `item_${i}`, label, checked: false, checkedAt: null, checkedBy: null };
          });
        }
        const extra = {};
        if (job.id === 'main' && data.contrato) extra['contrato.wdService'] = service;
        return { campos, extra };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── WebDesign · pausa do projeto ───────────────────────────
  // Quem é responsável pede com justificativa; vale só depois que o
  // líder aceita (ver o bloco de pausa em lib/wdJobs). Pedido do
  // próprio líder (`direto`) já nasce ativo.
  const wdPedirPausa = async (clientId, jobId, motivo, byName = null, direto = false) => {
    try {
      const texto = String(motivo || '').trim();
      if (!texto) throw new Error('Escreva a justificativa da pausa.');
      await wdTx(clientId, jobId, (job) => {
        if (!WD_ACTIVE_STATUSES.includes(job.status)) throw new Error('Só projeto em onboarding ou produção pode ser pausado.');
        if (job.pausa) throw new Error(job.pausa.estado === 'ativa' ? 'O projeto já está pausado.' : 'Já existe um pedido de pausa aguardando o líder.');
        const agora = new Date().toISOString();
        const pausa = direto
          ? { estado: 'ativa', motivo: texto, pedidoPor: byName || null, pedidoEm: agora, aprovadoPor: byName || null, aprovadoEm: agora, desde: agora }
          : { estado: 'pendente', motivo: texto, pedidoPor: byName || null, pedidoEm: agora };
        return { campos: { pausa } };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Resposta do líder. Aprovada, a pausa vale desde o PEDIDO.
  const wdDecidirPausa = async (clientId, jobId, aprovar, byName = null, motivoRecusa = '') => {
    try {
      await wdTx(clientId, jobId, (job) => {
        const p = job.pausa;
        if (!p || p.estado !== 'pendente') throw new Error('Esse pedido de pausa já foi respondido.');
        const agora = new Date().toISOString();
        if (aprovar) {
          return { campos: { pausa: { ...p, estado: 'ativa', aprovadoPor: byName || null, aprovadoEm: agora, desde: p.pedidoEm || agora } } };
        }
        return {
          campos: {
            pausa: null,
            pausas: [...asArray(job.pausas), { ...p, estado: 'recusada', recusadoPor: byName || null, recusadoEm: agora, motivoRecusa: String(motivoRecusa || '').trim() }],
          },
        };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Retomar a pausa ativa ou cancelar o pedido pendente.
  const wdRetomar = async (clientId, jobId, byName = null) => {
    try {
      await wdTx(clientId, jobId, (job) => {
        if (!job.pausa) throw new Error('O projeto não está pausado.');
        return { campos: fecharPausa(job, byName, new Date().toISOString()) };
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Novo serviço de Web para um cliente que JÁ está na base.
  // Sem serviço de Web ainda → preenche o `wd`. Já tem → entra em
  // `wdJobs[]`. Os responsáveis também são somados ao
  // `responsibles.webdesign` do cliente (CS e tasks enxergam quem está nele).
  const wdAddService = async (clientId, { service, responsibles } = {}, byName = null) => {
    try {
      if (!WD_SERVICE_CONFIG[service]) throw new Error('Selecione o serviço.');
      const names = asArray(responsibles);
      if (!names.length) throw new Error('Selecione ao menos um responsável.');
      const ref = doc(db, 'clients', clientId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado');
        const data = snap.data();
        const current = wdJobsOf({ id: clientId, ...data });
        if (current.some(j => j.service === service && WD_ACTIVE_STATUSES.includes(j.status))) {
          throw new Error(`${data.name} já tem ${WD_SERVICE_CONFIG[service].label} em andamento.`);
        }
        const now = new Date().toISOString();
        const base = {
          service,
          status: 'onboarding',
          onboardingStartedAt: now,
          productionStartedAt: null,
          checklist: [],
          notes: '',
          recurrenceService: '',
          responsibles: names,
          addedBy: byName || null,
          addedAt: now,
        };
        const clientResp = asArray(data.responsibles?.webdesign);
        const upd = {
          'responsibles.webdesign': [...new Set([...clientResp, ...names])],
        };
        if (!data.wd?.status) {
          upd.wd = base;
        } else {
          // O principal legado passa a guardar os próprios responsáveis,
          // senão herdaria as pessoas do serviço novo.
          if (data.wd.responsibles === undefined) upd['wd.responsibles'] = clientResp;
          upd.wdJobs = [...(data.wdJobs || []), { ...base, id: `job_${Date.now()}` }];
        }
        tx.update(ref, upd);
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Remove UM serviço de Web — o cliente continua na base.
  const wdRemoveService = async (clientId, jobId = 'main') => {
    try {
      const ref = doc(db, 'clients', clientId);
      if (!jobId || jobId === 'main') {
        await updateDoc(ref, {
          wd: { service: null, status: null, onboardingStartedAt: null, productionStartedAt: null, checklist: [], notes: '', recurrenceService: '' },
        });
      } else {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) throw new Error('Cliente não encontrado');
          tx.update(ref, { wdJobs: (snap.data().wdJobs || []).filter(j => j.id !== jobId) });
        });
      }
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── ID Visual actions ──────────────────────────────────────
  // Espelham o fluxo do WebDesign (onboarding → produção →
  // finalizado), mas gravam no bloco `idv`, que pertence ao designer.
  const idvMoveToProduction = async (clientId) => {
    try {
      const checklist = ID_VISUAL_CONFIG.checklist.map((label, i) => ({
        id: `idv_${i}`, label, checked: false, checkedAt: null,
      }));
      await updateDoc(doc(db, 'clients', clientId), {
        'idv.status': 'production',
        'idv.onboardingCompletedAt': new Date().toISOString(),
        'idv.productionStartedAt': new Date().toISOString(),
        'idv.checklist': checklist,
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const idvMoveBackToOnboarding = async (clientId) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        'idv.status': 'onboarding',
        'idv.onboardingStartedAt': new Date().toISOString(),
        'idv.productionStartedAt': null,
        'idv.checklist': [],
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const idvUpdateChecklist = async (clientId, updatedChecklist) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), { 'idv.checklist': updatedChecklist });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const idvUpdateNotes = async (clientId, notes) => {
    try { await updateDoc(doc(db, 'clients', clientId), { 'idv.notes': notes }); return { success: true }; }
    catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Novo ID Visual para um cliente que JÁ está na base — o espelho do
  // `wdAddService`, só que no bloco `idv`, que tem um dono só.
  // O bloco é único por cliente: com um ID Visual em andamento, não
  // abre outro. Se o anterior já foi finalizado, ele vai para
  // `idvHistory[]` antes de o novo nascer — nada de sobrescrever a
  // entrega passada, que a CS ainda consulta.
  // O dono também entra em `responsibles.design`, senão o cliente não
  // apareceria na carteira do designer (tasks, Brand Hub) — MAS só se
  // o cliente já passou do staffing. Em Kick Off ou staffing, quem
  // indica o time do Design é o líder: preencher o setor por aqui
  // daria o Design como resolvido e poderia travar o fechamento do
  // quadro. O bloco `idv` já nasce com o dono; o líder, ao indicar,
  // não sobrescreve (ver `setSectorResponsibles`).
  const idvAddService = async (clientId, { responsible } = {}, byName = null) => {
    try {
      if (!responsible) throw new Error('Selecione o designer responsável.');
      const ref = doc(db, 'clients', clientId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado');
        const data = snap.data();
        const atual = data.idv;
        if (atual?.status === 'onboarding' || atual?.status === 'production') {
          throw new Error(`${data.name} já tem ID Visual em andamento (${atual.responsible || 'sem responsável'}).`);
        }
        const now = new Date().toISOString();
        const clientResp = asArray(data.responsibles?.design);
        const estagio = stageOf({ id: clientId, ...data });
        const upd = {
          idv: {
            responsible,
            status: 'onboarding',
            onboardingStartedAt: now,
            productionStartedAt: null,
            checklist: [],
            notes: '',
            addedBy: byName || null,
            addedAt: now,
          },
        };
        if (estagio === 'live' || estagio === 'onboarding') {
          upd['responsibles.design'] = [...new Set([...clientResp, responsible])];
        }
        if (atual?.status) {
          upd.idvHistory = [...(data.idvHistory || []), { ...atual, archivedAt: now }];
        }
        tx.update(ref, upd);
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Remove um ID Visual que entrou por engano (ex.: marcado no
  // cadastro sem ter sido vendido). É correção de cadastro, então mora
  // com quem cuida do contrato (CS, líder e admin), pelo formulário do
  // cliente — o designer não decide que um serviço vendido não existe.
  //
  // Três cuidados:
  //   · `contrato.hasIdVisual` volta a `false`. Sem isso, a próxima
  //     indicação de responsável do Design recriaria o bloco `idv`
  //     (ver `setSectorResponsibles`).
  //   · ID Visual já finalizado não sai: é entrega feita, que a CS
  //     consulta e que conta no histórico do cliente.
  //   · Se havia um ID Visual anterior em `idvHistory[]` (o admin abriu
  //     um novo sobre um já entregue), o anterior volta para `idv` — a
  //     entrega passada não some junto com o engano.
  // Nada é apagado de vez: o bloco removido vai para `idvRemovidos[]`
  // com quem removeu, quando e por quê (motivo obrigatório), e aparece
  // na ficha do cliente, em Entregas únicas. `responsibles.design` fica como
  // está — o designer pode estar no cliente por outros serviços; se
  // não estiver, o admin tira pela aba Equipe.
  const idvRemover = async (clientId, { motivo = '' } = {}, byName = null) => {
    try {
      if (!String(motivo || '').trim()) throw new Error('Informe o motivo da remoção.');
      const ref = doc(db, 'clients', clientId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado');
        const data = snap.data();
        const atual = data.idv;
        const temBloco = !!(atual?.status || atual?.responsible);
        if (!temBloco && !data.contrato?.hasIdVisual) {
          throw new Error(`${data.name} não tem ID Visual para remover.`);
        }
        if (atual?.status === 'finished') {
          throw new Error('Este ID Visual já foi finalizado — entrega feita não pode ser removida.');
        }
        const now = new Date().toISOString();
        const historico = Array.isArray(data.idvHistory) ? data.idvHistory : [];
        const anterior = historico.length ? historico[historico.length - 1] : null;
        const upd = {
          idvRemovidos: [...(data.idvRemovidos || []), {
            ...(temBloco ? atual : {}),
            removedAt: now,
            removedBy: byName || null,
            motivo: String(motivo || '').trim(),
          }],
        };
        if (anterior) {
          const { archivedAt, ...restaurado } = anterior;
          upd.idv = restaurado;
          upd.idvHistory = historico.slice(0, -1);
        } else {
          upd.idv = deleteField();
          upd['contrato.hasIdVisual'] = false;
        }
        tx.update(ref, upd);
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const idvMoveStatus = async (clientId, newStatus) => {
    try {
      const patch = { 'idv.status': newStatus };
      if (newStatus === 'finished') patch['idv.finishedAt'] = new Date().toISOString();
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const addDelivery = async (clientId, sector, delivery) => {
    // sector: 'design' or 'video'
    try {
      const client = clients.find(c => c.id === clientId);
      const key = sector === 'design' ? 'design.deliveries' : 'video.deliveries';
      const existing = sector === 'design' ? (client?.design?.deliveries || []) : (client?.video?.deliveries || []);
      const newDelivery = { ...delivery, id: `del_${Date.now()}`, createdAt: new Date().toISOString() };
      await updateDoc(doc(db, 'clients', clientId), { [key]: [...existing, newDelivery] });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Brandbook ────────────────────────────────────────────
  const updateBrandbook = async (clientId, brandbook, byName, bySector) => {
    try {
      // Atualiza apenas colors/typography por campo, para NÃO apagar
      // os materials já existentes (que vivem em brandbook.materials).
      const patch = {};
      if ('colors' in brandbook) patch['brandbook.colors'] = brandbook.colors;
      if ('typography' in brandbook) patch['brandbook.typography'] = brandbook.typography;
      if ('driveLink' in brandbook) patch['brandbook.driveLink'] = brandbook.driveLink;
      await updateDoc(doc(db, 'clients', clientId), patch);
      await logBrand(clientId, {
        action: 'brandbook',
        name: 'paleta / tipografia',
        by: byName || 'Desconhecido',
        sector: bySector || '',
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ════════════════════════════════════════════════════════════
  //  ONBOARDING DE CLIENTES — duas calls
  //
  //  A CS é um time só e conduz o fluxo inteiro:
  //
  //  kickoff    → a CS agenda e realiza a call de Kick Off.
  //  staffing   → Kick Off realizado. Os LÍDERES de cada setor
  //               indicam os responsáveis e, ao mesmo tempo, a CS já
  //               pode agendar a call de onboarding.
  //  onboarding → quadro fechado. Se a call já estava marcada, ela
  //               continua valendo — nada é zerado.
  //  live       → call de onboarding realizada, rotina normal. Só
  //               destrava com o quadro de responsáveis completo.
  //
  //  O AGENDAMENTO da call de onboarding é o que vira `active: true`
  //  e mostra o cliente para os responsáveis.
  //
  //  Dois blocos separados no documento:
  //    kickoffCall{} → call 1 (Kick Off)
  //    kickoff{}     → call 2 (Onboarding)
  //
  //  O nome `kickoff` para a call 2 é legado e foi mantido de
  //  propósito: é o que os clientes já cadastrados usam. Renomear
  //  exigiria migrar a base inteira sem ganho nenhum.
  // ════════════════════════════════════════════════════════════

  // Setores que ainda não têm ninguém indicado.
  // `staffing.sectors` é definido no cadastro (serviços contratados).
  const pendingSectorsOf = (client) => {
    const exigidos = client?.staffing?.sectors || [];
    return exigidos.filter(sid => !asArray(client?.responsibles?.[sid]).length);
  };

  // Líder indica os responsáveis do SETOR DELE. Se com isso o quadro
  // fechar, o cliente avança para o onboarding na mesma escrita —
  // nada de rodar duas vezes e deixar o cliente num estado quebrado
  // se a segunda falhar.
  //
  // A mesma função TROCA a indicação: chamar de novo para um setor já
  // preenchido substitui a lista. Enquanto o cliente está em fluxo
  // (Kick Off, staffing, onboarding) isso é rotina — alguém entra de
  // férias, sai da agência ou o líder redistribui a carga antes de o
  // trabalho começar. Quem sai perde o cliente da carteira na hora,
  // porque toda a visibilidade deriva de `responsibles`.
  const setSectorResponsibles = async (clientId, sector, names, byName, opts = {}) => {
    try {
      const client = clients.find(c => c.id === clientId);
      if (!client) return { success: false, error: 'Cliente não encontrado.' };
      const lista = asArray(names).filter(Boolean);
      if (!lista.length) return { success: false, error: 'Selecione ao menos um responsável.' };

      const anteriores = asArray(client.responsibles?.[sector]);
      const troca = anteriores.length > 0;

      const patch = {
        [`responsibles.${sector}`]: lista,
        // `anteriores` só existe na troca: é o histórico que explica
        // depois por que o cliente mudou de mão no meio do onboarding.
        [`staffing.log.${sector}`]: {
          by: byName || null,
          at: new Date().toISOString(),
          ...(troca ? { anteriores } : {}),
        },
        // Setor preenchido fecha a vaga aberta pela saída de alguém.
        [`vagas.${sector}`]: deleteField(),
      };

      // ID Visual na troca: o dono muda, o relógio não. Se quem tinha
      // a marca saiu da lista, ela passa para quem o líder indicou (ou
      // para o primeiro da lista), mantendo status e datas — o prazo
      // combinado com o cliente não reinicia porque mudou o designer.
      // ID Visual sem dono (o designer saiu do app) entra aqui também.
      const temIdv = !!(client.idv?.status || client.idv?.responsible);
      if (sector === 'design' && temIdv && !lista.includes(client.idv.responsible)) {
        const novoDono = opts.idvResponsible && lista.includes(opts.idvResponsible) ? opts.idvResponsible : lista[0];
        patch['idv.responsible'] = novoDono;
        patch['idv.reassignedAt'] = new Date().toISOString();
        patch['idv.reassignedBy'] = byName || null;
        patch['idv.reassignedFrom'] = client.idv.responsible;
      }

      // ID Visual vendido: o bloco `idv` nasce agora, com o designer
      // que o líder escolheu. É o mesmo formato de antes, só que o
      // dono é definido aqui em vez de no cadastro da CS.
      if (sector === 'design' && client.contrato?.hasIdVisual && !temIdv) {
        const dono = opts.idvResponsible && lista.includes(opts.idvResponsible) ? opts.idvResponsible : lista[0];
        patch.idv = {
          responsible: dono,
          status: 'onboarding',
          onboardingStartedAt: new Date().toISOString(),
          productionStartedAt: null,
          checklist: [],
          notes: '',
        };
      }

      // Simula o resultado para saber se este foi o último setor.
      const simulado = {
        ...client,
        responsibles: { ...(client.responsibles || {}), [sector]: lista },
      };
      const aindaFalta = pendingSectorsOf(simulado);
      // Indicação feita no Kick Off não fecha o quadro aqui: o cliente
      // continua esperando a call, e quem fecha é o `confirmKickoffCall`.
      const fechou = aindaFalta.length === 0 && client.stage === 'staffing';

      // Quadro completo: avança para o onboarding (preservando a call
      // que já estiver marcada — ver `fechamentoDoQuadro`).
      if (fechou) Object.assign(patch, fechamentoDoQuadro(client, new Date().toISOString()));

      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true, activated: fechou, trocado: troca };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Cobrança do líder que ainda não indicou ninguém. Fica registrado
  // no cliente (quem cobrou, quando) — é o histórico que a CS usa
  // depois para explicar um onboarding atrasado.
  const nudgeSectorLeader = async (clientId, sector, byName) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        [`staffing.nudges.${sector}`]: { by: byName || null, at: new Date().toISOString() },
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Call 1: Kick Off ─────────────────────────────────────────
  // Primeira etapa do ciclo: acontece logo após o cadastro, antes de
  // existir qualquer responsável. Quem agenda é a CS (ou o admin).
  const scheduleKickoffCall = async (clientId, byName, at, meetLink) => {
    if (!at) return { success: false, error: 'Defina a data e a hora da call.' };
    try {
      const client = clients.find(c => c.id === clientId);
      if (!client) return { success: false, error: 'Cliente não encontrado.' };
      await updateDoc(doc(db, 'clients', clientId), {
        'kickoffCall.pending': true,
        'kickoffCall.at': at,
        'kickoffCall.meetLink': String(meetLink || '').trim(),
        'kickoffCall.scheduledBy': byName || null,
        'kickoffCall.scheduledAt': new Date().toISOString(),
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Desmarca o agendamento do Kick Off. O cliente volta para
  // "aguardando agendamento" — não apaga o cadastro.
  const cancelKickoffCall = async (clientId) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        'kickoffCall.at': null,
        'kickoffCall.meetLink': '',
        'kickoffCall.scheduledBy': null,
        'kickoffCall.scheduledAt': null,
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Kick Off realizado: abre o staffing e, junto, libera a CS para
  // agendar a call de onboarding. Os líderes indicam quem fica com o
  // cliente desde o Kick Off (`aceitaIndicacao`); o TikTok Shop, sem
  // líder, a CS já indicou no cadastro. Se não falta ninguém — os
  // líderes indicaram tudo durante o Kick Off, ou cliente só de TikTok
  // Shop com a pessoa escolhida —, o quadro fecha aqui mesmo e o cliente vai
  // direto para o onboarding, sem passar um instante "aguardando
  // líderes" que não existem.
  const confirmKickoffCall = async (clientId, byName) => {
    try {
      const client = clients.find(c => c.id === clientId);
      if (!client) return { success: false, error: 'Cliente não encontrado.' };
      if (!client.kickoffCall?.at) {
        return { success: false, error: 'Agende a call antes de marcá-la como realizada.' };
      }
      const now = new Date().toISOString();
      const patch = {
        stage: 'staffing',
        active: false,
        'kickoffCall.pending': false,
        'kickoffCall.confirmedAt': now,
        'kickoffCall.confirmedBy': byName || null,
        'staffing.startedAt': now,
      };
      const fechou = asArray(client.staffing?.sectors).length > 0 && pendingSectorsOf(client).length === 0;
      if (fechou) Object.assign(patch, fechamentoDoQuadro(client, now));
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true, fechou };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Call 2: Onboarding ───────────────────────────────────────
  // O agendamento é o gatilho de visibilidade: `active: true` faz o
  // cliente aparecer na aba de onboarding de cada responsável.
  //
  // Pode ser marcada logo depois do Kick Off, com os líderes ainda
  // indicando o time. Nesse caso o estágio continua `staffing` até o
  // último setor ser preenchido — quem fecha o quadro é o
  // `setSectorResponsibles`, e ele preserva esta data.
  const scheduleOnboarding = async (clientId, byName, at, meetLink) => {
    if (!at) return { success: false, error: 'Defina a data e a hora da call.' };
    try {
      const client = clients.find(c => c.id === clientId);
      if (!client) return { success: false, error: 'Cliente não encontrado.' };
      const estagio = stageOf(client);
      if (estagio === 'kickoff') {
        return { success: false, error: 'Marque o Kick Off como realizado antes de agendar o onboarding.' };
      }
      const faltam = pendingSectorsOf(client).length > 0;
      await updateDoc(doc(db, 'clients', clientId), {
        stage: faltam ? 'staffing' : 'onboarding',
        active: true,
        'kickoff.pending': true,
        'kickoff.at': at,
        'kickoff.meetLink': String(meetLink || '').trim(),
        'kickoff.scheduledBy': byName || null,
        'kickoff.scheduledAt': new Date().toISOString(),
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // A CS confirma que a call aconteceu. O cliente sai da aba de
  // onboarding de todo mundo e entra na rotina normal. Sem o quadro
  // completo não entra: cliente na base sem responsável some das
  // carteiras e ninguém produz.
  const confirmKickoff = async (clientId, byName) => {
    try {
      const client = clients.find(c => c.id === clientId);
      if (client) {
        const faltam = pendingSectorsOf(client);
        if (faltam.length) {
          return { success: false, error: 'Ainda faltam responsáveis indicados. O cliente só entra na base com o quadro completo.' };
        }
      }
      await updateDoc(doc(db, 'clients', clientId), {
        stage: 'live',
        active: true,
        'kickoff.pending': false,
        'kickoff.confirmedAt': new Date().toISOString(),
        'kickoff.confirmedBy': byName || null,
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Cancela um cadastro feito por engano. Vale no Kick Off e no
  // staffing, antes de qualquer indicação de responsável e antes de a
  // call de onboarding ser marcada — depois disso o cliente já existe
  // para outras pessoas e apagar viraria surpresa.
  const cancelStaffing = async (clientId) => {
    try {
      const client = clients.find(c => c.id === clientId);
      if (!client) return { success: false, error: 'Cliente não encontrado.' };
      const estagio = stageOf(client);
      if (estagio !== 'kickoff' && estagio !== 'staffing') {
        return { success: false, error: 'Este cliente já passou do staffing — não dá mais para cancelar o cadastro.' };
      }
      if (client.kickoff?.at) {
        return { success: false, error: 'A call de onboarding já foi agendada — não dá para cancelar o cadastro.' };
      }
      // O CS Operacional já vem preenchido do cadastro, então ele NÃO
      // pode entrar nesta conta — senão nenhum cadastro seria mais
      // cancelável. Pelo mesmo motivo, a pessoa dos setores sem líder
      // (TikTok Shop), que a própria CS escolhe no cadastro, também não
      // conta. O que trava o cancelamento é um líder de setor de
      // produção já ter indicado alguém.
      const indicados = Object.entries(client.responsibles || {})
        .filter(([sid, v]) => sid !== 'cs' && !SETORES_INDICADOS_PELA_CS.includes(sid) && asArray(v).length);
      if (indicados.length) {
        return { success: false, error: 'Já existe setor com responsável indicado — não dá para cancelar.' };
      }
      await deleteDoc(doc(db, 'clients', clientId));
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Correção do cadastro em fluxo ───────────────────────────
  // Cliente cadastrado com setor, site, ID Visual ou CS errados ficava
  // preso: o formulário de edição só mexia no contrato, e o setor que
  // não existia no projeto seguia pedindo responsável — a CS tinha de
  // indicar qualquer pessoa só para fechar o quadro. Enquanto o cliente
  // não entrou na base (Kick Off, staffing, onboarding), CS e admin
  // corrigem tudo isso por aqui.
  //
  // `dados` traz só o que mudou:
  //   sectors       → nova lista de `staffing.sectors`. Setor que sai
  //                   leva junto quem já tinha sido indicado nele (o
  //                   setor não faz parte do projeto) e fica registrado
  //                   em `staffing.removidos[]`.
  //   wdService     → troca ou tira o site. Só enquanto ele está em
  //                   onboarding; site em produção se ajusta no Web.
  //   addIdVisual   → ID Visual que faltou marcar. Se o Design já tem
  //                   responsável, o bloco `idv` nasce com o primeiro
  //                   dele (o líder não vai indicar de novo); senão,
  //                   nasce na indicação, como no cadastro normal.
  //                   Tirar ID Visual continua no `idvRemover` (motivo
  //                   obrigatório).
  //   cs            → { de, para }: troca da CS responsável.
  //   diretos       → { [setor]: [nomes] }: pessoa escolhida pela CS
  //                   nos setores sem líder (`SETORES_INDICADOS_PELA_CS`,
  //                   hoje o TikTok Shop). Só vale para setor que está
  //                   entre os envolvidos; grava o mesmo `staffing.log`
  //                   da indicação do líder.
  //
  // Mesmo sem `dados`, o estágio é recalculado — é o que o admin usa
  // depois de mexer na equipe pela aba Equipe. Tirar o último setor
  // pendente fecha o quadro; incluir um setor sem responsável num
  // quadro fechado devolve o cliente ao staffing. Tudo numa transação,
  // lendo o documento atual.
  const corrigirFluxo = async (clientId, dados = {}, byName) => {
    try {
      const ref = doc(db, 'clients', clientId);
      const res = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado');
        const data = { id: clientId, ...snap.data() };
        const estagio = stageOf(data);
        if (!EM_FLUXO.includes(estagio)) {
          throw new Error(`${data.name} já entrou na base — setores e equipe agora se ajustam pelo admin.`);
        }
        const agora = new Date().toISOString();
        const upd = {};
        const campos = [];
        const resp = Object.fromEntries(Object.entries(data.responsibles || {}).map(([k, v]) => [k, asArray(v)]));
        const antes = asArray(data.staffing?.sectors);
        let setores = antes;

        if (Array.isArray(dados.sectors)) {
          setores = [...new Set(dados.sectors.filter(sid => sid && sid !== 'cs'))];
          if (!setores.length) throw new Error('O cliente precisa de ao menos um setor envolvido.');
          const saem = antes.filter(sid => !setores.includes(sid));
          const removidos = [];
          saem.forEach(sid => {
            if (resp[sid]?.length) {
              removidos.push({ sector: sid, responsaveis: resp[sid], by: byName || null, at: agora });
              upd[`responsibles.${sid}`] = deleteField();
              delete resp[sid];
            }
            // Vaga e cobrança de um setor que não existe mais no
            // projeto não podem continuar acendendo alerta.
            upd[`vagas.${sid}`] = deleteField();
            upd[`staffing.nudges.${sid}`] = deleteField();
          });
          upd['staffing.sectors'] = setores;
          if (removidos.length) upd['staffing.removidos'] = [...asArray(data.staffing?.removidos), ...removidos];
          campos.push('sectors');
        }

        if ('wdService' in dados) {
          const novoWd = dados.wdService || null;
          const status = data.wd?.status || null;
          if (status && status !== 'onboarding') {
            throw new Error('O site já está em produção — ajuste o serviço pelo painel de Web.');
          }
          upd['wd.service'] = novoWd;
          upd['wd.status'] = novoWd ? 'onboarding' : null;
          upd['wd.onboardingStartedAt'] = novoWd ? (data.wd?.onboardingStartedAt || agora) : null;
          upd['contrato.wdService'] = novoWd;
          if (novoWd && !setores.includes('webdesign')) throw new Error('O site exige o setor WebDesign entre os envolvidos.');
          campos.push('wdService');
        }

        if (dados.addIdVisual) {
          const temIdv = !!(data.idv?.status || data.idv?.responsible) || data.contrato?.hasIdVisual === true;
          if (!temIdv) {
            if (!setores.includes('design')) throw new Error('O ID Visual exige o setor Design entre os envolvidos.');
            upd['contrato.hasIdVisual'] = true;
            const designer = asArray(resp.design)[0];
            if (designer) {
              upd.idv = {
                responsible: designer,
                status: 'onboarding',
                onboardingStartedAt: agora,
                productionStartedAt: null,
                checklist: [],
                notes: '',
                addedBy: byName || null,
                addedAt: agora,
              };
            }
            campos.push('hasIdVisual');
          }
        }

        // Site e ID Visual que continuam no cliente seguram o setor
        // dono deles — tirar o setor deixaria o serviço sem ninguém.
        const wdFinal = 'wdService' in dados ? (dados.wdService || null) : (data.wd?.service || null);
        const idvFinal = !!(data.idv?.status || data.idv?.responsible) || data.contrato?.hasIdVisual === true || !!upd['contrato.hasIdVisual'];
        if (Array.isArray(dados.sectors)) {
          if (wdFinal && !setores.includes('webdesign')) throw new Error('O cliente tem site — o setor WebDesign não pode sair. Tire o site antes.');
          if (idvFinal && !setores.includes('design')) throw new Error('O cliente tem ID Visual — o setor Design não pode sair. Remova o ID Visual antes.');
        }

        if (dados.cs?.para) {
          const { de, para } = dados.cs;
          const lista = asArray(resp.cs).filter(n => n !== de);
          if (!lista.includes(para)) lista.push(para);
          resp.cs = lista;
          upd['responsibles.cs'] = lista;
          upd.csLog = [...asArray(data.csLog), { de: de || null, para, by: byName || null, at: agora }];
          campos.push('cs');
        }

        if (dados.diretos && typeof dados.diretos === 'object') {
          Object.entries(dados.diretos).forEach(([sid, nomes]) => {
            const lista = asArray(nomes).filter(Boolean);
            if (!SETORES_INDICADOS_PELA_CS.includes(sid) || !setores.includes(sid) || !lista.length) return;
            const anteriores = resp[sid] || [];
            resp[sid] = lista;
            upd[`responsibles.${sid}`] = lista;
            upd[`staffing.log.${sid}`] = { by: byName || null, at: agora, ...(anteriores.length ? { anteriores } : {}) };
            upd[`vagas.${sid}`] = deleteField();
            campos.push(`responsibles.${sid}`);
          });
        }

        // Estágio com o quadro novo. No Kick Off ninguém foi indicado
        // ainda, então não há o que recalcular.
        const faltam = setores.filter(sid => !asArray(resp[sid]).length);
        let fechou = false;
        let reabriu = false;
        if (estagio === 'staffing' && !faltam.length) {
          Object.assign(upd, fechamentoDoQuadro(data, agora));
          fechou = true;
        } else if (estagio === 'onboarding' && faltam.length) {
          upd.stage = 'staffing';
          upd['staffing.completedAt'] = deleteField();
          if (!data.staffing?.startedAt) upd['staffing.startedAt'] = agora;
          reabriu = true;
        }

        if (!Object.keys(upd).length) return { fechou, reabriu, faltam };
        if (campos.length) upd.cadastroLog = [...asArray(data.cadastroLog), { campos, by: byName || null, at: agora }];
        tx.update(ref, upd);
        return { fechou, reabriu, faltam };
      });
      return { success: true, ...res };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Anexos do cadastro (briefing e contrato) ────────────────
  // Pastas separadas de propósito: o contrato tem CPF, CNPJ e valores
  // e nunca é renderizado em tela nenhuma do app.
  const uploadClientFile = async (kind, file) => {
    const MAX = 25 * 1024 * 1024;
    if (!file) return { success: false, error: 'Nenhum arquivo selecionado.' };
    if (file.size > MAX) return { success: false, error: `"${file.name}" passa de 25MB.` };
    try {
      const clean = file.name.replace(/[^a-zA-Z0-9.]/g, '_');
      const pasta = kind === 'contrato' ? 'contratos' : 'briefings';
      const path = `${pasta}/${Date.now()}_${clean}`;
      const storageRef = ref(storage, path);
      await uploadBytes(storageRef, file);
      return {
        success: true,
        file: { name: file.name, url: await getDownloadURL(storageRef), path, type: file.type },
      };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Renomear cliente ────────────────────────────────────────
  // `clientName` está desnormalizado em `tasks`, `requests` e
  // `documents`. Renomear só o doc do cliente deixaria o nome velho
  // colado em card, solicitação e documento já criados — então a
  // troca propaga para as três coleções na mesma chamada.
  const renameClient = async (clientId, newName, byName) => {
    const nome = String(newName || '').trim();
    if (!nome) return { success: false, error: 'O nome não pode ficar vazio.' };
    const client = clients.find(c => c.id === clientId);
    if (client && client.name === nome) return { success: true, propagated: 0 };
    const duplicado = clients.some(c => c.id !== clientId
      && String(c.name || '').trim().toLowerCase() === nome.toLowerCase());
    if (duplicado) return { success: false, error: 'Já existe outro cliente com esse nome.' };

    // Duas etapas com try separados de propósito. A renomeação do
    // cliente é a parte que não pode falhar; a propagação para as
    // outras coleções é reparável depois. Com um try só, um erro na
    // segunda etapa devolvia `success: false` mesmo com o nome já
    // trocado — a tela mostrava erro e o usuário não sabia se algo
    // tinha sido gravado.
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        name: nome,
        renameLog: arrayUnion({
          from: client?.name || '', to: nome,
          by: byName || null, at: new Date().toISOString(),
        }),
      });
    } catch (err) {
      return { success: false, error: `Não foi possível renomear: ${err.message}` };
    }

    // Propaga o nome onde ele está copiado. Em lotes de 400 porque o
    // batch do Firestore para em 500 operações.
    try {
      let propagated = 0;
      for (const col of ['tasks', 'requests', 'documents']) {
        const snap = await getDocs(query(collection(db, col), where('clientId', '==', clientId)));
        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const batch = writeBatch(db);
          docs.slice(i, i + 400).forEach(d => batch.update(d.ref, { clientName: nome }));
          await batch.commit();
        }
        propagated += docs.length;
      }
      return { success: true, propagated };
    } catch (err) {
      return {
        success: true,
        propagated: 0,
        warning: `O cliente foi renomeado, mas o nome antigo continua nos cards e solicitações já criados (${err.message}).`,
      };
    }
  };

  // ── Anexos avulsos do cliente ───────────────────────────────
  // Diferente do briefing e do contrato, que vêm do cadastro e são
  // fixos: aqui entra o que aparece depois — aditivo, print, planilha.
  // Vive em `anexos[]` e é visível para quem abre o modal do cliente.
  const addClientAttachment = async (clientId, file, byName) => {
    const MAX = 25 * 1024 * 1024;
    if (!clientId) return { success: false, error: 'Cliente não identificado.' };
    if (!file) return { success: false, error: 'Nenhum arquivo selecionado.' };
    if (file.size > MAX) return { success: false, error: `"${file.name}" passa de 25MB.` };
    try {
      const clean = file.name.replace(/[^a-zA-Z0-9.]/g, '_');
      const path = `anexos/${clientId}/${Date.now()}_${clean}`;
      const storageRef = ref(storage, path);
      await uploadBytes(storageRef, file);
      const anexo = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        url: await getDownloadURL(storageRef),
        path,
        type: file.type || '',
        size: file.size,
        by: byName || null,
        at: new Date().toISOString(),
      };
      await updateDoc(doc(db, 'clients', clientId), { anexos: arrayUnion(anexo) });
      return { success: true, file: anexo };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Remove o anexo do doc e, se der, o arquivo do Storage. A ordem
  // importa: primeiro o doc, porque é o que a tela lê. Se o Storage
  // falhar, sobra um arquivo órfão — barato — em vez de um link morto.
  const removeClientAttachment = async (clientId, anexo) => {
    if (!anexo) return { success: false, error: 'Anexo inválido.' };
    try {
      await updateDoc(doc(db, 'clients', clientId), { anexos: arrayRemove(anexo) });
      if (anexo.path) {
        try { await deleteObject(ref(storage, anexo.path)); }
        catch { /* arquivo já não existe no Storage */ }
      }
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Contrato: renovação e encerramento ──────────────────────
  // A renovação SOMA meses ao prazo original em vez de reiniciar a
  // contagem: o cliente de 6 meses que renova por mais 6 tem um
  // contrato de 12 correndo desde o começo, e o histórico de quando
  // cada renovação foi feita fica em `renewals[]`.
  const renewContract = async (clientId, months, byName, note) => {
    const meses = Number(months);
    if (!meses || meses <= 0) return { success: false, error: 'Informe por quantos meses foi renovado.' };
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };

    const atual = contractState(client);
    if (!atual.baseMonths) {
      return { success: false, error: 'Este cliente não tem prazo de contrato no cadastro. Preencha a duração antes de renovar.' };
    }

    const addedMonths = Number(atual.addedMonths || 0) + meses;
    // Prazo resultante, só para deixar registrado no histórico.
    const simulado = contractState({
      ...client,
      contract: { ...(client.contract || {}), addedMonths, status: 'active' },
    });

    try {
      await updateDoc(doc(db, 'clients', clientId), {
        'contract.addedMonths': addedMonths,
        'contract.status': 'active',
        'contract.baseMonths': atual.baseMonths,
        'contract.closedAt': null,
        'contract.closedBy': null,
        'contract.closeReason': '',
        'contract.renewals': arrayUnion({
          months: meses,
          by: byName || null,
          at: new Date().toISOString(),
          until: simulado.endAt || null,
          note: String(note || '').trim(),
        }),
      });
      return { success: true, endAt: simulado.endAt };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Encerramento. NÃO mexe em `active`: desativar o cliente aqui o
  // sumiria de todos os painéis de uma vez, inclusive com task aberta
  // em produção. Quem decide desativar é o admin, na tela de clientes.
  const closeContract = async (clientId, byName, reason) => {
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };
    const atual = contractState(client);
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        'contract.status': 'closed',
        'contract.baseMonths': atual.baseMonths || 0,
        'contract.addedMonths': atual.addedMonths || 0,
        'contract.closedAt': new Date().toISOString(),
        'contract.closedBy': byName || null,
        'contract.closeReason': String(reason || '').trim(),
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Reabre um contrato encerrado por engano.
  const reopenContract = async (clientId) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        'contract.status': 'active',
        'contract.closedAt': null,
        'contract.closedBy': null,
        'contract.closeReason': '',
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Pausar / encerrar / reativar ────────────────────────────
  // Tira o cliente da base sem apagar nada (ver `isInativo` e
  // `situacaoFora` em firebase.js). Duas saídas:
  //   · pausado   — contrato continua aberto, não é churn;
  //   · encerrado — encerra o contrato junto, gravando igual ao
  //                 `closeContract` (é o que o churn do mês da TV
  //                 comercial lê).
  // Pausado pode virar encerrado depois (o cliente não voltou); o
  // contrário não, porque desfaria o churn — para isso existe reativar.
  // A data da pausa fica em `inativo.pausadoEm` e tudo vai para o
  // `inativoLog`.
  const inativarCliente = async (clientId, { motivo = '', tipo = 'encerrado' } = {}, byName = null) => {
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };
    if (!CLIENTE_FORA[tipo]) return { success: false, error: 'Situação inválida.' };
    const atual = situacaoFora(client);
    if (atual === 'encerrado') return { success: false, error: `${client.name} já está encerrado.` };
    if (atual === 'pausado' && tipo === 'pausado') return { success: false, error: `${client.name} já está pausado.` };
    if (!atual && stageOf(client) !== 'live') return { success: false, error: 'Só cliente que já está na base pode ser pausado ou encerrado.' };
    const agora = new Date().toISOString();
    const texto = String(motivo || '').trim();
    const patch = {
      active: false,
      inativo: {
        at: agora, by: byName || null, motivo: texto, tipo,
        ...(atual === 'pausado' ? { pausadoEm: client.inativo.at } : null),
      },
      inativoLog: arrayUnion({ acao: tipo, at: agora, by: byName || null, motivo: texto }),
    };
    const ct = contractState(client);
    if (tipo === 'encerrado' && ct.status !== 'closed') {
      Object.assign(patch, {
        'contract.status': 'closed',
        'contract.baseMonths': ct.baseMonths || 0,
        'contract.addedMonths': ct.addedMonths || 0,
        'contract.closedAt': agora,
        'contract.closedBy': byName || null,
        'contract.closeReason': texto,
      });
    }
    try {
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  const reativarCliente = async (clientId, { reabrirContrato = false } = {}, byName = null) => {
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };
    const agora = new Date().toISOString();
    const patch = {
      active: true,
      inativo: null,
      inativoLog: arrayUnion({ acao: 'reativado', at: agora, by: byName || null }),
    };
    if (reabrirContrato && contractState(client).status === 'closed') {
      Object.assign(patch, {
        'contract.status': 'active',
        'contract.closedAt': null,
        'contract.closedBy': null,
        'contract.closeReason': '',
      });
    }
    try {
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Completar cadastro ──────────────────────────────────────
  // Clientes antigos nasceram antes de o cadastro ter prazo, anexos e
  // serviços. Esta é a porta para completar qualquer cliente depois,
  // sem migração: CS, líder da CS e admin preenchem o que faltar.
  //
  // Cada campo é gravado no bloco `contrato` (formato novo) e no
  // espelho do topo do doc (formato que as telas antigas leem), como
  // o cadastro já faz. Só entra no patch o que veio em `dados`.
  const saveCadastro = async (clientId, dados = {}, byName) => {
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };
    const patch = {};
    const agora = new Date().toISOString();

    if ('contractMonths' in dados) {
      const meses = Math.max(0, Math.round(Number(dados.contractMonths) || 0));
      patch['contrato.contractMonths'] = meses ? String(meses) : '';
      patch.contractMonths = meses ? String(meses) : '';
      // `contract.baseMonths` é o que o relógio do contrato lê primeiro.
      patch['contract.baseMonths'] = meses;
    }
    if ('contractStart' in dados) {
      // Data escolhida em "AAAA-MM-DD" vira meio-dia local, para não
      // voltar um dia em fuso negativo. Vazio devolve ao padrão (call
      // de onboarding realizada).
      const v = String(dados.contractStart || '').trim();
      if (v) {
        const [y, m, d] = v.split('-').map(Number);
        patch['contract.startAt'] = new Date(y, m - 1, d, 12, 0, 0).toISOString();
      } else {
        patch['contract.startAt'] = null;
      }
    }
    ['contactName', 'contactPhone', 'contactEmail'].forEach(k => {
      if (k in dados) {
        const v = String(dados[k] || '').trim();
        patch[`contrato.${k}`] = v;
        patch[k] = v;
      }
    });
    // Qualificação do contratante (formulário único de cadastro). CPF,
    // CNPJ, valor e pagamento chegam só quando alguém digitou um valor
    // novo — a tela nunca recebe o que está gravado.
    if ('personType' in dados) patch['contrato.personType'] = dados.personType === 'pf' ? 'pf' : 'pj';
    if ('razaoSocial' in dados) patch['contrato.razaoSocial'] = String(dados.razaoSocial || '').trim();
    if ('tradeName' in dados) {
      const v = String(dados.tradeName || '').trim();
      patch['contrato.tradeName'] = v;
      patch['contrato.companyName'] = v;
    }
    if ('cnpj' in dados) {
      const v = String(dados.cnpj || '').trim();
      patch['contrato.cnpj'] = v;
      patch.cnpj = v;
    }
    if ('contactCpf' in dados) patch['contrato.contactCpf'] = String(dados.contactCpf || '').trim();
    if ('endereco' in dados) {
      const e = Object.fromEntries(Object.entries(dados.endereco || {}).map(([k, v]) => [k, String(v || '').trim()]));
      const linha = linhaEndereco(e);
      patch['contrato.endereco'] = e;
      patch['contrato.address'] = linha;
      patch.address = linha;
    }
    if ('saleTotal' in dados) {
      const v = Number(dados.saleTotal) || 0;
      patch['contrato.saleTotal'] = v;
      patch.saleTotal = v;
    }
    if ('pagamento' in dados) patch['contrato.pagamento'] = dados.pagamento || null;
    if ('observations' in dados) {
      const v = String(dados.observations || '').trim();
      patch['contrato.observations'] = v;
      patch.observations = v;
    }
    if ('briefing' in dados) {
      const v = String(dados.briefing || '').trim();
      patch['contrato.briefing'] = v;
      patch.briefing = v;
    }
    // Pasta do cliente no Drive. Campo novo: só existe no bloco
    // `contrato` (nenhuma tela antiga lê do topo do doc).
    if ('driveUrl' in dados) patch['contrato.driveUrl'] = normalizaLink(dados.driveUrl);
    if ('servicos' in dados) {
      const lista = (Array.isArray(dados.servicos) ? dados.servicos : [])
        .filter(sv => sv && sv.id)
        .map(sv => ({ id: sv.id, label: sv.label || sv.id, desc: String(sv.desc || '').trim() }));
      patch['contrato.servicos'] = lista;
      patch.services = lista;
    }
    // Arquivos: o upload acontece antes (uploadClientFile); aqui só se
    // grava a referência. O CONTRATO nunca é exibido em tela — a
    // referência fica guardada para consulta no Storage.
    ['anexoBriefing', 'anexoContrato'].forEach(k => {
      if (k in dados) {
        patch[`contrato.${k}`] = dados[k] ? { ...dados[k], by: byName || null, at: agora } : null;
      }
    });

    if (!Object.keys(patch).length) return { success: true };
    patch.cadastroLog = arrayUnion({ campos: Object.keys(dados), by: byName || null, at: agora });
    try {
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Escopo de entregas (recorrentes do mês) ─────────────────
  // Salva uma nova VERSÃO do escopo. Primeiro escopo do cliente vale
  // já; mudança num escopo existente vale no próximo dia 1 (regra da
  // agência) — o mês em andamento e o histórico ficam como estavam.
  // Salvar de novo antes do dia 1 substitui a versão agendada.
  // Exceção: correção de setor, nome ou "entrega única" de um item que
  // continua no escopo vale já (`aplicarCorrecoesNoMes`).
  const saveEscopo = async (clientId, { itens = [], semRecorrencia = false } = {}, byName) => {
    const client = clients.find(c => c.id === clientId);
    if (!client) return { success: false, error: 'Cliente não encontrado.' };
    // Entrega única é sempre 1; o campo só é gravado quando true, para
    // os itens mensais continuarem iguais aos dos docs antigos.
    const limpos = (Array.isArray(itens) ? itens : [])
      .map(it => ({
        id: it.id || novoIdItem(),
        sector: it.sector,
        label: String(it.label || '').trim(),
        qtd: it.unica ? 1 : Math.max(0, Math.round(Number(it.qtd) || 0)),
        ...(it.unica ? { unica: true } : {}),
      }))
      .filter(it => it.sector && it.label && it.qtd > 0);

    if (!limpos.length && !semRecorrencia) {
      return { success: false, error: 'Adicione ao menos uma entrega ou marque que o cliente não tem entregas mensais.' };
    }

    const desde = inicioNovaVersao(client);
    const atual = mesChave();
    let anteriores = versoesDoEscopo(client).filter(v => v.desde < desde);
    let corrigiuAtual = false;
    if (desde > atual) {
      const r = aplicarCorrecoesNoMes(anteriores, limpos, atual, byName);
      anteriores = r.versoes;
      corrigiuAtual = r.corrigiu;
    }
    // Se só havia correção, a versão do mês já ficou igual ao que foi
    // salvo: não agenda uma cópia para o próximo dia 1 (o card mostraria
    // "novo escopo" sem nada novo).
    const chave = (lista) => JSON.stringify((lista || []).map(({ id, sector, label, qtd, unica }) => [id, sector, label, Number(qtd), unica === true]));
    const vigente = anteriores[anteriores.length - 1];
    const soCorrecao = desde > atual && limpos.length > 0 && vigente && chave(vigente.itens) === chave(limpos);

    // Sem recorrência e sem histórico: basta a marcação, não há versão.
    const versoes = (!limpos.length && !anteriores.length)
      ? []
      : soCorrecao
        ? anteriores
        : [...anteriores, { desde, itens: limpos, por: byName || null, em: new Date().toISOString() }];

    try {
      await updateDoc(doc(db, 'clients', clientId), {
        escopo: { versoes, semRecorrencia: limpos.length === 0 },
      });
      return { success: true, desde: soCorrecao ? atual : desde, corrigiuAtual };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Ajuste de quantidade SÓ de um mês (cliente que entrou no meio do
  // mês, combinado pontual). Não mexe no escopo nem nos outros meses.
  // `qtds` = { [itemId]: n }; null devolve ao valor do contrato.
  const ajustarMesEntregas = async (clientId, mes, qtds = {}, byName) => {
    const at = new Date().toISOString();
    const patch = {};
    const logs = [];
    Object.entries(qtds).forEach(([id, v]) => {
      if (v === null || v === '') {
        patch[`entregas.${mes}.qtd.${id}`] = deleteField();
        logs.push({ tipo: 'ajuste', item: id, para: null, by: byName || null, at });
      } else {
        const n = Math.max(0, Math.round(Number(v) || 0));
        patch[`entregas.${mes}.qtd.${id}`] = n;
        logs.push({ tipo: 'ajuste', item: id, para: n, by: byName || null, at });
      }
    });
    if (!logs.length) return { success: true };
    patch[`entregas.${mes}.log`] = arrayUnion(...logs);
    try {
      await updateDoc(doc(db, 'clients', clientId), patch);
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // Marca (+1) ou desmarca (-1) uma entrega do mês. Em transação: duas
  // pessoas clicando juntas não se sobrescrevem, e o valor nunca fica
  // negativo. Toda marcação entra no log do mês (quem, quando).
  const marcarEntrega = async (clientId, mes, itemId, delta, byName) => {
    const ref = doc(db, 'clients', clientId);
    try {
      const resultado = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Cliente não encontrado.');
        const atual = Number(snap.data()?.entregas?.[mes]?.feito?.[itemId] || 0);
        const novo = Math.max(0, atual + Number(delta || 0));
        if (novo === atual) return atual;
        tx.update(ref, {
          [`entregas.${mes}.feito.${itemId}`]: novo,
          [`entregas.${mes}.log`]: arrayUnion({
            tipo: 'marca', item: itemId, delta: novo - atual, de: atual, para: novo,
            by: byName || null, at: new Date().toISOString(),
          }),
        });
        return novo;
      });
      return { success: true, feito: resultado };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Checklist mensal do Social Media ────────────────────────
  // Liga/desliga um marco de `SM_MARCOS_MENSAIS` no mês. Grava só o
  // caminho do marco, então duas pessoas marcando itens diferentes ao
  // mesmo tempo não se sobrescrevem. Desmarcar apaga o campo — mês sem
  // marca fica igual a cliente antigo, que nunca teve `smMensal`.
  const marcarMarcoSM = async (clientId, mes, marcoId, feito, byName) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        [`smMensal.${mes}.${marcoId}`]: feito
          ? { by: byName || null, at: new Date().toISOString() }
          : deleteField(),
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Transferir carteira entre CSs ───────────────────────────
  // Usado pelo líder da CS. Troca quem sai por quem entra em
  // `responsibles.cs`, preservando outras CSs que já dividam o cliente.
  const transferirCS = async (clientIds = [], de, para, byName) => {
    if (!para) return { success: false, error: 'Escolha para quem transferir.' };
    if (!clientIds.length) return { success: false, error: 'Selecione ao menos um cliente.' };
    try {
      const batch = writeBatch(db);
      const at = new Date().toISOString();
      clientIds.forEach(id => {
        const c = clients.find(x => x.id === id);
        if (!c) return;
        const atual = asArray(c.responsibles?.cs).filter(n => n !== de);
        if (!atual.includes(para)) atual.push(para);
        batch.update(doc(db, 'clients', id), {
          'responsibles.cs': atual,
          csLog: arrayUnion({ de: de || null, para, by: byName || null, at }),
        });
      });
      await batch.commit();
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── Ex-colaboradores ────────────────────────────────────────
  // Tira os nomes de todos os clientes (setores, serviços de site e ID
  // Visual). Usado quando um colaborador é excluído e na limpeza dos
  // nomes que ficaram presos antes disso existir. Setor que fica vazio
  // abre vaga para o líder indicar outra pessoa (ver lib/responsaveis).
  // Lotes de 400 para ficar abaixo do limite de 500 escritas do batch.
  const removerResponsaveis = async (nomes = [], byName) => {
    const alvo = new Set(asArray(nomes).filter(Boolean));
    if (!alvo.size) return { success: true, clientes: 0 };
    const at = new Date().toISOString();
    const planos = clients
      .map(c => ({ id: c.id, plano: planoSemNomes(c, alvo, { at, by: byName }) }))
      .filter(x => x.plano.mudou);
    try {
      for (let i = 0; i < planos.length; i += 400) {
        const batch = writeBatch(db);
        planos.slice(i, i + 400).forEach(({ id, plano }) => {
          const patch = { ...plano.set };
          plano.apagar.forEach(k => { patch[k] = deleteField(); });
          batch.update(doc(db, 'clients', id), patch);
        });
        await batch.commit();
      }
      return { success: true, clientes: planos.length };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // O líder (ou o admin) diz que a vaga não precisa de ninguém — o
  // serviço daquele setor acabou para o cliente.
  const dispensarVaga = async (clientId, sector) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), { [`vagas.${sector}`]: deleteField() });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  // ── CS Operacional: Saúde do Cliente (farol manual) ─────────
  // level: 'green' | 'yellow' | 'orange' | 'red' | null (limpar)
  const setClientHealth = async (clientId, level, note, byName) => {
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        clientHealth: level
          ? { level, note: note || '', by: byName || null, at: new Date().toISOString() }
          : null,
      });
      return { success: true };
    } catch (err) { return { success: false, error: mensagemDeErro(err) }; }
  };

  return {
    clients, loading, addClient, updateClient, deleteClient,
    confirmKickoff, setClientHealth,
    wdMoveToProduction, wdMoveBackToOnboarding, wdUpdateChecklist, wdUpdateNotes, wdMoveStatus,
    wdAddService, wdRemoveService,
    wdTrocarResponsaveis, wdTrocarServico, wdPedirPausa, wdDecidirPausa, wdRetomar,
    idvMoveToProduction, idvMoveBackToOnboarding, idvUpdateChecklist, idvUpdateNotes, idvMoveStatus, idvAddService, idvRemover,
    addDelivery, updateBrandbook,
    addBrandMaterial, removeBrandMaterial,
    setSectorResponsibles, scheduleOnboarding, cancelStaffing,
    scheduleKickoffCall, cancelKickoffCall, confirmKickoffCall,
    pendingSectorsOf, uploadClientFile, nudgeSectorLeader,
    renameClient, addClientAttachment, removeClientAttachment,
    renewContract, closeContract, reopenContract,
    inativarCliente, reativarCliente,
    saveCadastro, saveEscopo, ajustarMesEntregas, marcarEntrega, marcarMarcoSM, transferirCS,
    corrigirFluxo, removerResponsaveis, dispensarVaga,
  };
}
