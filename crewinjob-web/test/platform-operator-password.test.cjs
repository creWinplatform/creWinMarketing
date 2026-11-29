const assert=require('node:assert/strict'),{test}=require('node:test');
const {load}=require('./platform-loader.cjs'),{coachRun}=require('./coach-fixture.cjs');
const {operatorResetPassword}=load('account.ts');

test('the operator gives a forgotten account a one-time temporary password; old password and sessions stop',coachRun(async f=>{
  const version=()=>f.db.prepare('SELECT version FROM platform_user_security WHERE user_id=?').get(f.a.userId)?.version||0,before=version();
  assert.ok(await f.repo.authenticate('alpha','fixture-password-123'),'the fixture password works first');
  const reset=await operatorResetPassword(f.db,'legacy-admin','ALPHA');
  assert.equal(reset.username,'alpha');assert.match(reset.temporaryPassword,/^[A-Za-z0-9_-]{20}$/);
  assert.equal(await f.repo.authenticate('alpha','fixture-password-123'),null,'the old password no longer works');
  assert.ok(await f.repo.authenticate('alpha',reset.temporaryPassword),'the temporary one does');
  assert.ok(version()>before,'open sessions end');
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM platform_audit').all()).includes(reset.temporaryPassword),'the password is never stored in plain text');
  assert.ok(f.db.prepare("SELECT 1 FROM platform_audit WHERE operation='account.password_reset_by_operator' AND actor_id='legacy-admin'").get());
  // By the verified email too; unknown users, the administrator account and inactive users are refused.
  f.db.prepare('INSERT INTO platform_account_emails(user_id,email,verified_at) VALUES(?,?,?)').run(f.a.userId,'owner@alpha.example',new Date().toISOString());
  assert.equal((await operatorResetPassword(f.db,'legacy-admin','Owner@Alpha.example')).username,'alpha');
  await assert.rejects(operatorResetPassword(f.db,'legacy-admin','nobody'),e=>e.status===404);
  await assert.rejects(operatorResetPassword(f.db,'legacy-admin','admin'),e=>e.status===404,'never the deployment administrator');
  await assert.rejects(operatorResetPassword(f.db,'legacy-admin',''),e=>e.status===400);
  f.db.prepare("UPDATE platform_users SET active=0 WHERE username='beta'").run();
  await assert.rejects(operatorResetPassword(f.db,'legacy-admin','beta'),e=>e.status===409);
}));
