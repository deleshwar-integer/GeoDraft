import type { FastifyReply, FastifyRequest } from 'fastify';

/** The browser takes a __Host- cookie only over HTTPS, and only from this exact address. */
export const SESSION_COOKIES = {
  session: (secure: boolean) => secure ? '__Host-geodraft_session' : 'geodraft_session',
  attempt: (secure: boolean) => secure ? '__Host-geodraft_login' : 'geodraft_login',
};

export function readCookie(request: FastifyRequest, name: string): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Scripts cannot read it, and other websites cannot send it along with a change. The value must be URL-safe. */
export function writeCookie(reply: FastifyReply, name: string, value: string, maxAgeSeconds: number, secure: boolean) {
  const cookie = `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const others = reply.getHeader('set-cookie');
  reply.header('set-cookie', [...(Array.isArray(others) ? others : others ? [String(others)] : []), cookie]);
}
