import { activeSession } from './session.js';

const button = document.getElementById('wipe-db');
const status = document.getElementById('wipe-status');

button.addEventListener('click', async () => {
  if (button.disabled || !window.confirm('Permanently wipe the app’s MongoDB database? This deletes all its records, including saved reimbursements and receipt images. This cannot be undone.')) return;
  button.disabled = true;
  status.textContent = 'Wiping the database…';
  try {
    const response = await fetch('/api/settings/database', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'wipe db' }),
    });
    const result = await response.json();
    if (!response.ok || result?.wiped !== true) {
      status.textContent = result?.message || result?.error?.message || 'Could not confirm that the database was wiped.';
      return;
    }
    status.textContent = 'MongoDB database wiped.';
  } catch {
    status.textContent = 'Could not confirm that the database was wiped. Check your connection and the reimbursement history.';
  } finally {
    button.disabled = false;
  }
});

const session = await activeSession;
if (!session) {
  status.textContent = 'Could not check whether database reset is enabled.';
} else if (session.databaseResetEnabled) {
  button.disabled = false;
  status.textContent = '';
} else {
  status.textContent = 'Database reset is disabled for this Baskin instance.';
}
