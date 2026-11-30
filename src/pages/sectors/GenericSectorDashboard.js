import React, { useState } from 'react';
import { LayoutDashboard, Kanban, Calendar, ClipboardList, MessageSquare, ListChecks } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import AgendaView from '../../components/shared/AgendaView';
import RequestsInbox from '../../components/shared/RequestsInbox';
import { useClients } from '../../hooks/useClients';
import { useCollaborators } from '../../hooks/useCollaborators';
import { useTasks } from '../../hooks/useTasks';
import { useRequests } from '../../hooks/useRequests';
import { useToast } from '../../components/shared/Toast';
import AppShell from '../../components/shared/AppShell';
import TaskKanban from '../../components/kanban/TaskKanban';
import OnboardingBoard from '../../components/commercial/OnboardingBoard';
import { SECTORS, TASK_PRIORITIES, ENTREGA_SECTORS, naCarteira, aceitaIndicacao } from '../../lib/firebase';
import EntregasSetor from '../../components/entregas/EntregasSetor';
import { vagasAbertas } from '../../lib/responsaveis';
import { acoesDeEntregas } from '../../components/entregas/acoes';
import { differenceInDays } from 'date-fns';

// Responsável pode estar salvo como string (legado) ou array (multi).
const asArray = (v) => (Array.isArray(v) ? v : (v ? [v] : []));

