import React, { useMemo, useState } from 'react';
import ReactDOM from 'react-dom';
import { UserPlus, Clock, RefreshCw, UserX } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useClients } from '../../hooks/useClients';
import { useCollaborators } from '../../hooks/useCollaborators';
import { useToast } from '../shared/Toast';
import { SECTORS, STAFFING_ALERT_DAYS, stageOf, CLIENT_STAGES, onboardingAgendado, temTiktokShop, aceitaIndicacao } from '../../lib/firebase';
import { SeloTiktokShop } from '../shared/ui';
import { vagasAbertas } from '../../lib/responsaveis';
import StaffingModal from './StaffingModal';
import ClientOnboardingModal from './ClientOnboardingModal';
import {
  CARD, GRID, Tag, Empty, ConfirmModal, ScheduleModal,
  fmtDate, fmtDateTime, toLocalInput, BTN_PRIMARY, BTN_CANCEL, BTN_GREEN,
} from './ui';

const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const RECENT_DAYS = 30;
// Enquanto o cliente está numa destas etapas, a indicação ainda pode
// ser trocada pelo próprio líder.
const EM_FLUXO = ['kickoff', 'staffing', 'onboarding'];
const KICKOFF_COLOR = 'var(--purple)';

// Logo do TikTok Shop abaixo do nome, em todos os cards: o líder
// bate o olho e já sabe que o projeto envolve TikTok Shop na hora de
// indicar o time. A borda do card continua com a cor do estado (atraso,
// aguardando, agendado) — aqui ela é a informação principal.
function LogoTiktok({ client }) {
  if (!temTiktokShop(client)) return null;
  return <SeloTiktokShop altura={16} style={{ display: 'block', marginTop: 8 }} />;
}

/*
 * ONBOARDING DE CLIENTES — a mesma tela para todo mundo, mudando só
 * o que cada pessoa enxerga:
 *
 *  0. "Clientes sem responsável" — clientes que perderam a pessoa de
 *     um setor desta pessoa porque ela foi excluída do app. O líder
 *     indica outra pessoa ou dispensa a vaga (serviço encerrado).
 *
 *  1. "Aguardando sua indicação" — aparece para quem LIDERA algum
 *     setor (`leaderOf`) e para o admin. Lista os clientes em Kick Off
 *     ou staffing que ainda não têm responsável no setor dessa pessoa
 *     (`aceitaIndicacao`). É aqui que o quadro é fechado e o cliente
 *     entra na base.
 *
 *  1b. "Suas indicações" — clientes ainda em fluxo em que o setor
 *     dessa pessoa JÁ tem responsável. Serve para trocar quem pega o
 *     cliente antes de o trabalho começar, sem depender do admin.
 *
 *  2. "Onboarding em andamento" — clientes ativos com a call de
 *     onboarding pendente, em que a pessoa é responsável. Mostra a
 *     data e hora quando o CS Operacional agenda, e "aguardando
 *     agendamento" no intervalo entre a ativação e o agendamento.
 *
 *  3. "Entraram recentemente" — quem já fez a call nos últimos 30
 *     dias, como contexto.
 *
 * O admin vê tudo, de todos os setores.
 */
