import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import { FEEDBACK_CHECK_MESSAGE } from './sender-checks-types';

// Publishes Ryzevo's check message to the project's own SNS topic with the project's own AWS key. The signed notification
// that comes back (ses-feedback.ts) shows that bounces and spam reports still reach Ryzevo. No email is sent. One plain
// request (AWS Signature Version 4), one attempt; the key needs sns:Publish on that topic.
export type FeedbackCheckResult = 'sent' | 'denied' | 'failed';
export type FeedbackPublisher = (input: { region: string; topicArn: string; accessKeyId: string; secretAccessKey: string }) => Promise<FeedbackCheckResult>;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex'), hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();

export function snsRequest(input: Parameters<FeedbackPublisher>[0], at = new Date()) {
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(input.region) || input.topicArn.split(':')[3] !== input.region) throw new Error('Invalid SNS topic.');
  const body = new URLSearchParams({ Action: 'Publish', Version: '2010-03-31', TopicArn: input.topicArn, Message: FEEDBACK_CHECK_MESSAGE }).toString();
  const host = `sns.${input.region}.amazonaws.com`, date = at.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = date.slice(0, 8), type = 'application/x-www-form-urlencoded', signed = 'content-type;host;x-amz-date';
  const canonical = ['POST', '/', '', `content-type:${type}`, `host:${host}`, `x-amz-date:${date}`, '', signed, sha256(body)].join('\n');
  const scope = `${day}/${input.region}/sns/aws4_request`, key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), 'sns'), 'aws4_request');
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).digest('hex');
  return { url: `https://${host}/`, body, headers: { 'content-type': type, 'x-amz-date': date, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` } };
}
export const publishFeedbackCheck: FeedbackPublisher = async input => {
  try {
    const { url, body, headers } = snsRequest(input), response = await fetch(url, { method: 'POST', body, headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (response.ok) { await response.body?.cancel(); return 'sent'; }
    // Only AWS's short error code is read and logged: the message text names the account.
    const code = /<Code>([A-Za-z]{1,60})<\/Code>/.exec((await response.text()).slice(0, 10000))?.[1] || String(response.status);
    console.warn('[ryzevo] SNS did not take the check message:', code);
    return ['AuthorizationError', 'AccessDenied', 'AccessDeniedException'].includes(code) ? 'denied' : 'failed';
  } catch { return 'failed'; }
};
