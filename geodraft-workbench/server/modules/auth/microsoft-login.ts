import * as oidc from 'openid-client';

export interface MicrosoftSettings {
  /** The company's directory. Only its accounts can sign in. */
  issuer: URL;
  clientId: string;
  clientSecret: string;
}

/** What has to be the same when the browser comes back. It travels in a cookie that scripts cannot read. */
export interface LoginAttempt {
  state: string;
  nonce: string;
  verifier: string;
}

export interface MicrosoftAccount {
  microsoftId: string;
  email: string;
  name: string;
}

/** Sign-in with Microsoft 365 through OpenID Connect: authorization code flow with PKCE. */
export class MicrosoftLogin {
  private readonly settings: MicrosoftSettings;
  private configuration: Promise<oidc.Configuration> | null = null;

  constructor(settings: MicrosoftSettings) {
    this.settings = settings;
  }

  async start(redirectUri: string): Promise<{ url: URL; attempt: LoginAttempt }> {
    const attempt = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
    const url = oidc.buildAuthorizationUrl(await this.configure(), {
      redirect_uri: redirectUri, scope: 'openid profile', state: attempt.state, nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier), code_challenge_method: 'S256',
    });
    return { url, attempt };
  }

  /** Check the answer the browser brought back. Throws when anything about it is not right. */
  async finish(callback: URL, { state, nonce, verifier }: LoginAttempt): Promise<MicrosoftAccount> {
    const tokens = await oidc.authorizationCodeGrant(await this.configure(), callback,
      { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true });
    const { oid, preferred_username: username, name } = tokens.claims()!;
    if (typeof oid !== 'string' || typeof username !== 'string') throw new Error('Microsoft did not say whose account this is.');
    return { microsoftId: oid, email: username.toLowerCase(), name: typeof name === 'string' && name ? name : username };
  }

  /** Microsoft's addresses and keys, read once. After a failure the next sign-in reads them again. */
  private configure() {
    const { issuer, clientId, clientSecret } = this.settings;
    this.configuration ??= oidc.discovery(issuer, clientId, clientSecret, undefined,
      // Only tests have a provider without HTTPS. The configuration refuses it for a real one.
      issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch(error => {
        this.configuration = null;
        throw error;
      });
    return this.configuration;
  }
}
