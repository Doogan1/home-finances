import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Service = {
  image?: string;
  build?: { context: string; target: string };
  profiles?: string[];
  ports?: string[];
  environment?: Record<string, string>;
  command?: string[];
  volumes?: unknown[];
};
const compose = parse(readFileSync("compose.prod.yaml", "utf8")) as { services: Record<string, Service>; volumes?: unknown };
const { app, db, migrate, preflight, sync, users } = compose.services;

const APP_ENV = [
  "APP_URL",
  "AUTH_SECRET",
  "DATABASE_URL",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "OIDC_ISSUER",
  "OIDC_PROVIDER_NAME",
  "PLAID_CLIENT_ID",
  "PLAID_ENV",
  "PLAID_LIVE_OPT_IN",
  "PLAID_REDIRECT_URI",
  "PLAID_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "TOKEN_ENCRYPTION_KEY_ID",
  "TOKEN_ENCRYPTION_RETIRED_KEYS",
];

describe("compose.prod.yaml", () => {
  it("has exactly the database, the four one-off jobs and the app", () => {
    expect(Object.keys(compose.services).sort()).toEqual(["app", "db", "migrate", "preflight", "sync", "users"]);
  });

  it("gives the app only what it reads, never the owner credentials", () => {
    expect(Object.keys(app.environment ?? {}).sort()).toEqual(APP_ENV);
    expect(JSON.stringify(app)).not.toMatch(/MIGRATION_DATABASE_URL|POSTGRES_|APP_DB_PASSWORD|env_file/);
  });

  it("passes the sign-in provider settings through, empty unless prod.env sets them", () => {
    for (const name of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_PROVIDER_NAME"]) {
      expect(app.environment?.[name]).toBe("${" + name + ":-}");
    }
  });

  it("publishes the app on loopback only, and the database not at all", () => {
    expect(app.ports).toEqual(["127.0.0.1:3000:3000"]);
    expect(db.ports).toBeUndefined();
    expect(migrate.ports).toBeUndefined();
    expect(preflight.ports).toBeUndefined();
    expect(users.ports).toBeUndefined();
    expect(sync.ports).toBeUndefined();
  });

  it("builds the production and tools targets, tagged by release", () => {
    expect(app.build).toEqual({ context: ".", target: "production" });
    expect(app.image).toBe("home-finances:${RELEASE:?set by deploy/server/env.sh}");
    expect(migrate.build).toEqual({ context: ".", target: "tools" });
    expect(migrate.image).toBe("home-finances-tools:${RELEASE:?set by deploy/server/env.sh}");
  });

  it("runs migrations only when asked, with the owner credentials", () => {
    expect(migrate.profiles).toEqual(["ops"]);
    expect(Object.keys(migrate.environment ?? {}).sort()).toEqual(["APP_DB_PASSWORD", "APP_DB_USER", "MIGRATION_DATABASE_URL"]);
  });

  it("runs the pre-flight only when asked, in the tools image, with the app's own settings", () => {
    expect(preflight.profiles).toEqual(["ops"]);
    expect(preflight.build).toBeUndefined(); // the deploy builds this image for migrate
    expect(preflight.image).toBe("home-finances-tools:${RELEASE:?set by deploy/server/env.sh}");
    expect(preflight.command).toEqual(["npm", "run", "preflight"]);
    // It checks the app's database role, so it connects exactly as the app does.
    expect(preflight.environment).toEqual(app.environment);
    expect(JSON.stringify(preflight)).not.toMatch(/MIGRATION_DATABASE_URL|POSTGRES_|APP_DB_PASSWORD|env_file/);
  });

  it("runs the users command only when asked, in the tools image, with the app's settings and nothing more", () => {
    expect(users.profiles).toEqual(["ops"]);
    expect(users.build).toBeUndefined();
    expect(users.image).toBe("home-finances-tools:${RELEASE:?set by deploy/server/env.sh}");
    expect(users.command).toEqual(["npm", "run", "users", "--"]);
    expect(users.environment).toEqual(app.environment);
    expect(JSON.stringify(users)).not.toMatch(/MIGRATION_DATABASE_URL|POSTGRES_|APP_DB_PASSWORD|env_file/);
  });

  it("runs the bank sync only when asked (hf sync, the sync timer), in the tools image, with the app's settings", () => {
    expect(sync.profiles).toEqual(["ops"]);
    expect(sync.build).toBeUndefined();
    expect(sync.image).toBe("home-finances-tools:${RELEASE:?set by deploy/server/env.sh}");
    expect(sync.command).toEqual(["npm", "run", "sync", "--"]);
    expect(sync.environment).toEqual(app.environment);
    expect(JSON.stringify(sync)).not.toMatch(/MIGRATION_DATABASE_URL|POSTGRES_|APP_DB_PASSWORD|env_file/);
  });

  it("keeps the database files in the encrypted vault, and never creates the folder on demand", () => {
    expect(db.volumes).toEqual([
      {
        type: "bind",
        source: "${HF_VAULT:?set by deploy/server/env.sh}/pgdata",
        target: "/var/lib/postgresql/data",
        // A vault that is not mounted must stop the database, not leave it to
        // write real data to an empty folder on the unencrypted disk.
        bind: { create_host_path: false, selinux: "Z" },
      },
    ]);
    expect(compose.volumes).toBeUndefined();
  });

  it("mounts no host folders into the other services", () => {
    for (const service of [app, migrate, preflight, sync, users]) expect(service.volumes).toBeUndefined();
  });
});
