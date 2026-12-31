import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Database } from '../../database/database.ts';
import { createTestSchema, testServerUrl } from '../../database/test-database.ts';
import { firstAdmin, makeAdmin, PeopleStore } from './people-store.ts';

describe.skipIf(!testServerUrl)('signing in with Microsoft', () => {
  let schema: Awaited<ReturnType<typeof createTestSchema>>, database: Database, people: PeopleStore;
  const account = (microsoftId: string, email: string) => ({ microsoftId, email, name: 'Name ' + microsoftId });
  beforeEach(async () => {
    schema = await createTestSchema();
    database = new Database(schema.url);
    people = new PeopleStore(database, 'microsoft');
  });
  afterEach(async () => {
    await database.close();
    await schema.drop();
  });

  it('needs a first admin', async () => {
    await expect(database.use(client => firstAdmin(client, 'microsoft'))).rejects.toThrow(/pnpm auth:admin/);
  });

  it('knows people by their account and not by their address', async () => {
    await database.transaction(client => makeAdmin(client, 'Boss@Example.com', 'Boss'));
    const token = await people.signInWithMicrosoft(account('1', 'boss@example.com'));
    expect(await people.bySession(token!)).toMatchObject({ email: 'boss@example.com', role: 'admin' });
    // The address went to someone else in the company.
    expect(await people.signInWithMicrosoft(account('2', 'boss@example.com'))).toBeNull();
    // The person kept the account and got a new address.
    expect(await people.signInWithMicrosoft(account('1', 'new@example.com'))).not.toBeNull();
  });

  it('lets only invited people in, and nobody who was deactivated', async () => {
    await database.transaction(client => makeAdmin(client, 'boss@example.com', 'Boss'));
    const admin = await database.use(client => firstAdmin(client, 'microsoft'));
    expect(await people.signInWithMicrosoft(account('3', 'sara@example.com'))).toBeNull();
    await people.invite(admin, 'sara@example.com', 'engineer');
    const sara = await people.bySession((await people.signInWithMicrosoft(account('3', 'sara@example.com')))!);
    await people.change(admin, sara!.id, { active: false });
    expect(await people.signInWithMicrosoft(account('3', 'sara@example.com'))).toBeNull();
  });
});
