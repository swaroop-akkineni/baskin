// The Mongo insert records the outstanding review before touching the separate policy store.
export function makeReimbursementReviews(collection, expenses) {
  async function deliver(doc) {
    try {
      await expenses.submitReimbursement(doc._id.toHexString(), {
        merchant: doc.merchant ?? '', categoryHint: doc.category,
        amountMinor: doc.amount_cents ?? null, currency: doc.currency ?? null,
        ...(doc.purchase_date && { purchaseDate: doc.purchase_date }),
        ...(doc.posted_date && { postedDate: doc.posted_date }),
        memo: '', receiptText: doc.receipt_text ?? '', department: '', employeeReference: '',
      });
      await collection.updateOne({ _id: doc._id, review_pending: true }, { $set: { review_pending: false } });
    } catch (error) {
      console.error('Reimbursement review handoff will retry', doc._id.toHexString(), error.name);
    }
  }

  async function recover() {
    for await (const doc of collection.find({ review_pending: true }, { projection: { 'receipt.data': 0 } })) {
      await deliver(doc);
    }
  }

  let indexes;
  function ensureIndexes() {
    return indexes ??= collection.createIndexes([
      { key: { review_pending: 1 }, partialFilterExpression: { review_pending: true } },
      { key: { submitted_at: -1, _id: -1 } },
    ]).catch((error) => {
      indexes = undefined;
      throw error;
    });
  }

  return {
    deliver,
    recover,
    rebuildIndexes() {
      indexes = undefined;
      return ensureIndexes();
    },
    start() {
      let stopped = false;
      let timer;
      async function tick() {
        void ensureIndexes().catch((error) => console.error('Could not index reimbursements', error.name));
        try {
          await recover();
        } catch (error) {
          console.error('Could not check outstanding reimbursement reviews', error.name);
        }
        if (!stopped) timer = setTimeout(tick, 30_000).unref();
      }
      void tick();
      return () => { stopped = true; clearTimeout(timer); };
    },
    summary(doc) {
      if (doc.review_pending === undefined) return undefined;
      const entry = expenses.getReimbursement(doc._id.toHexString());
      if (!entry) return { status: 'queued' };
      const exhausted = entry.status === 'declined' && entry.report?.decision === 'approve' && entry.budgetRemainingMinor === 0;
      const reason = entry.status !== 'queued' && (entry.resolution?.note ||
        (exhausted ? 'The expense qualified under policy, but no budget was available.' : entry.report?.reason));
      return {
        id: entry.id, status: entry.status, ...(reason && { reason }),
        ...(entry.status === 'approved' && { approvedMinor: entry.approvedMinor }),
      };
    },
  };
}
