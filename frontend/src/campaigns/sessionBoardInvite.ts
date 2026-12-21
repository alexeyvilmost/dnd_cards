export interface SessionBoardInvite {
  id: string;
  token: string;
}

// Parsing is deliberately local. The campaigns API gets only the original session
// secret. Board access is verified by the encounters API on an explicit join.
export function isBoardID(id: string) {
  return /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
}

export function isBoardInvite({ id, token }: SessionBoardInvite) {
  return isBoardID(id) && typeof token === 'string' && token.length <= 4096 && /^v1\.[\w-]+\.[\w-]{43}$/.test(token);
}

export function parseSessionBoardInvite(hash: string): { secret: string; board?: SessionBoardInvite } | null {
  if (!hash.startsWith('#') || hash.length > 13000) return null;
  const [secret, ...parts] = hash.slice(1).split('&');
  if (!/^[\w-]{43}$/.test(secret)) return null;
  if (!parts.length) return { secret };
  if (parts.length !== 2 || !parts[0].startsWith('board=') || !parts[1].startsWith('invite=')) return null;
  try {
    const board = { id: parts[0].slice(6), token: decodeURIComponent(parts[1].slice(7)) };
    return isBoardInvite(board) ? { secret, board } : null;
  } catch {
    return null;
  }
}
