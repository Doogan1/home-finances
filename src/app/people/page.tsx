import type { Metadata } from "next";
import { Suspense } from "react";
import { requireHouseholdOrRedirect } from "@/lib/auth/household";
import { listPeople } from "@/lib/data/people";
import { getDb } from "@/lib/db";

export const metadata: Metadata = { title: "People · Home Finances" };

const ROLE_LABELS = { OWNER: "Owner", MEMBER: "Member" } as const;

// Read-only on purpose: adding people and linking logins changes who can see
// the household's money, so it stays a deliberate step on the server.
export default function PeoplePage() {
  return (
    <main>
      <h1>People</h1>
      <Suspense fallback={<p className="muted">Loading…</p>}>
        <People />
      </Suspense>
      <p className="muted page-note">
        To add people or link a Tailscale login, use the users command on the server (see docs/auth.md).
      </p>
    </main>
  );
}

async function People() {
  const { householdId } = await requireHouseholdOrRedirect();
  const people = await listPeople(getDb(), householdId);

  return (
    <ul className="cards cards-wide">
      {people.map((person) => (
        <li key={person.userId} className="card">
          <h2>
            {person.name} <span className="muted">{ROLE_LABELS[person.role]}</span>
          </h2>
          <p className="muted">{person.email}</p>
          {(person.hasPassword || person.login) && (
            <p className="chips">
              {person.hasPassword && <span className="chip">Password</span>}
              {person.login && <span className="chip">Tailscale · {person.login}</span>}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
