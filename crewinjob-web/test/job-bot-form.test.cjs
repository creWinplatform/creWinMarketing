const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./platform-loader.cjs');
const { jobsFromAi, aiFormFields, applyAiJob } = load('../job-bot-form.ts');
const plain = value => JSON.parse(JSON.stringify(value));
const lists = {
  positions: [{ id: 2, name: 'Chief Eng.' }, { id: 12, name: 'Chief Mate' }, { id: 97, name: '3rd Officer' }, { id: 91, name: 'Mate' }],
  shipTypes: [{ id: 6, name: 'Oil Tanker' }, { id: 8, name: 'Chemical Tanker' }], countries: [{ id: 1, name: 'Afghanistan', tr: 'Afganistan' }, { id: 150, name: 'Netherlands', tr: 'Hollanda' }],
  contractTypes: [{ id: 1, name: '2+/-1 mon.' }, { id: 3, name: '4+/-1 mon.' }], currencies: [{ id: 1, name: 'USD' }, { id: 2, name: 'EUR' }],
};
const chiefMate = { positionName: 'Chief Mate', positionId: 12, shipType: 'Chemical Tanker', shipTypeId: 8, country: 'Netherlands', countryId: 150, contractType: '4+/-1', contractTypeId: 3, currency: 'USD', currencyId: 1, minPrice: 7800, maxPrice: 7800, email: null, explanation: 'Chief Officer for a chemical tanker.', startDate: '2027-01-15', expirationDate: null };

// 25 December 2026: a pasted "Chief Officer, Netherlands, 7,800 USD" became "Chief Eng." and "Afghanistan" without a salary.
test('the job in the answer fills the form, not the first entry of every list', () => {
  const [job, ...others] = jobsFromAi({ isJob: true, jobs: [chiefMate] });
  assert.equal(others.length, 0);
  assert.deepEqual(plain(aiFormFields(job, lists)), { positionId: 12, positionText: 'Chief Mate', shipTypeId: 8, shipTypeText: 'Chemical Tanker', countryId: 150, countryText: 'Netherlands',
    contractTypeId: 3, contractTypeText: '4+/-1 mon.', currencyId: 1, currencyText: 'USD', minPrice: '7800', maxPrice: '7800', explanation: 'Chief Officer for a chemical tanker.', startDate: '2027-01-15' });
});

test('every job of a table is offered, a job written from scratch is one job, other texts are none', () => {
  assert.equal(jobsFromAi({ isJob: true, jobs: [chiefMate, { positionName: 'Cook' }, null, {}] }).length, 2);
  assert.equal(jobsFromAi(chiefMate).length, 1);
  for (const value of [{ isJob: false }, { isJob: true, jobs: [] }, {}, null, undefined, 'x']) assert.deepEqual(plain(jobsFromAi(value)), [], JSON.stringify(value));
});

test('what the text does not say is left alone; an unknown or near name is shown without a choice', () => {
  assert.deepEqual(plain(aiFormFields({ explanation: 'x', positionName: '', country: null }, lists)), { explanation: 'x' });
  assert.deepEqual(plain(aiFormFields({ positionName: 'Third Mate', positionId: null }, lists)), { positionId: null, positionText: 'Third Mate' });
  assert.deepEqual(plain(aiFormFields({ positionName: 'Third Mate', positionId: 97 }, lists)), { positionId: 97, positionText: '3rd Officer' }, 'the agent knows the number');
  assert.deepEqual(plain(aiFormFields({ country: 'hollanda', currency: 'eur' }, lists)), { countryId: 150, countryText: 'Netherlands', currencyId: 2, currencyText: 'EUR' });
  assert.deepEqual(plain(aiFormFields({ positionName: 'Cook', positionId: 8 }, { ...lists, positions: [] })), { positionId: 8, positionText: 'Cook' }, 'the list of the screen may still be loading');
});

const empty = { positionId: null, positionText: '', countryId: null, countryText: '', minPrice: '', email: '', explanation: '', companyId: null, companyText: '', cityId: null, cityText: '', languages: [] };
const jobs = [{ positionName: 'Chief Mate', positionId: 12, country: 'Netherlands', countryId: 150, minPrice: 7800, email: 'crew@example.com' }, { positionName: '3rd Officer', positionId: 97, explanation: 'For an oil tanker.' }].map(job => aiFormFields(job, lists));

test('two jobs of one text never mix: what only the first one said is gone when the second one is chosen', () => {
  const first = applyAiJob({ ...empty, minPrice: '5000' }, jobs[0], null);
  assert.deepEqual([first.form.positionId, first.form.countryId, first.form.minPrice, first.form.email], [12, 150, '7800', 'crew@example.com']);
  const second = applyAiJob(first.form, jobs[1], first.fill);
  assert.deepEqual(plain(second.form), { ...empty, minPrice: '5000', positionId: 97, positionText: '3rd Officer', explanation: 'For an oil tanker.' });
  assert.deepEqual(plain(applyAiJob(second.form, jobs[0], second.fill).form), plain(first.form), 'and back again');
});

// 25 December 2026: the company chosen while the AI was working, or after it, was empty again.
test('what a person entered or corrected stays when an AI job is put into the form', () => {
  const own = { companyId: 5, companyText: 'Example Shipping', cityId: 7, cityText: 'Rotterdam', languages: [{ langId: 1, levelId: 2 }] };
  const first = applyAiJob({ ...empty, ...own }, jobs[0], null);
  assert.deepEqual(plain({ ...first.form, ...own }), plain(first.form), 'entered before the answer came');
  const edited = { ...first.form, companyId: 6, companyText: 'Other Shipping', minPrice: '8000', countryId: 1, countryText: 'Netherlands' };
  const { form } = applyAiJob(edited, jobs[1], first.fill);
  assert.deepEqual([form.companyId, form.cityText, form.minPrice, form.languages.length], [6, 'Rotterdam', '8000', 1]);
  assert.deepEqual([form.countryId, form.countryText], [1, 'Netherlands'], 'a number and its name stay together');
  assert.deepEqual([form.email, form.positionId], ['', 97], 'untouched fields of the first job are gone, the second job says its own');
});
