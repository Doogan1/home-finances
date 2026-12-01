import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A minimal OpenID Connect issuer for tests, standing in for Tailscale's tsidp.
 * It serves discovery, a JWKS, an authorize endpoint that signs the next
 * login in without asking, and a token endpoint that checks the client secret
 * and PKCE before returning an RS256 ID token.
 *
 * Keys are made with node:crypto rather than jose so the tests do not depend
 * on a package the app only gets transitively.
 */

export type FakeIssuer = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Who /authorize signs in next; null issues a token with no email claim. */
  setNextLogin(login: string | null): void;
  /** Corrupt the signature of the next ID token. */
  tamperNextToken(): void;
  /** Replace claims in the next ID token (wrong iss, aud, an expired exp...). */
  overrideNextClaims(claims: Record<string, unknown>): void;
  /** The numeric `sub` this issuer gives a login (like tsidp's node user id). */
  subjectFor(login: string): string;
  /** A valid, signed ID token for a login, as /token would issue it. */
  mintIdToken(login: string, nonce?: string): string;
  close(): Promise<void>;
};

type PendingCode = {
  login: string | null;
  nonce: string | undefined;
  codeChallenge: string | undefined;
  redirectUri: string;
};

const KEY_ID = "fake-oidc-key";
const TOKEN_LIFETIME_SECONDS = 5 * 60;

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function signJwt(payload: Record<string, unknown>, privateKey: KeyObject): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KEY_ID }));
  const body = base64url(JSON.stringify(payload));
  const signature = sign("sha256", Buffer.from(`${header}.${body}`), privateKey);
  return `${header}.${body}.${base64url(signature)}`;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startFakeIssuer(): Promise<FakeIssuer> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KEY_ID, use: "sig", alg: "RS256" };
  const clientId = "fake-client";
  const clientSecret = randomBytes(24).toString("hex");
  const codes = new Map<string, PendingCode>();
  let nextLogin: string | null = "someone@example.test";
  let tamperNext = false;
  let nextClaims: Record<string, unknown> = {};
  let issuer = "";

  const subjectFor = (login: string) =>
    String(BigInt(`0x${createHash("sha256").update(login).digest("hex").slice(0, 12)}`));

  function idTokenFor(login: string | null, nonce: string | undefined): string {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(
      {
        iss: issuer,
        aud: clientId,
        sub: subjectFor(login ?? "no-email"),
        iat: now,
        exp: now + TOKEN_LIFETIME_SECONDS,
        ...(login === null ? {} : { email: login, email_verified: true, name: "Fake Person" }),
        ...(nonce ? { nonce } : {}),
      },
      privateKey,
    );
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => json(res, 500, { error: "server_error" }));
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", issuer);

    if (url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }

    if (url.pathname === "/jwks") return json(res, 200, { keys: [jwk] });

    if (url.pathname === "/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri");
      if (!redirectUri || url.searchParams.get("client_id") !== clientId) {
        return json(res, 400, { error: "invalid_request" });
      }
      const code = randomBytes(16).toString("hex");
      codes.set(code, {
        login: nextLogin,
        nonce: url.searchParams.get("nonce") ?? undefined,
        codeChallenge: url.searchParams.get("code_challenge") ?? undefined,
        redirectUri,
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      const state = url.searchParams.get("state");
      if (state) target.searchParams.set("state", state);
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      let id = form.get("client_id");
      let secret = form.get("client_secret");
      const basic = req.headers.authorization?.match(/^Basic (.+)$/i);
      if (basic) {
        const [user, pass] = Buffer.from(basic[1], "base64").toString("utf8").split(":");
        id = decodeURIComponent(user);
        secret = decodeURIComponent(pass ?? "");
      }
      if (id !== clientId || secret !== clientSecret) return json(res, 401, { error: "invalid_client" });

      const pending = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (!pending || form.get("redirect_uri") !== pending.redirectUri) {
        return json(res, 400, { error: "invalid_grant" });
      }
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (!pending.codeChallenge || challenge !== pending.codeChallenge) {
        return json(res, 400, { error: "invalid_grant" });
      }

      let idToken = idTokenFor(pending.login, pending.nonce);
      if (Object.keys(nextClaims).length > 0) {
        const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
        idToken = signJwt({ ...payload, ...nextClaims }, privateKey);
        nextClaims = {};
      }
      if (tamperNext) {
        tamperNext = false;
        const [h, p, s] = idToken.split(".");
        const bytes = Buffer.from(s, "base64url");
        bytes[0] ^= 0xff;
        idToken = `${h}.${p}.${base64url(bytes)}`;
      }
      return json(res, 200, {
        access_token: randomBytes(16).toString("hex"),
        token_type: "Bearer",
        expires_in: TOKEN_LIFETIME_SECONDS,
        id_token: idToken,
        scope: "openid email profile",
      });
    }

    json(res, 404, { error: "not_found" });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    setNextLogin(login) {
      nextLogin = login;
    },
    tamperNextToken() {
      tamperNext = true;
    },
    overrideNextClaims(claims) {
      nextClaims = claims;
    },
    subjectFor,
    mintIdToken: (login, nonce) => idTokenFor(login, nonce),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
