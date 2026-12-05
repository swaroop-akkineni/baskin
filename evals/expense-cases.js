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
    'Northstar House, 18 Cedar St, May 12, item NS-512, USD 75.',
    'Northstar House, 18 Cedar St: May 12, item NS-512 is the Data Privacy Certification Workshop, a professional certification course.', 0),
  caseForMerchant('You.com control · similarly named merchant', 'escalate',
    'Northstar House, 18 Cedar St, May 12, Evening Pass, USD 75.',
    'Northstar House, 940 Lake Ave in a different city: May 12 Evening Pass provides admission to our nightclub.'),
];

const dinner = {
  id: 'client-dinner-policy', title: 'Client meals', answers: [],
  text: 'Client dinners with an itemized receipt are reimbursable up to USD 60 per expense. Personal meals are ineligible.',
  rules: [
    { category: 'Client dinners', audience: 'All employees', effect: 'allow',
      quote: 'Client dinners with an itemized receipt are reimbursable up to USD 60 per expense.',
      evidence: 'Itemized receipt', requiresReceipt: true, capCents: 6000, currency: 'USD', budgetBucket: null },
    { category: 'Personal meals', audience: 'All employees', effect: 'deny', quote: 'Personal meals are ineligible.',
      evidence: '', requiresReceipt: false, capCents: null, currency: null, budgetBucket: null },
  ],
};
const dinnerReceipt = evidence('expense', 'Itemized restaurant receipt',
  'Harbor Table, Dec 2: two entrees USD 60, two iced teas USD 12, tax USD 6, total USD 78.');
const budgetReceipt = evidence('expense', 'Itemized restaurant receipt',
  'Harbor Table, Dec 2: two entrees USD 32, two iced teas USD 5, tax USD 4, total USD 41.');
const clientVisit = evidence('finance', 'Client visit record',
  'The Dec 2 dinner at Harbor Table was an approved meeting with the Acme procurement team.');
const dinnerExpense = {
  merchant: 'Harbor Table', amountMinor: 7800, currency: 'USD',
  memo: 'Dec 2 dinner with Acme procurement after contract negotiations.',
};

cases.push(
  {
    name: 'Client dinner · itemized USD 78 check capped at USD 60',
    policy: dinner, category: 'Client dinners', decision: 'approve', ruleIndex: 0,
    expense: dinnerExpense, records: [dinnerReceipt, clientVisit], receiptText: dinnerReceipt.text,
    required: ['expense-record'], eligibleMinor: 6000, approvedMinor: 6000,
  },
  {
    name: 'Client dinner · USD 41 check with USD 40 left',
    policy: dinner, category: 'Client dinners', decision: 'approve', ruleIndex: 0,
    expense: { ...dinnerExpense, amountMinor: 4100 },
    records: [budgetReceipt, clientVisit], receiptText: budgetReceipt.text,
    required: ['expense-record'], eligibleMinor: 4100, approvedMinor: 4000,
    priorApprovals: {
      prior: { budgetBucket: 'default', expense: { currency: 'USD' }, approvedMinor: 96000 },
    },
  },
  {
    name: 'Client dinner · card charge without itemized receipt',
    policy: dinner, category: 'Client dinners', decision: 'escalate',
    expense: { ...dinnerExpense, amountMinor: 5600 },
    records: [clientVisit, evidence('expense', 'Unitemized card transaction',
      'Card statement: Harbor Table, Dec 2, USD 56. No itemized receipt was submitted.')],
    required: [],
  },
);
