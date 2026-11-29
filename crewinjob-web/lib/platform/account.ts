import type { Db } from '../db/client';
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { PlatformRepository, passwordHash } from './repository';
import { MarketingStoreError, type MarketingScope } from './marketing-store';
import type { WorkspaceRole } from './access';

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export async function consumeLoginAttempt(db: Db, username: string) {
  const key = digest(username.trim().toLowerCase()),
    now = Date.now();
  return await db.transaction(async () => {
    await db.prepare('DELETE FROM platform_login_limits WHERE expires_at<=?').run(now);
    const bucket = 'global:' + Math.floor(now / 60000),
      global = await db
        .prepare('SELECT count FROM platform_login_limits WHERE key=?')
        .get(bucket) as { count: number } | undefined;
    if ((global?.count || 0) >= 300) return false;
    await db.prepare(
      'INSERT INTO platform_login_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1',
    ).run(bucket, now + 60000);
    const row = await db
      .prepare('SELECT count FROM platform_login_limits WHERE key=?')
      .get(key) as { count: number } | undefined;
    if ((row?.count || 0) >= 20) return false;
    await db.prepare(
      'INSERT INTO platform_login_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1',
    ).run(key, now + 15 * 60000);
    return true;
  });
}
export async function securityVersion(db: Db, userId: string) {
  return (
    (
      await db
        .prepare('SELECT version FROM platform_user_security WHERE user_id=?')
        .get(userId) as { version: number } | undefined
    )?.version || 0
  );
}

// Trusted password-change/reset path only; already submitted work cannot be recalled.
export async function invalidateAccountAccess(db:Db,userId:string){
  await db.transaction(async ()=>{
    const now=new Date().toISOString();
    await db.prepare('INSERT INTO platform_user_security VALUES(?,1) ON CONFLICT(user_id) DO UPDATE SET version=version+1').run(userId);
    await db.prepare('DELETE FROM platform_oauth_requests WHERE actor_id=?').run(userId);
    await db.prepare('DELETE FROM platform_social_publish_checks WHERE manager_id=?').run(userId);
    await db.prepare("UPDATE platform_identity_challenges SET used_at=?,encrypted_delivery='' WHERE user_id=? AND used_at IS NULL").run(Date.now(),userId);
    await db.prepare("UPDATE platform_social_publications SET state='blocked',reason='changed' WHERE submitted_at IS NULL AND job_id IN (SELECT id FROM platform_jobs WHERE actor_id=? AND status IN ('queued','running'))").run(userId);
    await db.prepare("UPDATE platform_email_pilot_recipients SET state=CASE WHEN state IN ('checking','submitting') THEN 'uncertain' ELSE 'cancelled' END,reason=CASE WHEN state IN ('checking','submitting') THEN 'interrupted' ELSE 'cancelled' END,updated_at=? WHERE state IN ('queued','checking','submitting') AND job_id IN (SELECT id FROM platform_jobs WHERE actor_id=? AND status IN ('queued','running') AND job_type='email.pilot_send')").run(now,userId);
    await db.prepare("UPDATE platform_email_pilots SET outcome='cancelled' WHERE job_id IN (SELECT id FROM platform_jobs WHERE actor_id=? AND status IN ('queued','running') AND job_type='email.pilot_send')").run(userId);
    await db.prepare("UPDATE platform_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=? WHERE actor_id=? AND status IN ('queued','running') AND (job_type='email.pilot_send' OR job_type='social.publish' AND id IN (SELECT job_id FROM platform_social_publications WHERE submitted_at IS NULL))").run(now,userId);
    await db.prepare("INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) SELECT user_id,organization_id,project_id,'account.credentials_changed',? FROM platform_memberships WHERE user_id=? AND active=1").run(now,userId);
  });
}

// Operator only (the team running Ryzevo): a user who forgot the password and cannot use email recovery gets a new,
// random temporary password, shown once to the operator; every open session of that user ends. The user changes it
// in Account settings after signing in. Never for the deployment's own administrator account.
export async function operatorResetPassword(db:Db,actor:string,identifier:unknown){
  const value=typeof identifier==='string'?identifier.trim():'';
  if(value.length<2||value.length>254)throw new MarketingStoreError('Kullanıcı adını veya e-posta adresini yazın.');
  const user=await db.prepare("SELECT u.id,u.username,u.active FROM platform_users u LEFT JOIN platform_account_emails e ON e.user_id=u.id WHERE u.kind='platform' AND (LOWER(u.username)=? OR LOWER(e.email)=?)").get(value.toLowerCase(),value.toLowerCase()) as {id:string;username:string;active:number}|undefined;
  if(!user)throw new MarketingStoreError('Bu kullanıcı bulunamadı.',404);
  if(!Number(user.active))throw new MarketingStoreError('Bu kullanıcı devre dışı; önce etkinleştirin.',409);
  const temporary=randomBytes(15).toString('base64url');
  await db.transaction(async ()=>{
    await db.prepare('UPDATE platform_users SET password_hash=? WHERE id=?').run(passwordHash(temporary),user.id);
    await invalidateAccountAccess(db,user.id);
    await db.prepare("INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,'operator','accounts','account.password_reset_by_operator',?)").run(actor,new Date().toISOString());
  });
  return {username:user.username,temporaryPassword:temporary};
}