export default function OnboardingBoard({ sectorId, isAdminView = false }) {
  const { user } = useAuth();
  const {
    clients, setSectorResponsibles, pendingSectorsOf, dispensarVaga,
    scheduleKickoffCall, cancelKickoffCall, confirmKickoffCall,
  } = useClients();
  const { collaborators } = useCollaborators();
  const { toast } = useToast();

  const [staffingTarget, setStaffingTarget] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [kickoffSchedule, setKickoffSchedule] = useState(null);
  const [kickoffCancel, setKickoffCancel] = useState(null);
  const [vagaDispensar, setVagaDispensar] = useState(null);

  const me = user?.name;
  const isAdmin = isAdminView || !!user?.isAdmin;
  const color = SECTORS[sectorId]?.color || 'var(--neon)';

  // Setores que esta pessoa pode preencher. Admin destrava todos.
  const mySectors = useMemo(() => {
    if (isAdmin) return Object.keys(SECTORS);
    return asArray(user?.leaderOf);
  }, [isAdmin, user]);

  // 0. Clientes que ficaram sem ninguém num setor meu porque a pessoa
  //    saiu do app. Vem antes de tudo: é cliente sem quem produza.
  const semResponsavel = useMemo(() => {
    if (!mySectors.length) return [];
    return clients
      .map(c => ({ client: c, vagas: vagasAbertas(c).filter(v => mySectors.includes(v.sector)) }))
      .filter(x => x.vagas.length > 0)
      .sort((a, b) => (a.client.name || '').localeCompare(b.client.name || '', 'pt-BR'));
  }, [clients, mySectors]);

  // 1. Clientes em Kick Off ou staffing esperando algum setor meu.
  const aguardando = useMemo(() => {
    if (!mySectors.length) return [];
    return clients
      .filter(aceitaIndicacao)
      .map(c => ({ client: c, pendentes: pendingSectorsOf(c).filter(s => mySectors.includes(s)) }))
      .filter(x => x.pendentes.length > 0)
      .sort((a, b) => new Date(a.client.staffing?.startedAt || 0) - new Date(b.client.staffing?.startedAt || 0));
  }, [clients, mySectors, pendingSectorsOf]);

  // 1b. Clientes em fluxo (Kick Off, staffing, onboarding) em que
  //     algum setor meu já está preenchido. É onde a indicação pode
  //     ser trocada — depois da call de onboarding o cliente entra na
  //     rotina e a troca passa a ser assunto do admin, no cadastro.
  const minhasIndicacoes = useMemo(() => {
    if (!mySectors.length) return [];
    return clients
      .filter(c => EM_FLUXO.includes(stageOf(c)))
      .map(c => ({
        client: c,
        setores: mySectors.filter(s => asArray(c.responsibles?.[s]).length > 0),
      }))
      .filter(x => x.setores.length > 0)
      .sort((a, b) => (a.client.name || '').localeCompare(b.client.name || '', 'pt-BR'));
  }, [clients, mySectors]);

  // Sou responsável por este cliente em algum setor?
  const souResponsavel = (c) => Object.values(c.responsibles || {}).some(v => asArray(v).includes(me));

  // 2. Clientes com a call de onboarding JÁ AGENDADA. Antes disso o
  //    cliente grava `active: false` e nem aparece aqui — é o que
  //    garante que o time só o conhece quando há data marcada. A call
  //    pode ser marcada com o staffing ainda aberto, por isso vale
  //    `onboardingAgendado` e não o estágio.
  const emOnboarding = useMemo(() => clients
    .filter(c => c.active !== false && onboardingAgendado(c))
    .filter(c => isAdmin || souResponsavel(c))
    .sort((a, b) => {
      const aa = a.kickoff?.at ? new Date(a.kickoff.at).getTime() : Infinity;
      const bb = b.kickoff?.at ? new Date(b.kickoff.at).getTime() : Infinity;
      return aa - bb;
    }),
    [clients, isAdmin, me]); // eslint-disable-line react-hooks/exhaustive-deps

  // 3. Quem fez a call recentemente.
  const recentes = useMemo(() => {
    const cutoff = Date.now() - RECENT_DAYS * 86400000;
    return clients.filter(c => {
      if (c.active === false || stageOf(c) !== 'live') return false;
      if (!isAdmin && !souResponsavel(c)) return false;
      const at = c.kickoff?.confirmedAt;
      return at ? new Date(at).getTime() >= cutoff : false;
    });
  }, [clients, isAdmin, me]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clientes com o quadro fechado esperando o Kick Off. Só o admin vê
  // — para os setores esse cliente ainda não existe.
  const emKickoff = useMemo(() => {
    if (!isAdmin) return [];
    return clients
      .filter(c => stageOf(c) === 'kickoff')
      .sort((a, b) => {
        const aa = a.kickoffCall?.at ? new Date(a.kickoffCall.at).getTime() : Infinity;
        const bb = b.kickoffCall?.at ? new Date(b.kickoffCall.at).getTime() : Infinity;
        return aa - bb;
      });
  }, [clients, isAdmin]);

  const openClient = openId ? clients.find(c => c.id === openId) || null : null;
  const vazio = aguardando.length === 0 && emKickoff.length === 0 && emOnboarding.length === 0
    && recentes.length === 0 && minhasIndicacoes.length === 0 && semResponsavel.length === 0;

  return (
    <div className="fade-up">
      <div style={{ marginBottom: 22 }}>
        <h1 style={{ fontSize: 21, fontWeight: 500, color: 'var(--text)', letterSpacing: '-.01em', marginBottom: 4 }}>Onboarding de Clientes</h1>
        <p style={{ fontSize: 13, color: 'var(--muted)' }}>
          Clientes novos entrando na agência. Leia o briefing antes de começar a produzir.
        </p>
      </div>

      {vazio && (
        <Empty msg="Nenhum cliente em onboarding agora. ✨" />
      )}

      {/* 0. Setor que ficou vazio com a saída de alguém */}
      {semResponsavel.length > 0 && (
        <Bloco
          title="Clientes sem responsável"
          sub="Quem cuidava destes clientes saiu do app. Indique outra pessoa, ou dispense a vaga se o serviço daquele setor acabou."
          color="var(--red)"
        >
          <div style={GRID}>
            {semResponsavel.map(({ client, vagas }) => (
              <VagaCard
                key={client.id}
                client={client}
                vagas={vagas}
                onOpen={() => setStaffingTarget({ client, sectors: vagas.map(v => v.sector) })}
                onDispensar={(sector) => setVagaDispensar({ client, sector })}
              />
            ))}
          </div>
        </Bloco>
      )}

      {/* 1. Staffing */}
      {aguardando.length > 0 && (
        <Bloco
          title="Aguardando sua indicação"
          sub="Escolha quem fica responsável por estes clientes. O cliente só entra na base quando todos os setores forem preenchidos."
          color="var(--amber)"
        >
          <div style={GRID}>
            {aguardando.map(({ client, pendentes }) => (
              <StaffingCard
                key={client.id}
                client={client}
                pendentes={pendentes}
                todosPendentes={pendingSectorsOf(client)}
                onOpen={() => setStaffingTarget({ client, sectors: pendentes })}
              />
            ))}
          </div>
        </Bloco>
      )}

      {/* 1b. Trocar indicação já feita */}
      {minhasIndicacoes.length > 0 && (
        <Bloco
          title="Suas indicações"
          sub="Clientes que ainda não começaram. Dá para trocar quem fica responsável enquanto o onboarding não é realizado."
          color="var(--blue)"
        >
          <div style={GRID}>
            {minhasIndicacoes.map(({ client, setores }) => (
              <IndicacaoCard
                key={client.id}
                client={client}
                setores={setores}
                onOpen={() => setStaffingTarget({ client, sectors: setores })}
              />
            ))}
          </div>
        </Bloco>
      )}

      {/* 2. Kick Off — só o admin, para destravar na ausência da CS */}
      {isAdmin && emKickoff.length > 0 && (
        <Bloco
          title="Aguardando Kick Off"
          sub="Recém-cadastrados, esperando a CS marcar a call. Você pode agendar por ela se for preciso."
          color={KICKOFF_COLOR}
        >
          <div style={GRID}>
            {emKickoff.map(c => (
              <AdminKickoffCard
                key={c.id}
                client={c}
                onOpen={() => setOpenId(c.id)}
                onSchedule={() => setKickoffSchedule(c)}
                onCancel={() => setKickoffCancel(c)}
                onConfirm={async () => {
                  const r = await confirmKickoffCall(c.id, me);
                  if (r.success) toast(`Kick Off de ${c.name} concluído!`);
                  else toast(r.error, 'e');
                }}
              />
            ))}
          </div>
        </Bloco>
      )}

      {/* 3. Em onboarding */}
      {emOnboarding.length > 0 && (
        <Bloco
          title="Onboarding em andamento"
          sub="Call de onboarding marcada. Leia o briefing antes da reunião."
          color={color}
        >
          <div style={GRID}>
            {emOnboarding.map(c => (
              <OnboardingCard key={c.id} client={c} color={color} onOpen={() => setOpenId(c.id)} />
            ))}
          </div>
        </Bloco>
      )}

      {/* 3. Recentes */}
      {recentes.length > 0 && (
        <Bloco
          title="Entraram recentemente"
          sub={`Clientes que fizeram a call de onboarding nos últimos ${RECENT_DAYS} dias.`}
          color="var(--green)"
        >
          <div style={GRID}>
            {recentes.map(c => (
              <RecenteCard key={c.id} client={c} onOpen={() => setOpenId(c.id)} />
            ))}
          </div>
        </Bloco>
      )}

      {staffingTarget && (
        <StaffingModal
          client={clients.find(c => c.id === staffingTarget.client.id) || staffingTarget.client}
          sectors={staffingTarget.sectors}
          collaborators={collaborators}
          toast={toast}
          onClose={() => setStaffingTarget(null)}
          onConfirm={(sector, nomes, opts) => setSectorResponsibles(staffingTarget.client.id, sector, nomes, me, opts)}
        />
      )}

      {openClient && (
        <ClientOnboardingModal
          client={openClient}
          onClose={() => setOpenId(null)}
          onScheduleKickoff={isAdmin && stageOf(openClient) === 'kickoff'
            ? () => { setKickoffSchedule(openClient); setOpenId(null); }
            : undefined}
          onCancelKickoff={isAdmin && stageOf(openClient) === 'kickoff' && openClient.kickoffCall?.at
            ? () => { setKickoffCancel(openClient); setOpenId(null); }
            : undefined}
          onConfirmKickoffCall={isAdmin && stageOf(openClient) === 'kickoff' && openClient.kickoffCall?.at
            ? async () => {
              const r = await confirmKickoffCall(openClient.id, me);
              if (r.success) toast(`Kick Off de ${openClient.name} concluído!`);
              else toast(r.error, 'e');
              setOpenId(null);
            }
            : undefined}
        />
      )}

      {vagaDispensar && (
        <ConfirmModal
          title="Dispensar vaga"
          text={`${vagaDispensar.client.name} continua sem ninguém em ${SECTORS[vagaDispensar.sector]?.label || vagaDispensar.sector} e sai desta lista. Use quando o cliente não tem mais esse serviço.`}
          confirmLabel="Dispensar"
          onClose={() => setVagaDispensar(null)}
          onConfirm={async () => {
            const r = await dispensarVaga(vagaDispensar.client.id, vagaDispensar.sector);
            if (r.success) toast('Vaga dispensada.');
            else toast(r.error, 'e');
            setVagaDispensar(null);
          }}
        />
      )}

      {kickoffSchedule && ReactDOM.createPortal(
        <ScheduleModal
          title={kickoffSchedule.kickoffCall?.at ? 'Reagendar Kick Off' : 'Agendar Kick Off'}
          subtitle={`Call de Kick Off com ${kickoffSchedule.name}, conduzida pela CS.`}
          initialAt={toLocalInput(kickoffSchedule.kickoffCall?.at)}
          initialLink={kickoffSchedule.kickoffCall?.meetLink || ''}
          confirmLabel={kickoffSchedule.kickoffCall?.at ? 'Reagendar' : 'Agendar call'}
          onClose={() => setKickoffSchedule(null)}
          onConfirm={async (at, link) => {
            const r = await scheduleKickoffCall(kickoffSchedule.id, me, at, link);
            if (r.success) toast('Kick Off agendado!');
            else toast(r.error, 'e');
            setKickoffSchedule(null);
          }}
        />, document.body)}

      {kickoffCancel && ReactDOM.createPortal(
        <ConfirmModal
          title="Cancelar agendamento"
          text={`Desmarcar a call de Kick Off de ${kickoffCancel.name}? O cliente volta para "aguardando agendamento".`}
          confirmLabel="Desmarcar call"
          onClose={() => setKickoffCancel(null)}
          onConfirm={async () => {
            const r = await cancelKickoffCall(kickoffCancel.id);
            if (r.success) toast('Agendamento desmarcado.');
            else toast(r.error, 'e');
            setKickoffCancel(null);
          }}
        />, document.body)}
    </div>
  );
}

// ── Card de Kick Off na visão do admin ─────────────────────────
function AdminKickoffCard({ client, onOpen, onSchedule, onCancel, onConfirm }) {
  const call = client.kickoffCall || {};
  const agendada = !!call.at;
  const passou = agendada && new Date(call.at) < new Date();

  return (
    <div style={{ ...CARD, border: `1px solid ${agendada ? (passou ? 'var(--amber-b)' : `color-mix(in srgb, ${KICKOFF_COLOR} 25%, transparent)`) : 'var(--border)'}` }}>
      <button onClick={onOpen} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', width: '100%', cursor: 'pointer' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
          <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)' }}>{client.name}</p>
          {agendada
            ? <Tag text={passou ? 'CALL PASSOU' : 'AGENDADO'} color={passou ? 'var(--amber)' : KICKOFF_COLOR} />
            : <Tag text="SEM AGENDA" color="var(--muted)" />}
        </div>
        <LogoTiktok client={client} />
        {agendada && (
          <p style={{ fontSize: 13, fontWeight: 700, color: passou ? 'var(--amber)' : KICKOFF_COLOR, fontFamily: 'var(--fm)', marginTop: 10 }}>
            📅 {fmtDateTime(call.at)}
          </p>
        )}
      </button>
      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <button style={{ ...BTN_PRIMARY, flex: 1 }} onClick={onSchedule}>
          {agendada ? 'Reagendar' : 'Agendar call'}
        </button>
        {agendada && <button style={BTN_CANCEL} onClick={onCancel}>Desmarcar</button>}
        {agendada && (
          <button style={{ ...BTN_GREEN, width: '100%' }} onClick={onConfirm}>✓ Kick Off realizado</button>
        )}
      </div>
    </div>
  );
}

