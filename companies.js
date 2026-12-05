import { readFile } from 'node:fs/promises';
import { archilS3Storage } from './archil-s3.js';
import { companyWorkspace } from './company-workspace.js';
import { makeStorage } from './storage.js';
import { uuid } from './users.js';

export async function loadCompanies(env = process.env) {
  const file = env.BASKIN_COMPANIES_FILE;
  const configured = file ? JSON.parse(await readFile(file, 'utf8')) : [{
    id: env.POLICY_ORG || 'demo', diskId: env.ARCHIL_DISK_ID, region: env.ARCHIL_REGION,
    accessKeyId: env.ARCHIL_S3_ACCESS_KEY_ID, secretAccessKey: env.ARCHIL_S3_SECRET_ACCESS_KEY,
  }];
  if (!Array.isArray(configured) || !configured.length) throw new Error('Expected at least one company');
  const companies = new Map();
  const diskIds = new Set();
  const rampBusinesses = new Set();
  const rampSecrets = new Set();
  const memoryDatasets = new Set();
  for (const company of configured) {
    const { id, diskId, ramp = {}, context = {}, budget, cognee, legacyExpenseOwnersFile } = company;
    if (!/^[a-z0-9_-]{1,36}$/.test(id ?? '') || companies.has(id)) throw new Error('Invalid or duplicate company ID');
    if (file && !diskId && env.ARCHIL_API_KEY) throw new Error('Configure a distinct Archil disk for every company');
    if (diskId && diskIds.has(diskId.toLowerCase())) throw new Error('Companies cannot share an Archil disk');
    if (diskId) diskIds.add(diskId.toLowerCase());
    if (cognee !== undefined) {
      const dataset = cognee?.datasetId;
      if (!uuid(dataset) || memoryDatasets.has(dataset.toLowerCase()) ||
          ![cognee.baseUrl, cognee.apiKey].every((value) => typeof value === 'string' && value.trim()) ||
          (cognee.tenantId !== undefined && typeof cognee.tenantId !== 'string')) {
        throw new Error('Each Cognee connection requires credentials and a unique dataset');
      }
      memoryDatasets.add(dataset.toLowerCase());
    }
    const settings = file ? {
      RAMP_BUSINESS_ID: ramp.businessId?.toLowerCase(), RAMP_WEBHOOK_SECRET: ramp.webhookSecret,
      RAMP_CLIENT_ID: ramp.clientId, RAMP_CLIENT_SECRET: ramp.clientSecret,
      RAMP_ACCESS_TOKEN: ramp.accessToken, RAMP_FETCH_RECEIPTS: ramp.fetchReceipts ? 'true' : 'false',
      FINANCE_CONTEXT_URL: context.financeUrl, FINANCE_CONTEXT_TOKEN: context.financeToken,
      HR_CONTEXT_URL: context.hrUrl, HR_CONTEXT_TOKEN: context.hrToken,
      EXPENSE_BUDGETS_JSON: budget === undefined ? undefined : JSON.stringify(budget),
      YOU_API_KEY: env.YOU_API_KEY,
      COGNEE_BASE_URL: cognee?.baseUrl, COGNEE_API_KEY: cognee?.apiKey,
      COGNEE_TENANT_ID: cognee?.tenantId, COGNEE_DATASET_ID: cognee?.datasetId,
      BASKIN_LEGACY_EXPENSE_OWNERS_FILE: legacyExpenseOwnersFile,
    } : env;
    if (file && (settings.RAMP_BUSINESS_ID || settings.RAMP_WEBHOOK_SECRET)) {
      if (!uuid(settings.RAMP_BUSINESS_ID) || typeof settings.RAMP_WEBHOOK_SECRET !== 'string' ||
          !settings.RAMP_WEBHOOK_SECRET || rampBusinesses.has(settings.RAMP_BUSINESS_ID) ||
          rampSecrets.has(settings.RAMP_WEBHOOK_SECRET)) throw new Error('Each Ramp connection requires a unique business and webhook secret');
      rampBusinesses.add(settings.RAMP_BUSINESS_ID);
      rampSecrets.add(settings.RAMP_WEBHOOK_SECRET);
    }
    const backing = diskId ? archilS3Storage(company) : await makeStorage({ local: true });
    companies.set(id, { storage: companyWorkspace(backing, id), settings });
  }
  return companies;
}
