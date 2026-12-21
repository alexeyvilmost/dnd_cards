import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy, Link2, Swords } from 'lucide-react';
import { encounterInviteUrl, encountersApi } from '../battle/encountersApi';
import { useAuth } from '../contexts/AuthContext';
import { campaignsApi, invitationURL } from './api';
import { isBoardID, isBoardInvite, type SessionBoardInvite } from './sessionBoardInvite';
import type { CampaignFile } from './types';

type Props = { scope: string; file: CampaignFile; ownerId: string; encounterId: string; name: string };
type Link = { url: string; expires: number };

export default function SessionBoardInvitation({ scope, file, ownerId, encounterId, name }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<Link>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => {
      setLink(undefined);
      setError('Срок входа в бой истёк. Для просмотра сессии прежняя ссылка по-прежнему действует, если вы её не отозвали.');
    }, Math.max(0, link.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [link]);

  if (!isBoardID(encounterId) || scope !== '/c/' + file.campaign_id || file.kind !== 'session' || file.hidden) return null;

  async function generate() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setCopied(false);
    setManual(false);
    let sharing = false;
    try {
      const [session, board] = await Promise.all([campaignsApi.file(scope, file.id), encountersApi.get(encounterId)]);
      if (!mounted.current) return;
      if (session.id !== file.id || session.campaign_id !== file.campaign_id || session.kind !== 'session'
        || session.hidden || session.revision !== file.revision || session.content.phase === 'done'
        || !session.content.encounters?.includes(encounterId) || board.id !== encounterId || board.owner_user_id !== ownerId) {
        setError('Сессия или доступ к бою изменились. Обновите страницу и проверьте привязку.');
        return;
      }
      // Issue the short-lived invitation first. If this fails we have not
      // opened a persistent session link. Never expose a partial result.
      const invite = await encountersApi.issueInvite(encounterId);
      if (!mounted.current) return;
      const expires = Date.parse(invite.expires_at);
      if (!isBoardInvite({ id: encounterId, token: invite.token }) || !(expires > Date.now())) {
        setError('Не удалось получить действующее приглашение в бой.');
        return;
      }
      sharing = true;
      const sessionLink = await campaignsApi.share(scope, file.id);
      if (!mounted.current) return;
      const url = invitationURL(window.location.origin, sessionLink.token)
        + '&board=' + encounterId + '&invite=' + encodeURIComponent(invite.token);
      setLink({ url, expires });
    } catch {
      setError(sharing
        ? 'Общая ссылка не получена. Ссылка на сессию могла быть создана. Проверьте доступ к сессии.'
        : 'Не удалось подготовить приглашение. Проверьте доступ к сессии и бою.');
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function copy(value: Link) {
    if (Date.now() >= value.expires) return;
    try {
      await navigator.clipboard.writeText(value.url);
      setCopied(true);
      setManual(false);
    } catch {
      setManual(true);
    }
  }

  if (!open) return <button type="button" className="campaign-session-invite-trigger" onClick={() => setOpen(true)}
    aria-label={'Пригласить в сессию и бой · ' + name}><Link2 size={15} />Пригласить в сессию и бой</button>;
  return <div className="campaign-session-invite" role="group" aria-label={'Приглашение · ' + name}>
    <strong>Сессия «{file.name}» и бой «{name}»</strong>
    <p>Любой со ссылкой увидит материалы для игроков и общие броски. Карты откроются с обычным туманом сессии.</p>
    <p>В течение 15 минут любой вошедший в аккаунт сможет присоединиться к бою. Участие сохранится и после этого.</p>
    <p>Доступы независимы. Отзыв ссылки на сессию не закроет вход в бой. Доступ игрока к бою отзывается на самой доске.</p>
    {error && <p role="alert">{error}</p>}
    {link && <>
      <p role="status">{copied && 'Ссылка скопирована. '}Вход в бой до {new Date(link.expires).toLocaleTimeString('ru-RU')}.</p>
      {manual && <label>Скопируйте общую ссылку вручную
        <input readOnly autoComplete="off" spellCheck={false} value={link.url} onFocus={event => event.target.select()} />
      </label>}
    </>}
    <div>
      {link
        ? <button type="button" className="campaign-primary" onClick={() => void copy(link)}><Copy size={15} />Скопировать ссылку</button>
        : <button type="button" className="campaign-primary" disabled={busy} onClick={() => void generate()}>
          {busy ? 'Создаём…' : 'Создать общую ссылку'}
        </button>}
      <button type="button" disabled={busy} onClick={() => { setOpen(false); setLink(undefined); setError(''); }}>
        {link ? 'Закрыть' : 'Отмена'}
      </button>
    </div>
  </div>;
}

export function GuestBoardLink({ board }: { board: SessionBoardInvite }) {
  const { user, isLoading } = useAuth();
  if (!isBoardInvite(board) || isLoading) return null;
  return <section className="campaign-session-block">
    <h2><Swords size={19} />Приглашение в бой</h2>
    {user?.id ? <>
      <p>При переходе на доску вы станете участником боя. Приглашение действует 15 минут с момента создания.</p>
      <a href={encounterInviteUrl(board.id, board.token)} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        Войти в бой<ArrowUpRight size={15} />
      </a>
    </> : <>
      <p>Для участия войдите в аккаунт в новой вкладке, затем обновите эту страницу. Приглашение действует 15 минут.</p>
      <a href="/login" target="_blank" rel="noopener noreferrer">Войти в аккаунт<ArrowUpRight size={15} /></a>
    </>}
  </section>;
}