function Bloco({ title, sub, color, children }) {
  return (
    <div style={{ marginBottom: 30 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ width: 3, height: 15, background: color, borderRadius: 2 }} />
        <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>{title}</h2>
      </div>
      <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14, lineHeight: 1.5 }}>{sub}</p>
      {children}
    </div>
  );
}

// ── Card do setor que ficou vazio (vaga) ───────────────────────
function VagaCard({ client, vagas, onOpen, onDispensar }) {
  return (
    <div style={{ ...CARD, border: '1px solid color-mix(in srgb, var(--red) 35%, transparent)' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{client.name}</h3>
        <Tag text="SEM RESPONSÁVEL" color="var(--red)" />
      </div>
      <LogoTiktok client={client} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        {vagas.map(v => {
          const s = SECTORS[v.sector] || { label: v.sector, color: 'var(--muted)' };
          return (
            <div key={v.sector} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <p style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.45, display: 'flex', alignItems: 'center', gap: 6 }}>
                <UserX size={13} color="var(--dim)" />
                <span style={{ color: s.color, fontWeight: 600 }}>{s.label}</span>
                <span style={{ color: 'var(--muted)' }}>
                  {v.saiu.length ? `· era ${v.saiu.join(', ')}` : ''}{v.desde ? ` · desde ${fmtDate(v.desde)}` : ''}
                </span>
              </p>
              <button
                type="button"
                onClick={() => onDispensar(v.sector)}
                style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 11, cursor: 'pointer', textDecoration: 'underline', flexShrink: 0 }}
              >
                Dispensar
              </button>
            </div>
          );
        })}
      </div>

      <button onClick={onOpen} style={{ ...BTN_PRIMARY, width: '100%', marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}>
        <UserPlus size={13} /> Indicar responsável
      </button>
    </div>
  );
}

