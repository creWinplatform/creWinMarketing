import type { Db } from '../db/client';
import type { AdProvider } from './ad-providers';

// An ad account becomes the project's account: another one, or the same one after a disconnect. Nothing that was allowed
// earlier may spend on it: the budget caps are set again and its earlier plans are approved again. Plans already at the
// provider keep their state and their approver, whose rights the background reading of spend and leads runs on.
export async function endAdPermission(db: Db, scope: { organizationId: string; projectId: string }, provider: AdProvider, connectionId: string, now: string) {
  const project = [scope.organizationId, scope.projectId, provider] as const;
  await db.prepare('DELETE FROM platform_ad_policies WHERE organization_id=? AND project_id=? AND provider=?').run(...project);
  await db.prepare("UPDATE platform_ad_plans SET state='draft',approved_by=NULL,approved_digest=NULL,approved_at=NULL,revision=revision+1,updated_at=? WHERE organization_id=? AND project_id=? AND provider=? AND connection_id=? AND state='approved'").run(now, ...project, connectionId);
  await db.prepare('UPDATE platform_ad_plans SET approved_digest=NULL,approved_at=NULL WHERE organization_id=? AND project_id=? AND provider=? AND connection_id=? AND approved_digest IS NOT NULL').run(...project, connectionId);
}
