async function mountSession() {
  const response = await fetch('/api/session');
  if (!response.ok) {
    location.replace('/login');
    return null;
  }
  const { user, databaseResetEnabled } = await response.json();
  const settingsLink = document.getElementById('settings-link');
  if (settingsLink) settingsLink.hidden = !databaseResetEnabled;
  const role = user.role === 'reviewer' ? 'Reviewer' : 'Submitter';
  for (const item of document.querySelectorAll('[data-reviewer]')) {
    item.hidden = user.role !== 'reviewer';
  }
  const account = document.getElementById('account');
  if (!account) return user;
  const name = document.createElement('span');
  name.className = 'account-name';
  name.textContent = user.name + ' · ' + role;
  const signout = document.createElement('button');
  signout.className = 'signout';
  signout.type = 'button';
  signout.textContent = 'Sign out';
  signout.addEventListener('click', async () => {
    signout.disabled = true;
    try {
      const result = await fetch('/api/session', { method: 'DELETE' });
      if (!result.ok) throw new Error('Sign-out failed');
      location.replace('/login');
    } catch {
      signout.disabled = false;
      signout.textContent = 'Retry sign out';
    }
  });
  account.replaceChildren(name, signout);
  return user;
}

export const activeUser = mountSession().catch(() => null);
