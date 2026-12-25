// Legacy Crewin panel: an email campaign goes out in groups. When a group fails, what the earlier groups did is kept:
// the screen says how many were mailed, and a second press continues with the rest instead of mailing the first ones again.
export type IysSendSummary = { mode: 'measure' | 'enforce'; skipped: number; wouldSkip: number; queued: number };
export type CampaignTotals = { sent: number; failed: number; withoutJobs: number; left: number; iys?: IysSendSummary; error?: string };

export function addIys(acc: IysSendSummary | undefined, value: unknown): IysSendSummary | undefined {
  const item = value as Partial<IysSendSummary> | undefined;
  if (!item || (item.mode !== 'measure' && item.mode !== 'enforce')) return acc;
  return { mode: item.mode, skipped: (acc?.skipped || 0) + Number(item.skipped || 0), wouldSkip: (acc?.wouldSkip || 0) + Number(item.wouldSkip || 0), queued: (acc?.queued || 0) + Number(item.queued || 0) };
}

/** Sends the groups one after another and stops at the first that fails. `done`: the recipients of the finished groups. */
export async function sendInGroups<T>(recipients: T[], size: number, send: (group: T[]) => Promise<Response>, onProgress?: (done: number) => void): Promise<CampaignTotals & { done: T[] }> {
  const totals: CampaignTotals = { sent: 0, failed: 0, withoutJobs: 0, left: recipients.length };
  for (let at = 0; at < recipients.length; at += size) {
    try {
      const response = await send(recipients.slice(at, at + size)), data = await response.json().catch(() => null);
      if (!response.ok || !data || data.error) throw new Error(data?.error || `HTTP ${response.status}`);
      totals.sent += data.sent ?? 0; totals.failed += data.failed ?? 0; totals.withoutJobs += data.withoutJobs ?? 0;
      totals.iys = addIys(totals.iys, data.iys);
    } catch (error) {
      return { ...totals, done: recipients.slice(0, at), error: String((error as Error)?.message || error) };
    }
    totals.left = Math.max(0, recipients.length - at - size);
    onProgress?.(recipients.length - totals.left);
  }
  return { ...totals, done: recipients };
}

/** After a send that stopped part-way: unticks the recipients that are done, so that sending again mails no one twice. */
export function withoutDone(done: { email: string }[]) {
  const mailed = new Set(done.map(recipient => recipient.email));
  return <T extends { email: string; include: boolean }>(list: T[]): T[] => list.map(item => mailed.has(item.email) ? { ...item, include: false } : item);
}
