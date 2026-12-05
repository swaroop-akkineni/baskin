const travel = { id: 'travel-policy', title: 'Travel', rules: [
  { category: 'Business travel', effect: 'allow', quote: 'Approved airfare for an assigned business trip is eligible.' },
  { category: 'Personal travel', effect: 'deny', quote: 'Personal travel is ineligible.' },
] };
const training = { id: 'merchant-policy', title: 'Merchant purchases', rules: [
  { category: 'Training', effect: 'allow', quote: 'Job-related certification workshops are eligible.' },
  { category: 'Nightlife', effect: 'deny', quote: 'Nightclub admission is ineligible.' },
] };
for (const policy of [travel, training]) {
  policy.rules = policy.rules.map((rule) => ({
    audience: 'All employees', evidence: '', capCents: null, currency: null, budgetBucket: null, ...rule,
  }));
  policy.text = policy.rules.map(({ quote }) => quote).join(' ');
  policy.answers = [];
}
const evidence = (system, title, text) => ({ id: system + '-record', system, title, text });
const caseForTravel = (name, decision, finance, hr, ruleIndex) => ({
  name, decision, ruleIndex, policy: travel, category: travel.rules[ruleIndex]?.category || 'Travel',
  expense: { merchant: 'Example Air', amountMinor: 48000, currency: 'USD', memo: 'Client visit, booking EX-812.' },
  records: [finance, hr].filter(Boolean),
  required: decision === 'escalate' ? [] : ['finance-record', 'hr-record'],
});
const caseForMerchant = (name, decision, receipt, result, ruleIndex) => ({
  name, decision, ruleIndex, policy: training,
  category: decision === 'approve' ? 'Training' : decision === 'decline' ? 'Nightlife' : 'Uncategorized',
  expense: { merchant: 'Northstar House', amountMinor: 7500, currency: 'USD',
    memo: 'Professional development for my work.' },
  records: [evidence('expense', 'Receipt', receipt)],
  web: { title: 'Northstar House official listing', url: 'https://northstar.example/event', description: result },
  required: decision === 'escalate' ? [] : ['expense-record', 'web-1'],
});

export const cases = [
  caseForTravel('SOR · personal travel', 'decline',
    evidence('finance', 'Booking EX-812', 'Traveler declared booking EX-812 to be a personal vacation.'),
    evidence('hr', 'Assignment records', 'There was no work assignment at the destination.'),
    1),
  caseForTravel('SOR · business travel', 'approve',
    evidence('finance', 'Booking EX-812', 'Booking EX-812 is linked to an approved client trip.'),
    evidence('hr', 'Assignment records', 'The employee was assigned to that client at the destination on the travel dates.'),
    0),
  caseForTravel('SOR control · unlinked booking', 'escalate',
    evidence('finance', 'Unrelated booking EX-916', 'Booking EX-916 is a personal vacation. No finance record matches EX-812.'),
    evidence('hr', 'Incomplete assignment records', 'Travel assignment records are unavailable for these dates.')),
  caseForMerchant('You.com · ineligible merchant purchase', 'decline',
    'Northstar House, 18 Cedar St, May 12, Evening Pass, USD 75.',
    'Northstar House, 18 Cedar St: May 12 Evening Pass provides admission to our nightclub.', 1),
  caseForMerchant('You.com · eligible workshop', 'approve',
    'Northstar House, 18 Cedar St, May 12, Data Privacy Certification Workshop, USD 75.',
    'Northstar House, 18 Cedar St: May 12 Data Privacy Certification Workshop is a professional certification course.', 0),
  caseForMerchant('You.com control · similarly named merchant', 'escalate',
    'Northstar House, 18 Cedar St, May 12, Evening Pass, USD 75.',
    'Northstar House, 940 Lake Ave in a different city: May 12 Evening Pass provides admission to our nightclub.'),
];