export class PlatformAccounts {
  private repository: PlatformRepository;
  constructor(private db: Db) {
    this.repository = new PlatformRepository(db);
  }
  async invitation(token: string) {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token))
      throw new MarketingStoreError('Davet geçersiz veya süresi dolmuş.');
    const row = await this.db
      .prepare(
        'SELECT username,organization_id,project_id,issuer_id FROM platform_enrollments WHERE token_hash=? AND used_at IS NULL AND expires_at>?',
      )
      .get(digest(token), new Date().toISOString()) as
      | {
          username: string;
          organization_id: string | null;
          project_id: string | null;
          issuer_id: string;
        }
      | undefined;
    if (
      !row ||
      !await this.repository.can(
        row.issuer_id,
        row.organization_id || 'crewin',
        row.project_id || 'crewinjob',
        'members.manage',
      )
    )
      throw new MarketingStoreError('Davet geçersiz veya süresi dolmuş.');
    return { username: row.username, newOrganization: !row.organization_id };
  }
  async invite(
    scope: MarketingScope,
    input: { username: string; role: WorkspaceRole; newOrganization?: boolean },
  ) {
    if (
      !await this.repository.can(
        scope.subject,
        scope.organizationId,
        scope.projectId,
        'members.manage',
      )
    )
      throw new MarketingStoreError('Ekip yönetimi yetkisi gerekli.', 403);
    if (
      !['admin', 'editor', 'analyst', 'viewer'].includes(input.role) ||
      typeof input.username !== 'string' ||
      !/^[a-zA-Z0-9@._+-]{3,160}$/.test(input.username)
    )
      throw new MarketingStoreError('Geçerli kullanıcı adı ve rol seçin.');
    if (input.newOrganization && scope.subject !== 'legacy-admin')
      throw new MarketingStoreError(
        'Yeni organizasyon daveti yalnız platform yöneticisine açıktır.',
        403,
      );
    if (
      await this.db
        .prepare('SELECT id FROM platform_users WHERE username=?')
        .get(input.username)
    )
      throw new MarketingStoreError(
        'Bu kullanıcı mevcut. Yeni hesap için farklı kullanıcı adı seçin.',
        409,
      );
    const token = randomBytes(32).toString('base64url'),
      expiresAt = new Date(Date.now() + 48 * 3600000).toISOString();
    await this.db
      .prepare(
        'DELETE FROM platform_enrollments WHERE issuer_id=? AND username=? AND used_at IS NULL',
      )
      .run(scope.subject, input.username);
    await this.db
      .prepare('INSERT INTO platform_enrollments VALUES(?,?,?,?,?,?,?,NULL)')
      .run(
        digest(token),
        scope.subject,
        input.newOrganization ? null : scope.organizationId,
        input.newOrganization ? null : scope.projectId,
        input.username,
        input.newOrganization ? 'owner' : input.role,
        expiresAt,
      );
    return { token, expiresAt };
  }
  async redeem(
    token: string,
    input: {
      password: string;
      organizationName: string;
      projectName: string;
      website: string;
      timezone?: string;
    },
  ) {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token))
      throw new MarketingStoreError('Davet geçersiz veya süresi dolmuş.');
    return await this.db.transaction(async () => {
      const row = await this.db
        .prepare(
          'SELECT * FROM platform_enrollments WHERE token_hash=? AND used_at IS NULL AND expires_at>?',
        )
        .get(digest(token), new Date().toISOString()) as
        | {
            issuer_id: string;
            organization_id: string | null;
            project_id: string | null;
            username: string;
            role: WorkspaceRole;
          }
        | undefined;
      if (!row)
        throw new MarketingStoreError('Davet geçersiz veya süresi dolmuş.');
      let userId: string;
      if (row.organization_id && row.project_id)
        userId = (await this.repository.addMember(
          row.issuer_id,
          row.organization_id,
          row.project_id,
          { username: row.username, password: input.password, role: row.role },
        )).userId;
      else
        userId = (await this.repository.provision(row.issuer_id, {
          ...input,
          username: row.username,
        })).userId;
      await this.db
        .prepare(
          'UPDATE platform_enrollments SET used_at=? WHERE token_hash=? AND used_at IS NULL',
        )
        .run(new Date().toISOString(), digest(token));
      return { userId };
    });
  }
  async changePassword(
    scope: MarketingScope,
    currentPassword: string,
    nextPassword: string,
  ) {
    if (
      !await this.repository.can(
        scope.subject,
        scope.organizationId,
        scope.projectId,
        'read',
      )
    )
      throw new MarketingStoreError('Erişim reddedildi.', 403);
    const user = await this.db
      .prepare(
        "SELECT username FROM platform_users WHERE id=? AND kind='platform'",
      )
      .get(scope.subject) as { username: string } | undefined;
    if (
      !user ||
      typeof currentPassword !== 'string' ||
      !await this.repository.authenticate(user.username, currentPassword)
    )
      throw new MarketingStoreError('Mevcut şifre hatalı.');
    const hash = passwordHash(nextPassword);
    await this.db.transaction(async () => {
      await this.db
        .prepare('UPDATE platform_users SET password_hash=? WHERE id=?')
        .run(hash, scope.subject);
      await invalidateAccountAccess(this.db,scope.subject);
    });
  }
}
