const form = document.getElementById('login-form');
const errorMessage = document.getElementById('login-error');
const submit = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  errorMessage.hidden = true;
  try {
    const response = await fetch('/api/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    const next = new URLSearchParams(location.search).get('next');
    const requested = next === '/reimbursements/' ? '/expenses' : next;
    const allowed = result.user.role === 'reviewer' ? ['/', '/expenses', '/settings'] : ['/expenses'];
    location.replace(allowed.includes(requested) ? requested : allowed[0]);
  } catch (error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
    submit.disabled = false;
  }
});

submit.disabled = false;
