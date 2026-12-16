import type { TeamPeople, TeamPerson } from './names';

/** A person "Assign to" can pick: one with a principal id. */
export interface AssignablePerson {
  id: string;
  name: string;
  email: string;
}

/**
 * Who "Assign to" lists, as the webmail's assign-dialog.tsx: the user, who
 * has it now, who got messages lately, the rest of the team, then matches
 * from the directory. Someone assigned whose name nobody knows still shows.
 */
export function assignableList({ people, chosen, picked, found, text }: {
  people: TeamPeople;
  chosen: readonly string[];
  picked: Readonly<Record<string, AssignablePerson>>;
  found: readonly TeamPerson[];
  text: string;
}): AssignablePerson[] {
  const query = text.trim().toLowerCase();
  const out: AssignablePerson[] = [];
  const seen = new Set<string>();
  const add = (p: TeamPerson | AssignablePerson | null | undefined) => {
    if (!p?.id || seen.has(p.id)) return;
    if (!p.name && !p.email && !chosen.includes(p.id)) return;
    seen.add(p.id);
    if (!query || p.name.toLowerCase().includes(query) || p.email.includes(query)) out.push({ id: p.id, name: p.name, email: p.email });
  };
  add(people.byId(people.selfId));
  for (const id of chosen) add(picked[id] ?? people.byId(id) ?? { id, name: '', email: '' });
  for (const id of people.recent) add(people.byId(id));
  for (const p of people.people) add(p);
  for (const p of found) add(p);
  return out;
}