// ── Card da indicação já feita (troca) ─────────────────────────
// Mostra quem ESTÁ no cliente hoje, por setor desta pessoa, e abre o
// mesmo modal da indicação — só que com a lista já marcada.
function IndicacaoCard({ client, setores, onOpen }) {
  const estagio = stageOf(client);
  const estagioInfo = CLIENT_STAGES[estagio];

  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{client.name}</h3>
        {estagioInfo && <Tag text={estagioInfo.label} color={estagioInfo.color} />}
      </div>
      <LogoTiktok client={client} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 10 }}>
        {setores.map(sid => {
          const s = SECTORS[sid] || { label: sid, color: 'var(--muted)', emoji: '📦' };
          const nomes = asArray(client.responsibles?.[sid]);
          return (
            <p key={sid} style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.45 }}>
              <span style={{ color: s.color, fontWeight: 600 }}>{s.emoji} {s.label}:</span> {nomes.join(', ')}
              {sid === 'design' && client.idv?.responsible && (
                <span style={{ color: 'var(--muted)' }}> · ID Visual: {client.idv.responsible}</span>
              )}
            </p>
          );
        })}
      </div>

      <button onClick={onOpen} style={{ ...BTN_PRIMARY, width: '100%', marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}>
        <RefreshCw size={13} /> Trocar responsável
      </button>
    </div>
  );
}

