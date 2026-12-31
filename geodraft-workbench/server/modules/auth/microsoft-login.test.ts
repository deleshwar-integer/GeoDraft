import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MicrosoftLogin } from './microsoft-login.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const REDIRECT = 'http://127.0.0.1:4173/api/auth/callback';
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

let provider: Server, issuer: string;
/** What the provider puts in the token, and the nonce and challenge of the sign-in it belongs to. */
let claims: Record<string, unknown>, nonce: string, challenge: string;

beforeEach(async () => {
  provider = createServer((request, response) => {
    const send = (value: object, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (request.url === '/.well-known/openid-configuration') {
      return send({ issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/keys', id_token_signing_alg_values_supported: ['RS256'], response_types_supported: ['code'], subject_types_supported: ['pairwise'] });
    }
    if (request.url === '/keys') return send({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] });
    let body = '';
    request.on('data', part => { body += part; }).on('end', () => {
      const verifier = new URLSearchParams(body).get('code_verifier') ?? '';
      if (createHash('sha256').update(verifier).digest('base64url') !== challenge) return send({ error: 'invalid_grant' }, 400);
      const now = Math.floor(Date.now() / 1000);
      const text = `${encode({ alg: 'RS256', kid: 'k' })}.${encode({ iss: issuer, aud: 'client', sub: 's', iat: now, exp: now + 300, nonce, ...claims })}`;
      send({ access_token: 'a', token_type: 'Bearer', id_token: `${text}.${createSign('RSA-SHA256').update(text).sign(privateKey, 'base64url')}` });
    });
  });
  await new Promise<void>(done => provider.listen(0, '127.0.0.1', done));
  issuer = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  claims = { oid: 'object-1', preferred_username: 'Sara@Example.com', name: 'Sara' };
});
afterEach(() => new Promise(done => provider.close(done)));

async function signIn(change: (answer: URL) => void = () => {}) {
  const login = new MicrosoftLogin({ issuer: new URL(issuer), clientId: 'client', clientSecret: 'secret' });
  const { url, attempt } = await login.start(REDIRECT);
  nonce ||= url.searchParams.get('nonce')!;
  challenge = url.searchParams.get('code_challenge')!;
  const answer = new URL(`${REDIRECT}?code=c&state=${url.searchParams.get('state')}`);
  change(answer);
  return login.finish(answer, attempt);
}

beforeEach(() => { nonce = ''; });

it('accepts a correct sign-in', async () => {
  expect(await signIn()).toEqual({ microsoftId: 'object-1', email: 'sara@example.com', name: 'Sara' });
});
it('refuses an answer to another sign-in', async () => {
  await expect(signIn(answer => answer.searchParams.set('state', 'other'))).rejects.toThrow();
  nonce = 'other';
  await expect(signIn()).rejects.toThrow();
});
it('refuses a token for another application, from another directory, or that has expired', async () => {
  for (const wrong of [{ aud: 'other' }, { iss: 'https://login.microsoftonline.com/other/v2.0' }, { exp: 1 }]) {
    nonce = '';
    claims = { oid: 'object-1', preferred_username: 'sara@example.com', ...wrong };
    await expect(signIn()).rejects.toThrow();
  }
});
it('refuses an account without an id', async () => {
  claims = { preferred_username: 'sara@example.com' };
  await expect(signIn()).rejects.toThrow(/whose account/);
});
