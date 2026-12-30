const form = document.querySelector('form');
const password = form.elements.password;
const toggle = form.querySelector('[aria-controls]');
const submit = form.querySelector('[type=submit]');
const error = form.querySelector('[role=alert]');

toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.setAttribute('aria-label', show ? 'Passwort verbergen' : 'Passwort anzeigen');
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  error.textContent = '';
  submit.disabled = true;
  submit.textContent = 'Anmeldung läuft …';
  try {
    const response = await fetch('/ui/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notifierr': 'ui' },
      body: JSON.stringify({ username:form.elements.username.value, password:password.value,
        remember:form.elements.remember.checked }), signal: AbortSignal.timeout(12000)
    });
    if (response.ok) return location.reload();
    if (response.status === 401) {
      error.textContent = 'Benutzername oder Passwort ist falsch.';
      password.select();
    } else if (response.status === 429) {
      error.textContent = 'Zu viele Versuche. Bitte in einer Minute erneut anmelden.';
    } else error.textContent = 'Anmeldung fehlgeschlagen. Bitte erneut versuchen.';
  } catch {
    error.textContent = 'Notifierr ist nicht erreichbar. Bitte Verbindung prüfen.';
  }
  submit.disabled = false;
  submit.textContent = 'Anmelden';
});