// ── Card do staffing (visão do líder) ──────────────────────────
function StaffingCard({ client, pendentes, todosPendentes, onOpen }) {
  const contrato = client.contrato || {};
  const dias = client.staffing?.startedAt
    ? Math.floor((Date.now() - new Date(client.staffing.startedAt).getTime()) / 86400000)
    : null;
  const atrasado = dias != null && dias >= STAFFING_ALERT_DAYS;
  const definidos = Object.entries(client.responsibles || {})
    .map(([sid, v]) => [sid, asArray(v)])
    .filter(([, nomes]) => nomes.length > 0);

  return (
    <div style={{ ...CARD, border: `1px solid ${atrasado ? 'var(--neon-border)' : 'var(--amber-b)'}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)' }}>{client.name}</p>
        <Tag text="AGUARDANDO VOCÊ" color="var(--amber)" />
      </div>
      <LogoTiktok client={client} />

      {contrato.contactName && <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>👤 {contrato.contactName}</p>}
      {/* Indicação liberada já no Kick Off: o aviso só situa o líder
          de que a call com o cliente ainda não aconteceu. */}
      {stageOf(client) === 'kickoff' && (
        <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6 }}>Kick Off ainda não realizado</p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 10 }}>
        {pendentes.map(sid => (
          <Tag key={sid} text={`${SECTORS[sid]?.emoji || ''} ${SECTORS[sid]?.label || sid}`} color={SECTORS[sid]?.color || 'var(--muted)'} />
        ))}
      </div>

      {todosPendentes.length > pendentes.length && (
        <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
          Outros setores também pendentes: {todosPendentes.filter(s => !pendentes.includes(s)).map(s => SECTORS[s]?.label || s).join(', ')}
        </p>
      )}

      {/* Quem os outros líderes já escolheram. Ajuda a montar o time
          olhando o conjunto (ex.: não colocar duas pessoas novatas no
          mesmo cliente) em vez de cada setor decidir no escuro. */}
      {definidos.length > 0 && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <p style={{ fontSize: 10, letterSpacing: '.12em', color: 'var(--muted)', fontWeight: 600, fontFamily: 'var(--fm)' }}>JÁ DEFINIDOS</p>
          {definidos.map(([sid, nomes]) => (
            <p key={sid} style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.45 }}>
              <span style={{ color: SECTORS[sid]?.color || 'var(--muted)', fontWeight: 600 }}>{SECTORS[sid]?.emoji} {SECTORS[sid]?.label || sid}:</span>{' '}
              {nomes.join(', ')}
              {sid === 'design' && client.idv?.responsible && nomes.length > 1 && (
                <span style={{ color: 'var(--muted)' }}> · ID Visual: {client.idv.responsible}</span>
              )}
            </p>
          ))}
        </div>
      )}

      {dias != null && (
        <p style={{ fontSize: 11, color: atrasado ? 'var(--neon)' : 'var(--dim)', fontFamily: 'var(--fm)', marginTop: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
          <Clock size={11} /> cadastrado há {dias} dia{dias !== 1 ? 's' : ''}
        </p>
      )}

      <button
        onClick={onOpen}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, width: '100%', marginTop: 14, padding: '11px', borderRadius: 10, border: 'none', background: 'var(--grad)', color: 'var(--on)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
      >
        <UserPlus size={14} /> Indicar responsáveis
      </button>
    </div>
  );
}

// ── Card do cliente em onboarding ──────────────────────────────
function OnboardingCard({ client, color, onOpen }) {
  const contrato = client.contrato || {};
  const at = client.kickoff?.at;
  const when = at ? new Date(at) : null;
  const passou = when && when < new Date();
  const servicos = contrato.servicos || client.services || [];

  return (
    <button
      onClick={onOpen}
      style={{ ...CARD, textAlign: 'left', width: '100%', cursor: 'pointer', border: `1px solid ${at ? (passou ? 'var(--amber-b)' : `color-mix(in srgb, ${color} 25%, transparent)`) : 'var(--border)'}` }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)' }}>{client.name}</p>
        {at
          ? <Tag text={passou ? 'CALL PASSOU' : 'AGENDADO'} color={passou ? 'var(--amber)' : color} />
          : <Tag text="AGUARDANDO AGENDAMENTO" color="var(--muted)" />}
      </div>
      <LogoTiktok client={client} />

      {at ? (
        <p style={{ fontSize: 13, fontWeight: 700, color: passou ? 'var(--amber)' : color, fontFamily: 'var(--fm)', marginTop: 10 }}>
          📅 {fmtDateTime(at)}
        </p>
      ) : (
        <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10, lineHeight: 1.5 }}>
          Aguardando a CS Operacional definir data e hora da call.
        </p>
      )}

      {contrato.contactName && <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 8 }}>👤 {contrato.contactName}</p>}

      {servicos.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 10 }}>
          {servicos.map((s, i) => (
            <span key={i} style={{ fontSize: 10, fontWeight: 600, padding: '2px 7px', borderRadius: 8, background: 'var(--surface)', color: 'var(--muted)', fontFamily: 'var(--fm)' }}>
              {s.label || s}
            </span>
          ))}
        </div>
      )}

      <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 12 }}>Abrir para ver o briefing completo →</p>
    </button>
  );
}

// ── Card de quem já entrou ─────────────────────────────────────
function RecenteCard({ client, onOpen }) {
  const contrato = client.contrato || {};
  return (
    <button
      onClick={onOpen}
      style={{ ...CARD, textAlign: 'left', width: '100%', cursor: 'pointer', border: '1px solid var(--green-b)' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{client.name}</p>
        <Tag text="ATIVO" color="var(--green)" />
      </div>
      <LogoTiktok client={client} />
      {contrato.contactName && <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>👤 {contrato.contactName}</p>}
      {client.kickoff?.confirmedAt && (
        <p style={{ fontSize: 10, color: 'var(--muted)', fontFamily: 'var(--fm)', marginTop: 8 }}>
          Onboarding em {fmtDate(client.kickoff.confirmedAt)}
        </p>
      )}
    </button>
  );
}