function GenericOverview({ myTasks, sectorId }) {
  const color = SECTORS[sectorId]?.color || 'var(--neon)';
  const now = new Date();
  const active = myTasks.filter(t => t.status !== 'done');
  const pendingApproval = myTasks.filter(t => t.status === 'approval');
  // Concluídas do mês: o painel só acompanha as recentes ao vivo
  // (useTasks); o histórico completo fica nos Relatórios do admin.
  const inicioMes = new Date(now.getFullYear(), now.getMonth(), 1);
  const done = myTasks.filter(t => {
    if (t.status !== 'done') return false;
    const c = t.completedAt?.toDate ? t.completedAt.toDate() : t.completedAt ? new Date(t.completedAt) : null;
    return !!c && c >= inicioMes;
  });
  const rework = myTasks.filter(t => t.isRework && t.status !== 'done');

  return (
    <div className="fade-up">
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 21, fontWeight: 500, color: 'var(--text)', letterSpacing: '-.01em', marginBottom: 4 }}>
          Visão Geral
        </h1>
        <p style={{ fontSize: 13, color: 'var(--muted)' }}>{SECTORS[sectorId]?.label}</p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: 14, marginBottom: 14 }}>
        {[
          { label: 'Tasks Ativas',       value: active.length,          color },
          { label: 'Aguard. Aprovação',   value: pendingApproval.length, color: pendingApproval.length > 0 ? 'var(--amber)' : 'var(--muted)' },
          { label: 'Concluídas no mês',  value: done.length,            color: 'var(--green)' },
          { label: 'Em Ajuste',          value: rework.length,          color: rework.length > 0 ? 'var(--amber)' : 'var(--muted)' },
        ].map(s => (
          <div key={s.label} style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 18, padding: '18px 20px', boxShadow: 'var(--shadow)', position: 'relative', overflow: 'hidden' }}>
            <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 2, background: `linear-gradient(90deg,${s.color},transparent)` }} />
            <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>{s.label}</p>
            <p style={{ fontSize: 30, fontWeight: 500, letterSpacing: '-.02em', color: s.color }}>{s.value}</p>
          </div>
        ))}
      </div>

      <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 18, padding: '18px 20px', boxShadow: 'var(--shadow)' }}>
        <h2 style={{ fontSize: 14, fontWeight: 500, color: 'var(--text)', marginBottom: 16 }}>Minhas Tasks Ativas</h2>
        {active.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--muted)', textAlign: 'center', padding: '16px 0' }}>
            Nenhuma task ativa. 🎉
          </p>
        ) : (
          active.slice(0, 10).map(t => {
            const priority = TASK_PRIORITIES.find(p => p.id === t.priority);
            const isOverdue = t.deadline && differenceInDays(now, new Date(t.deadline)) > 0;
            return (
              <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                    {t.isRework && <span style={{ fontSize: 9, color: 'var(--amber)', fontFamily: 'var(--fm)', fontWeight: 700 }}>🔄 AJUSTE</span>}
                    <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</p>
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--muted)' }}>{t.clientName}</p>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {priority && (
                    <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10, background: `color-mix(in srgb, ${priority.color} 8%, transparent)`, color: priority.color, fontFamily: 'var(--fm)' }}>
                      {priority.label}
                    </span>
                  )}
                  {isOverdue && <span style={{ fontSize: 10, color: 'var(--neon)', fontWeight: 700, fontFamily: 'var(--fm)' }}>ATRASADA</span>}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default function GenericSectorDashboard({ sectorId }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { clients, marcarEntrega } = useClients();
  const { collaborators } = useCollaborators();
  const {
    tasks, loading: loadingTasks,
    createTask, moveToProduction, moveToApproval,
    approveTask, rejectTask, addComment, updateLinks, deleteTask, changeDeadline,
  } = useTasks();
  const { requests, markSeen, addReply } = useRequests();

  const [page, setPage] = useState('overview');
  const temEntregas = ENTREGA_SECTORS.includes(sectorId);
  // Quem produz só marca entregas — escopo e cadastro são da CS.
  const acoesEntregas = acoesDeEntregas({ marcarEntrega }, user?.name, toast, { soMarcar: true });

  // `naCarteira`: o cliente entra na carteira na indicação do líder,
  // sem esperar a call de onboarding. Responsável em array porque o
  // admin salva lista, e clientes antigos não têm o campo `active`.
  const myClients = clients.filter(
    c => naCarteira(c) && asArray(c.responsibles?.[sectorId]).includes(user?.name)
  );

  const myTasks = tasks.filter(
    t => t.responsibleName === user?.name || t.requestedBy === user?.name
  );
  const pendingApproval = myTasks.filter(
    t => t.status === 'approval' && t.responsibleName === user?.name
  ).length;

  const handleCreateTask = async (data) => {
    const res = await createTask(data);
    if (res.success) toast('Task criada!');
    else toast(res.error, 'e');
    return res;
  };

  // O CS tem painéis próprios; aqui fica só o setor de produção.
  const hideTasks = sectorId === 'cs';
  const showOnboarding = sectorId !== 'cs';
  // Badge: clientes esperando a indicação de um setor que ESTA pessoa
  // lidera, mais os clientes em onboarding onde ela é responsável.
  const meuNome = user?.name;
  const lidero = Array.isArray(user?.leaderOf) ? user.leaderOf : [];
  const souResp = (c) => Object.values(c.responsibles || {}).some(v => (Array.isArray(v) ? v : v ? [v] : []).includes(meuNome));
  // A call de onboarding pode ser marcada com o staffing ainda aberto,
  // então as duas condições valem ao mesmo tempo para o mesmo cliente.
  const onboardingCount = clients.filter(c => {
    // Kick Off também conta: a primeira indicação já está liberada
    // nele. Exige setor vazio até para o admin — no Kick Off há cliente
    // com o quadro inteiro já preenchido (ex.: só TikTok Shop).
    const liderPendente = aceitaIndicacao(c)
      && (c.staffing?.sectors || []).some(sid => (user?.isAdmin || lidero.includes(sid)) && !(Array.isArray(c.responsibles?.[sid]) ? c.responsibles[sid].length : !!c.responsibles?.[sid]));
    const agendadoMeu = c.active !== false && c.kickoff?.pending && (user?.isAdmin || souResp(c));
    // Cliente da base que ficou sem ninguém num setor que eu lidero.
    const vagaMinha = vagasAbertas(c).some(v => user?.isAdmin || lidero.includes(v.sector));
    return liderPendente || agendadoMeu || vagaMinha;
  }).length;
  // Reporte da CS: só setores de produção recebem solicitação.
  const showRequests = showOnboarding;
  const openRequests = requests.filter(r => r.toName === user?.name && r.status === 'open').length;

  const NAV = [
    { key: 'overview', label: 'Visão Geral', icon: LayoutDashboard, badge: 0 },
    ...(hideTasks ? [] : [{ key: 'kanban', label: 'Tasks', icon: Kanban, badge: pendingApproval, badgeDanger: pendingApproval > 0 }]),
    ...(showRequests ? [{ key: 'requests', label: 'Reporte da CS', icon: MessageSquare, badge: openRequests, badgeDanger: openRequests > 0 }] : []),
    ...(showOnboarding ? [{ key: 'onboarding', label: 'Onboarding de Clientes', icon: ClipboardList, badge: onboardingCount, badgeDanger: onboardingCount > 0 }] : []),
    ...(temEntregas ? [{ key: 'entregas', label: 'Entregas do Mês', icon: ListChecks }] : []),
    { key: 'agenda',   label: 'Agenda',       icon: Calendar },
  ];

  return (
    <AppShell sectorId={sectorId} navItems={NAV} activeKey={page} onNav={setPage}>
        {loadingTasks ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '60vh' }}>
            <div className="spinner" style={{ width: 36, height: 36 }} />
          </div>
        ) : page === 'overview' ? (
          <GenericOverview myTasks={myTasks} sectorId={sectorId} />
        ) : page === 'requests' && showRequests ? (
          <RequestsInbox
            requests={requests}
            currentUser={user?.name}
            currentUserSector={sectorId}
            accent={SECTORS[sectorId]?.color || 'var(--neon)'}
            onMarkSeen={markSeen}
            onReply={addReply}
            toast={toast}
          />
        ) : page === 'onboarding' && showOnboarding ? (
          <OnboardingBoard sectorId={sectorId} />
        ) : page === 'entregas' && temEntregas ? (
          <EntregasSetor clients={clients} sectorId={sectorId} me={user?.name} acoes={acoesEntregas} />
        ) : page === 'agenda' ? (
          <AgendaView />
        ) : (page === 'kanban' && !hideTasks) ? (
          <TaskKanban
            tasks={tasks}
            clients={myClients}
            allClients={clients}
            collaborators={collaborators}
            currentUser={user?.name}
            currentUserSector={sectorId}
            onCreateTask={handleCreateTask}
            onMoveToProduction={moveToProduction}
            onMoveToApproval={moveToApproval}
            onApprove={approveTask}
            onReject={rejectTask}
            onAddComment={addComment}
            onUpdateLinks={updateLinks}
            onChangeDeadline={changeDeadline}
            onDelete={deleteTask}
          />
        ) : (
          <GenericOverview myTasks={myTasks} sectorId={sectorId} />
        )}
    </AppShell>
  );
}
